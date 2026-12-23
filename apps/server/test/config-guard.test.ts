// Guarda de configuración de producción: no solo PRESENCIA de variables, también
// FORMATO. Un CHAIN_ID no numérico o una clave truncada arrancaban "OK" pero
// rompían los pagos en silencio — este test fija ese contrato.
//
// Correr: node --import tsx --test apps/server/test/config-guard.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  authRequiredFor,
  moneyAuthErrors,
  productionConfigErrors,
  parseTrustProxy,
} from "../src/config-guard.js";

/** Persistencia DURABLE (Redis), como la que exige una mesa de plata. En el
 *  servidor real `ARCADE_PERSIST` lo pone persist-on.ts al importarse. */
const REDIS = {
  ARCADE_PERSIST: "1",
  UPSTASH_REDIS_REST_URL: "https://ejemplo.upstash.io",
  UPSTASH_REDIS_REST_TOKEN: "un-token",
};

const OK = {
  NODE_ENV: "production",
  ESCROW_ADDRESS: "0x" + "a".repeat(40),
  CHAIN_ID: "8453",
  ARBITER_PRIVATE_KEY: "0x" + "b".repeat(64),
  ALLOWED_ORIGIN: "https://arcade1v1.com",
  RPC_URL: "https://mainnet.base.org",
  ...REDIS,
} as unknown as NodeJS.ProcessEnv;

/** Una mesa de plata bien configurada de punta a punta. */
const MONEY = {
  ...OK,
  ...REDIS,
  ALEPH_STAKES: "0,2",
  ALEPH_ESCROW_ADDRESS: "0x" + "c".repeat(40),
  // El 1v1 va en mainnet (OK); Aleph, en testnet con su nodo (decisión 6).
  ALEPH_CHAIN_ID: "84532",
  ALEPH_RPC_URL: "https://sepolia.base.org",
} as unknown as NodeJS.ProcessEnv;

test("fuera de producción no valida nada", () => {
  assert.deepEqual(productionConfigErrors({ NODE_ENV: "development" } as NodeJS.ProcessEnv), []);
});

test("producción sin escrow (demo) no exige config on-chain", () => {
  assert.deepEqual(productionConfigErrors({ NODE_ENV: "production" } as NodeJS.ProcessEnv), []);
  assert.deepEqual(
    productionConfigErrors({
      NODE_ENV: "production",
      ESCROW_ADDRESS: "0x" + "0".repeat(40),
    } as NodeJS.ProcessEnv),
    [],
  );
});

test("config on-chain completa y bien formada: sin errores", () => {
  assert.deepEqual(productionConfigErrors(OK), []);
});

test("SUBMIT_WINDOW_MS no puede pasar la duración máxima de una partida del contrato", () => {
  const dosDias = String(2 * 24 * 60 * 60 * 1000);
  assert.deepEqual(
    productionConfigErrors({ ...OK, SUBMIT_WINDOW_MS: dosDias }),
    [],
    "justo el tope: entra",
  );
  assert.deepEqual(
    productionConfigErrors({ ...OK, SUBMIT_WINDOW_MS: "7200000" }),
    [],
    "el default (2 h)",
  );
  for (const malo of [String(Number(dosDias) + 1), "30d", "NaN"]) {
    const errs = productionConfigErrors({ ...OK, SUBMIT_WINDOW_MS: malo });
    assert.ok(
      errs.some((e) => e.includes("SUBMIT_WINDOW_MS")),
      `"${malo}" tiene que frenar el arranque`,
    );
  }
});

test("faltan variables on-chain: un error por cada una", () => {
  const errs = productionConfigErrors({
    NODE_ENV: "production",
    ESCROW_ADDRESS: "0x" + "a".repeat(40),
  } as NodeJS.ProcessEnv);
  assert.ok(errs.some((e) => e.includes("CHAIN_ID")));
  assert.ok(errs.some((e) => e.includes("ARBITER_PRIVATE_KEY")));
  assert.ok(errs.some((e) => e.includes("ALLOWED_ORIGIN")));
  assert.ok(errs.some((e) => e.includes("RPC_URL")));
});

test("CHAIN_ID no numérico se rechaza (típico: 'base-sepolia' o con espacios)", () => {
  const errs = productionConfigErrors({ ...OK, CHAIN_ID: "base-sepolia" } as NodeJS.ProcessEnv);
  assert.ok(errs.some((e) => e.includes("CHAIN_ID inválido")));
  assert.equal(productionConfigErrors({ ...OK, CHAIN_ID: "0" } as NodeJS.ProcessEnv).length, 1);
});

test("ARBITER_PRIVATE_KEY mal formada se rechaza (truncada / sin 0x)", () => {
  assert.ok(
    productionConfigErrors({ ...OK, ARBITER_PRIVATE_KEY: "0xabc" } as NodeJS.ProcessEnv).some((e) =>
      e.includes("ARBITER_PRIVATE_KEY mal formada"),
    ),
  );
  // Una clave con salto de línea pegado (error de copiar/pegar) se normaliza y valida.
  assert.deepEqual(
    productionConfigErrors({
      ...OK,
      ARBITER_PRIVATE_KEY: OK.ARBITER_PRIVATE_KEY + "\n",
    } as NodeJS.ProcessEnv),
    [],
  );
});

test("ESCROW_ADDRESS mal formada se rechaza", () => {
  assert.ok(
    productionConfigErrors({ ...OK, ESCROW_ADDRESS: "0xNOPE" } as NodeJS.ProcessEnv).some((e) =>
      e.includes("ESCROW_ADDRESS mal formada"),
    ),
  );
});

test("ALEPH_STAKES con una mesa de plata exige ALEPH_ESCROW_ADDRESS bien formada", () => {
  const sinEscrow = {
    ...MONEY,
    ESCROW_ADDRESS: undefined,
    ALEPH_ESCROW_ADDRESS: undefined,
  } as unknown as NodeJS.ProcessEnv;
  const errs = productionConfigErrors(sinEscrow);
  assert.ok(
    errs.some((e) => /ALEPH_ESCROW_ADDRESS/.test(e)),
    errs.join("\n"),
  );

  const malFormada = { ...MONEY, ALEPH_ESCROW_ADDRESS: "0x123" } as NodeJS.ProcessEnv;
  assert.ok(
    productionConfigErrors(malFormada).some((e) => /ALEPH_ESCROW_ADDRESS mal formada/.test(e)),
  );

  assert.deepEqual(productionConfigErrors(MONEY), []);
});

// Una mesa de plata NO puede correr con la persistencia en archivo: en Render el
// disco se borra en cada deploy, y ahí se van las salas en fondeo (los depósitos
// quedan trabados hasta que cada asiento pida su reembolso) y las liquidadas que
// todavía no se presentaron (la tabla firmada se pierde: partida pagada, anulada).
test("una mesa de plata sin Redis no arranca: la persistencia en archivo se borra en cada deploy", () => {
  const sinRedis = {
    ...MONEY,
    ARCADE_PERSIST: "1", // como lo deja persist-on.ts en el servidor real
    UPSTASH_REDIS_REST_URL: undefined,
    UPSTASH_REDIS_REST_TOKEN: undefined,
  } as unknown as NodeJS.ProcessEnv;
  const errs = productionConfigErrors(sinRedis);
  assert.ok(
    errs.some((e) => /UPSTASH_REDIS_REST_URL/.test(e) && /"file"/.test(e)),
    errs.join("\n"),
  );

  // Con la persistencia directamente apagada, igual (o peor).
  const sinPersistencia = { ...sinRedis, ARCADE_PERSIST: undefined } as NodeJS.ProcessEnv;
  assert.ok(productionConfigErrors(sinPersistencia).some((e) => /"off"/.test(e)));

  // Media configuración de Redis (solo la URL, sin token) sigue siendo archivo.
  const aMedias = {
    ...sinRedis,
    UPSTASH_REDIS_REST_URL: "https://ejemplo.upstash.io",
  } as unknown as NodeJS.ProcessEnv;
  assert.ok(productionConfigErrors(aMedias).some((e) => /"file"/.test(e)));

  // Y con Redis completo, ningún error.
  assert.deepEqual(productionConfigErrors(MONEY), []);
});

// La mesa gratis no toca plata: su persistencia sigue siendo la de siempre y
// este chequeo no se le aplica. Con ALEPH_STAKES en su default, nada cambia.
test("la mesa gratis no exige Redis (ni con el escrow del 1v1 activo)", () => {
  assert.deepEqual(
    productionConfigErrors({ ...OK, ARCADE_PERSIST: "1" } as unknown as NodeJS.ProcessEnv),
    [],
  );
  assert.deepEqual(
    productionConfigErrors({
      ...OK,
      ARCADE_PERSIST: "1",
      ALEPH_STAKES: "0",
    } as unknown as NodeJS.ProcessEnv),
    [],
  );
});

test("solo el escrow de Aleph activo (sin el 1v1) también exige CHAIN_ID, llave y RPC", () => {
  const soloAleph = {
    NODE_ENV: "production",
    ALEPH_STAKES: "0,2",
    ALEPH_ESCROW_ADDRESS: "0x" + "c".repeat(40),
    ALLOWED_ORIGIN: "https://arcade1v1.com",
  } as NodeJS.ProcessEnv;
  const errs = productionConfigErrors(soloAleph);
  assert.ok(errs.some((e) => /CHAIN_ID/.test(e)));
  assert.ok(errs.some((e) => /ARBITER_PRIVATE_KEY/.test(e)));
  assert.ok(errs.some((e) => /RPC_URL/.test(e)));
});

test("la mesa gratis sola (ALEPH_STAKES=0 o ausente) no exige nada de Aleph", () => {
  assert.deepEqual(
    productionConfigErrors({ NODE_ENV: "production", ALEPH_STAKES: "0" } as NodeJS.ProcessEnv),
    [],
  );
});

test("parseTrustProxy: saltos, booleanos, IP y basura", () => {
  assert.equal(parseTrustProxy("1"), 1);
  assert.equal(parseTrustProxy("true"), true);
  assert.equal(parseTrustProxy("false"), false);
  assert.equal(parseTrustProxy("10.0.0.0/8"), "10.0.0.0/8");
  assert.equal(parseTrustProxy("basura"), undefined);
  assert.equal(parseTrustProxy(""), undefined);
});

// W1 (pre-auditoría F6): con un escrow configurado, el árbitro no arranca sin
// exigir firmas. Antes solo avisaba (y con NODE_ENV sin poner, ni eso):
// cualquiera presentaba un puntaje bajo a nombre de un depositante y el rival se
// llevaba el pozo. Esta regla vale en CUALQUIER entorno, no solo en producción.

const ESCROW_1V1 = { ESCROW_ADDRESS: "0x" + "a".repeat(40) };

test("authRequiredFor: obligatoria en producción, libre en dev, y REQUIRE_AUTH manda", () => {
  const env = (e: Record<string, string>) => e as unknown as NodeJS.ProcessEnv;
  assert.equal(authRequiredFor(env({})), false);
  assert.equal(authRequiredFor(env({ NODE_ENV: "production" })), true);
  assert.equal(authRequiredFor(env({ NODE_ENV: "production", REQUIRE_AUTH: "false" })), false);
  assert.equal(authRequiredFor(env({ REQUIRE_AUTH: "true" })), true);
});

test("escrow del 1v1 sin NODE_ENV ni REQUIRE_AUTH: no arranca", () => {
  const errs = moneyAuthErrors(ESCROW_1V1 as unknown as NodeJS.ProcessEnv);
  assert.equal(errs.length, 1);
  assert.match(errs[0], /REQUIRE_AUTH/);
});

test("escrow del 1v1 en producción con REQUIRE_AUTH=false: no arranca", () => {
  const env = { ...ESCROW_1V1, NODE_ENV: "production", REQUIRE_AUTH: "false" };
  assert.equal(moneyAuthErrors(env as unknown as NodeJS.ProcessEnv).length, 1);
});

test("escrow de Aleph solo, sin firma obligatoria: tampoco arranca", () => {
  const env = { ALEPH_ESCROW_ADDRESS: "0x" + "c".repeat(40) };
  assert.equal(moneyAuthErrors(env as unknown as NodeJS.ProcessEnv).length, 1);
});

test("escrow con firma obligatoria (producción o REQUIRE_AUTH=true): arranca", () => {
  const prod = { ...ESCROW_1V1, NODE_ENV: "production" };
  const dev = { ...ESCROW_1V1, REQUIRE_AUTH: "true" };
  assert.deepEqual(moneyAuthErrors(prod as unknown as NodeJS.ProcessEnv), []);
  assert.deepEqual(moneyAuthErrors(dev as unknown as NodeJS.ProcessEnv), []);
});

test("sin escrow (o con la dirección cero) no hay plata: la firma puede ser opcional", () => {
  assert.deepEqual(moneyAuthErrors({} as NodeJS.ProcessEnv), []);
  const zero = { ESCROW_ADDRESS: "0x" + "0".repeat(40), REQUIRE_AUTH: "false" };
  assert.deepEqual(moneyAuthErrors(zero as unknown as NodeJS.ProcessEnv), []);
});

test("mesas de plata del 1v1 sin Redis: no arranca (F7)", () => {
  for (const backend of [{}, { ARCADE_PERSIST: "1" }]) {
    const env = { ...OK, ARCADE_PERSIST: undefined, ...backend } as unknown as NodeJS.ProcessEnv;
    delete env.UPSTASH_REDIS_REST_URL;
    delete env.UPSTASH_REDIS_REST_TOKEN;
    const errs = productionConfigErrors(env);
    assert.ok(
      errs.some((e) => /ESCROW_ADDRESS habilita las mesas de plata del 1v1/.test(e)),
      `sin Redis (${JSON.stringify(backend)}): ${errs.join(" | ")}`,
    );
  }
});

test("Aleph en su propia red, distinta de la del 1v1", () => {
  // Aleph en testnet, pero sin su nodo: leería y pagaría en la red del 1v1.
  const sinNodo = { ...MONEY, ALEPH_RPC_URL: undefined } as unknown as NodeJS.ProcessEnv;
  assert.ok(productionConfigErrors(sinNodo).some((e) => /falta ALEPH_RPC_URL/.test(e)));
  // Con su red y su nodo: bien.
  assert.deepEqual(productionConfigErrors(MONEY), []);
  // Sin mesas de plata de Aleph no hace falta nada de esto.
  assert.deepEqual(productionConfigErrors({ ...sinNodo, ALEPH_STAKES: "0" }), []);
  // Un ALEPH_CHAIN_ID raro se avisa.
  assert.ok(
    productionConfigErrors({ ...MONEY, ALEPH_CHAIN_ID: "sepolia" }).some((e) =>
      /ALEPH_CHAIN_ID inválido/.test(e),
    ),
  );
});

// ---- Aleph en Base mainnet: el bloqueo se cambió por chequeos (2026-12-21) -------

/** Las mesas de plata de Aleph en Base mainnet, bien configuradas. */
const ALEPH_MAINNET = {
  ...MONEY,
  ALEPH_CHAIN_ID: "8453",
  ALEPH_RPC_URL: undefined, // misma red que el 1v1: usa su nodo
} as unknown as NodeJS.ProcessEnv;

test("Aleph con plata en Base mainnet: bien configurado, arranca", () => {
  assert.deepEqual(productionConfigErrors(ALEPH_MAINNET), []);
  assert.deepEqual(
    productionConfigErrors({ ...ALEPH_MAINNET, ALEPH_MAX_AT_STAKE_USDC: "16" }),
    [],
    "una sala llena de la mesa de 2 entra justo",
  );
});

test("Aleph con plata: el tope apagado no arranca en Base mainnet, sí en testnet", () => {
  assert.ok(
    productionConfigErrors({ ...ALEPH_MAINNET, ALEPH_MAX_AT_STAKE_USDC: "0" }).some((e) =>
      /ALEPH_MAX_AT_STAKE_USDC=0.*obligatorio/.test(e),
    ),
  );
  assert.deepEqual(productionConfigErrors({ ...MONEY, ALEPH_MAX_AT_STAKE_USDC: "0" }), []);
});

test("Aleph con plata: un tope mal escrito no cae en silencio al default", () => {
  for (const bad of ["cien", "-5", "100usdc", "1e2"]) {
    assert.ok(
      productionConfigErrors({ ...ALEPH_MAINNET, ALEPH_MAX_AT_STAKE_USDC: bad }).some((e) =>
        e.includes("ALEPH_MAX_AT_STAKE_USDC inválido"),
      ),
      bad,
    );
  }
});

test("Aleph con plata: un tope menor que una sala llena la dejaría cerrada para siempre", () => {
  const env = { ...ALEPH_MAINNET, ALEPH_STAKES: "0,2,5", ALEPH_MAX_AT_STAKE_USDC: "39" };
  assert.ok(productionConfigErrors(env).some((e) => /8 × 5 USDC/.test(e)));
  // Con salas de hasta 4, una llena de la mesa de 5 son 20.
  assert.deepEqual(productionConfigErrors({ ...env, ALEPH_MAX_SEATS: "4" }), []);
  // El default también se compara: 100 no alcanza para una sala de 8 × 20.
  assert.ok(
    productionConfigErrors({ ...ALEPH_MAINNET, ALEPH_STAKES: "0,20" }).some((e) =>
      /8 × 20 USDC/.test(e),
    ),
  );
});

test("Aleph con plata: la ventana de juego tiene que alcanzar para una sala entera", () => {
  // Si el plazo del contrato vence antes que la partida, el premio termina en
  // reembolso: 24 fases de 10 minutos son 4 horas, y la ventana es de 3.
  const env = { ...ALEPH_MAINNET, ALEPH_PHASE_MS: "600000" };
  assert.ok(productionConfigErrors(env).some((e) => /ALEPH_PLAY_WINDOW_MS/.test(e)));
  assert.deepEqual(productionConfigErrors({ ...env, ALEPH_PLAY_WINDOW_MS: "14400000" }), []);
});

test("Aleph con plata: una sala no puede tener los depósitos trabados más de 2 días", () => {
  // El contrato rechazaría el primer depósito ("deadlines too far", AL-05): la
  // guarda lo dice al arrancar, antes de sentar a nadie.
  const env = { ...ALEPH_MAINNET, ALEPH_PLAY_WINDOW_MS: String(3 * 24 * 60 * 60_000) };
  assert.ok(productionConfigErrors(env).some((e) => /2 días/.test(e)));
});

test("Aleph con plata: el escrow de Aleph no puede ser el del 1v1", () => {
  const env = {
    ...ALEPH_MAINNET,
    ALEPH_ESCROW_ADDRESS: String(ALEPH_MAINNET.ESCROW_ADDRESS).toUpperCase().replace("0X", "0x"),
  };
  assert.ok(
    productionConfigErrors(env).some((e) => /es la misma dirección que ESCROW_ADDRESS/.test(e)),
  );
});

test("sin mesas de plata de Aleph, nada de su configuración de plata molesta", () => {
  const env = { ...ALEPH_MAINNET, ALEPH_STAKES: "0", ALEPH_MAX_AT_STAKE_USDC: "0" };
  assert.deepEqual(productionConfigErrors(env), []);
});

test("PAID_SEEDED_GAMES=1 (plata en 2048, Line Stacker y Snake) no arranca en Base mainnet", () => {
  const errs = productionConfigErrors({ ...OK, PAID_SEEDED_GAMES: "1" });
  assert.ok(errs.some((e) => e.includes("PAID_SEEDED_GAMES")));
  assert.ok(
    !productionConfigErrors({ ...OK, CHAIN_ID: "84532", PAID_SEEDED_GAMES: "1" }).some((e) =>
      e.includes("PAID_SEEDED_GAMES"),
    ),
    "en testnet es cosa de quien opera",
  );
  assert.ok(
    !productionConfigErrors({ ...OK, PAID_SEEDED_GAMES: "0" }).some((e) =>
      e.includes("PAID_SEEDED_GAMES"),
    ),
  );
});

test("PAID_MAX_AT_STAKE_USDC: sin la variable vale el default, y un monto bien escrito pasa", () => {
  assert.deepEqual(productionConfigErrors(OK), []);
  assert.deepEqual(productionConfigErrors({ ...OK, PAID_MAX_AT_STAKE_USDC: "500" }), []);
  assert.deepEqual(productionConfigErrors({ ...OK, PAID_MAX_AT_STAKE_USDC: "20" }), []);
});

test("PAID_MAX_AT_STAKE_USDC mal escrito no cae en silencio al default", () => {
  for (const bad of ["doscientos", "-5", "200usdc", "1e3"]) {
    const errs = productionConfigErrors({ ...OK, PAID_MAX_AT_STAKE_USDC: bad });
    assert.ok(
      errs.some((e) => e.includes("PAID_MAX_AT_STAKE_USDC inválido")),
      bad,
    );
  }
});

test("PAID_MAX_AT_STAKE_USDC=0 (sin tope) no arranca en Base mainnet, sí en testnet", () => {
  const main = productionConfigErrors({ ...OK, PAID_MAX_AT_STAKE_USDC: "0" });
  assert.ok(main.some((e) => e.includes("el tope es obligatorio")));
  assert.deepEqual(
    productionConfigErrors({ ...OK, CHAIN_ID: "84532", PAID_MAX_AT_STAKE_USDC: "0" }),
    [],
  );
});

test("PAID_MAX_AT_STAKE_USDC menor que el pozo de la mesa más grande se rechaza", () => {
  const errs = productionConfigErrors({ ...OK, PAID_MAX_AT_STAKE_USDC: "19" });
  assert.ok(errs.some((e) => e.includes("2 × 10 USDC")));
  // Sin la mesa de 10, 19 alcanza para la de 5.
  assert.deepEqual(
    productionConfigErrors({ ...OK, PAID_MAX_AT_STAKE_USDC: "19", STAKES_ALLOWED: "1,2,5" }),
    [],
  );
});
