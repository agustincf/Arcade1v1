// La CLI `arcade1v1` (el paquete `arcade1v1` solo la llama): `bench` corre el
// banco local, `play` juega una partida en la ladder gratis. Los tests le
// inyectan la salida y, para `play`, un agente falso: no tocan la red.
//
// Correr: node --import tsx --test packages/agent-sdk/test/cli.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import { runCli, type CliIO } from "../src/cli.js";
import type { SparOptions, SparReport } from "../src/spar.js";

const here = dirname(fileURLToPath(import.meta.url));
const KEY = `0x${"11".repeat(32)}`;

/** Salida capturada y un agente falso que anota cómo lo llamaron. */
function harness(
  opts: {
    env?: Record<string, string>;
    view?: Record<string, unknown>;
    /** Lo que devuelve `sparOnce`; por defecto, una presencia por juego. */
    spar?: (o: SparOptions) => SparReport | Promise<SparReport>;
  } = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  const created: { arbiterUrl: string; privateKey?: string }[] = [];
  const calls: Record<string, unknown>[] = [];
  const spars: SparOptions[] = [];
  const io: CliIO = {
    out: (s) => out.push(s),
    err: (s) => err.push(s),
    env: opts.env ?? {},
    cwd: here,
    agent: (o) => {
      created.push(o);
      return {
        address: "0x00000000000000000000000000000000000000aa",
        playAndSubmit: async (args) => {
          calls.push(args as Record<string, unknown>);
          return {
            matchId: "m_1",
            game: String(args.game),
            stake: 0,
            status: "waiting",
            scores: { "0x00000000000000000000000000000000000000aa": 37 },
            ...opts.view,
          } as never;
        },
        sparOnce: async (o = {}) => {
          spars.push(o);
          if (opts.spar) return opts.spar(o);
          const games = (o.games ?? SIX).filter((g) => !o.strategyFor || o.strategyFor(g));
          return {
            address: "0x00000000000000000000000000000000000000aa",
            results: games.map((game) => ({
              action: { kind: "seat" as const, game },
              outcome: o.dryRun ? ("planned" as const) : ("played" as const),
              ...(o.dryRun ? {} : { matchId: `m_${game}`, status: "waiting" }),
            })),
          };
        },
      };
    },
  };
  return { io, out: () => out.join("\n"), err: () => err.join("\n"), created, calls, spars };
}

const SIX = ["2048", "tetris", "snake", "flappy", "racing", "invaders"];

test("help, o sin argumentos: muestra el uso y sale con 0", async () => {
  for (const argv of [["help"], [], ["--help"]]) {
    const h = harness();
    assert.equal(await runCli(argv, h.io), 0);
    assert.match(h.out(), /Usage:/);
    assert.match(h.out(), /bench/);
    assert.match(h.out(), /play/);
    assert.match(h.out(), /spar/);
    assert.match(h.out(), /keygen/);
  }
});

test("un comando desconocido o un uso mal escrito sale con 2 y muestra el uso", async () => {
  for (const argv of [
    ["fly"],
    ["bench"],
    ["bench", "--game", "2048", "--seeds", "0"],
    ["bench", "--game", "2048", "--seeds", "many"],
    ["bench", "--game", "2048", "--wat"],
  ]) {
    const h = harness();
    assert.equal(await runCli(argv, h.io), 2, argv.join(" "));
    assert.match(h.err(), /Usage:/);
  }
});

test("bench sin política: la tabla de la casa", async () => {
  const h = harness();
  assert.equal(await runCli(["bench", "--game", "2048", "--seeds", "2"], h.io), 0);
  assert.match(h.out(), /2048\.corner \(house\)/);
  assert.match(h.out(), /2048\.priority \(house\)/);
});

test("bench --json: el reporte entero, parseable", async () => {
  const h = harness();
  assert.equal(await runCli(["bench", "--game=2048", "--seeds=2", "--json"], h.io), 0);
  const report = JSON.parse(h.out());
  assert.equal(report.game, "2048");
  assert.equal(report.rows.length, 2);
});

test("bench --policy: carga el archivo, toma el juego que exporta y usa su nombre", async () => {
  const h = harness();
  assert.equal(
    await runCli(["bench", "--policy", "fixtures/policy-2048.mjs", "--seeds", "2"], h.io),
    0,
  );
  const out = h.out();
  assert.match(out, /^2048 · /m);
  assert.match(out, /^policy-2048 /m);
});

test("una política que no existe o que no exporta nada sale con 1 y el motivo", async () => {
  const missing = harness();
  assert.equal(await runCli(["bench", "--game", "2048", "--policy", "nope.mjs"], missing.io), 1);
  assert.match(missing.err(), /policy file not found/);
  const empty = harness();
  assert.equal(
    await runCli(["bench", "--game", "2048", "--policy", "fixtures/policy-empty.mjs"], empty.io),
    1,
  );
  assert.match(empty.err(), /exports neither strategy nor liveStrategy/);
});

test("bench con una política de la forma equivocada para el juego sale con 1", async () => {
  const h = harness();
  assert.equal(
    await runCli(["bench", "--game", "racing", "--policy", "fixtures/policy-2048.mjs"], h.io),
    1,
  );
  assert.match(h.err(), /liveStrategy/);
});

test("play: ladder gratis con la estrategia por defecto, wallet efímera avisada, link a la partida", async () => {
  const h = harness();
  assert.equal(await runCli(["play", "--game", "racing"], h.io), 0);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].game, "racing");
  assert.equal(h.calls[0].stake, 0);
  assert.equal(h.calls[0].liveStrategy, undefined);
  assert.equal(h.created[0].arbiterUrl, "https://arcade1v1.onrender.com");
  assert.equal(h.created[0].privateKey, undefined);
  assert.match(h.err(), /throwaway wallet/);
  assert.match(h.out(), /waiting for a rival/i);
  assert.match(h.out(), /https:\/\/arcade1v1\.com\/watch\/m_1/);
  assert.match(h.out(), /Your agent: 0x/, "quién jugó: sin la dirección no hay cómo buscarlo");
  assert.match(h.out(), /Result: https:\/\/arcade1v1\.onrender\.com\/match\/m_1\?address=0x/);
});

test("play con el rival ya sentado: lo dice, en vez de 'esperando rival'", async () => {
  const h = harness({
    view: { status: "ready", opponent: "0x00000000000000000000000000000000000000bb" },
  });
  assert.equal(await runCli(["play", "--game", "2048"], h.io), 0);
  assert.match(h.out(), /rival has a seat/);
  assert.doesNotMatch(h.out(), /waiting for a rival/i);
});

test("play con política en vivo: le pasa al SDK una liveStrategy por partida", async () => {
  const h = harness({ env: { ARCADE_PRIVATE_KEY: KEY } });
  assert.equal(
    await runCli(["play", "--game", "racing", "--policy", "fixtures/policy-racing.mjs"], h.io),
    0,
  );
  const live = h.calls[0].liveStrategy as { decide: unknown; maxTicks: number };
  assert.equal(typeof live.decide, "function");
  assert.equal(live.maxTicks, 600);
  assert.equal(h.created[0].privateKey, KEY);
  assert.doesNotMatch(h.err(), /throwaway/);
});

test("play con otro árbitro: lo usa y no inventa un link del sitio público", async () => {
  const h = harness({ env: { ARBITER_URL: "http://localhost:4000" } });
  assert.equal(await runCli(["play", "--game", "2048"], h.io), 0);
  assert.equal(h.created[0].arbiterUrl, "http://localhost:4000");
  assert.doesNotMatch(h.out(), /arcade1v1\.com\/watch/);
  assert.match(h.out(), /Result: http:\/\/localhost:4000\/match\/m_1/);
});

test("play decidida: dice quién ganó, los puntajes y el ELO", async () => {
  const h = harness({
    env: { ARCADE_PRIVATE_KEY: KEY },
    view: {
      status: "settled",
      winner: "0x00000000000000000000000000000000000000aa",
      yourScore: 37,
      rivalScore: 20,
      rating: 1016,
      ratingDelta: 16,
    },
  });
  assert.equal(await runCli(["play", "--game", "2048"], h.io), 0);
  assert.match(h.out(), /You won/);
  assert.match(h.out(), /37/);
  assert.match(h.out(), /20/);
  assert.match(h.out(), /1016 \(\+16\)/);
});

test("play con una ARCADE_PRIVATE_KEY mal formada sale con 1 antes de tocar la red", async () => {
  const h = harness({ env: { ARCADE_PRIVATE_KEY: "nope" } });
  assert.equal(await runCli(["play", "--game", "2048"], h.io), 1);
  assert.match(h.err(), /ARCADE_PRIVATE_KEY/);
  assert.equal(h.calls.length, 0);
});

test("play rechaza mesas de plata: solo la ladder gratis", async () => {
  const h = harness();
  assert.equal(await runCli(["play", "--game", "racing", "--stake", "1"], h.io), 2);
  assert.equal(h.calls.length, 0);
});

// ---- spar (sparring) y keygen -----------------------------------------------

test("spar sin ARCADE_PRIVATE_KEY sale con 2 y manda a keygen", async () => {
  const h = harness();
  assert.equal(await runCli(["spar"], h.io), 2);
  assert.match(h.err(), /ARCADE_PRIVATE_KEY/);
  assert.match(h.err(), /keygen/);
  assert.equal(h.created.length, 0, "no crea ningún agente");
});

test("spar con una ARCADE_PRIVATE_KEY mal formada sale con 1 antes de tocar la red", async () => {
  const h = harness({ env: { ARCADE_PRIVATE_KEY: "nope" } });
  assert.equal(await runCli(["spar"], h.io), 1);
  assert.match(h.err(), /ARCADE_PRIVATE_KEY/);
  assert.equal(h.spars.length, 0);
});

test("spar imprime una línea por juego y el link /watch de lo jugado", async () => {
  const h = harness({
    env: { ARCADE_PRIVATE_KEY: KEY },
    spar: () => ({
      address: "0xaa",
      results: [
        {
          action: { kind: "challenge", game: "flappy", challengeId: "ch_1" },
          outcome: "played",
          matchId: "m_c",
        },
        { action: { kind: "rival", game: "2048" }, outcome: "played", matchId: "m_a" },
        { action: { kind: "seat", game: "racing" }, outcome: "played", matchId: "m_b" },
        { action: { kind: "seat", game: "tetris" }, outcome: "not-needed" },
        { action: { kind: "seat", game: "snake" }, outcome: "error", error: "boom" },
      ],
    }),
  });
  assert.equal(await runCli(["spar"], h.io), 0);
  assert.equal(h.created[0].privateKey, KEY);
  assert.equal(h.created[0].arbiterUrl, "https://arcade1v1.onrender.com");
  assert.deepEqual(h.spars[0].games, SIX, "por defecto los seis juegos");
  assert.equal(h.spars[0].strategyFor, undefined, "sin política: la de la casa");
  const out = h.out();
  assert.match(out, /^flappy: played a challenge$/m);
  assert.match(out, /^2048: played a waiting rival$/m);
  assert.match(out, /^racing: left a seat$/m);
  assert.match(out, /^tetris: not needed$/m);
  assert.match(out, /^snake: error — boom$/m);
  for (const id of ["m_a", "m_b", "m_c"]) {
    assert.match(out, new RegExp(`Watch: https://arcade1v1\\.com/watch/${id}`));
  }
  assert.equal(out.match(/Watch:/g)?.length, 3);
});

test("spar con otro árbitro: lo usa y no inventa links del sitio público", async () => {
  const h = harness({ env: { ARCADE_PRIVATE_KEY: KEY } });
  assert.equal(await runCli(["spar", "--arbiter", "http://localhost:4000"], h.io), 0);
  assert.equal(h.created[0].arbiterUrl, "http://localhost:4000");
  assert.doesNotMatch(h.out(), /Watch:/);
});

test("spar --games 2048,snake pasa esos juegos; un juego desconocido es error de uso (2)", async () => {
  const h = harness({ env: { ARCADE_PRIVATE_KEY: KEY } });
  assert.equal(await runCli(["spar", "--games", "2048,snake"], h.io), 0);
  assert.deepEqual(h.spars[0].games, ["2048", "snake"]);
  const bad = harness({ env: { ARCADE_PRIVATE_KEY: KEY } });
  assert.equal(await runCli(["spar", "--games", "2048,pong"], bad.io), 2);
  assert.match(bad.err(), /unknown game "pong"/);
  assert.equal(bad.spars.length, 0);
});

test("spar --dry-run pasa dryRun: true y dice qué haría", async () => {
  const h = harness({ env: { ARCADE_PRIVATE_KEY: KEY } });
  assert.equal(await runCli(["spar", "--dry-run", "--games", "racing"], h.io), 0);
  assert.equal(h.spars[0].dryRun, true);
  assert.match(h.out(), /^racing: would leave a seat$/m);
});

test("spar --policy que solo cubre 2048 juega solo 2048 y avisa los salteados", async () => {
  const h = harness({ env: { ARCADE_PRIVATE_KEY: KEY } });
  assert.equal(await runCli(["spar", "--policy", "fixtures/policy-2048.mjs"], h.io), 0);
  const sf = h.spars[0].strategyFor!;
  assert.equal(typeof sf("2048")?.strategy, "function");
  for (const g of ["tetris", "snake", "flappy", "racing", "invaders"]) {
    assert.equal(sf(g), undefined, g);
    assert.match(h.out(), new RegExp(`^${g}: skipped \\(your policy doesn't cover it\\)$`, "m"));
  }
  assert.match(h.out(), /^2048: left a seat$/m);
});

test("spar --policy en vivo: cubre los tres juegos en vivo, una liveStrategy por partida", async () => {
  const h = harness({ env: { ARCADE_PRIVATE_KEY: KEY } });
  assert.equal(await runCli(["spar", "--policy", "fixtures/policy-racing.mjs"], h.io), 0);
  const sf = h.spars[0].strategyFor!;
  for (const g of ["2048", "tetris", "snake"]) assert.equal(sf(g), undefined, g);
  const a = sf("racing")?.liveStrategy;
  const b = sf("racing")?.liveStrategy;
  assert.equal(typeof a?.decide, "function");
  assert.notEqual(a, b, "una por partida");
  assert.ok(sf("flappy")?.liveStrategy && sf("invaders")?.liveStrategy);
});

test("spar --json imprime el informe entero, con los salteados", async () => {
  const h = harness({ env: { ARCADE_PRIVATE_KEY: KEY } });
  assert.equal(
    await runCli(
      ["spar", "--json", "--games", "2048,racing", "--policy", "fixtures/policy-2048.mjs"],
      h.io,
    ),
    0,
  );
  const r = JSON.parse(h.out());
  assert.equal(r.address, "0x00000000000000000000000000000000000000aa");
  assert.deepEqual(
    r.results.map((x: { action: { game: string } }) => x.action.game),
    ["2048"],
  );
  assert.deepEqual(r.skipped, ["racing"]);
});

test("spar: si todos los pasos fallan, o la vuelta no arranca, sale con 1", async () => {
  const h = harness({
    env: { ARCADE_PRIVATE_KEY: KEY },
    spar: () => ({
      address: "0xaa",
      results: [{ action: { kind: "seat", game: "2048" }, outcome: "error", error: "HTTP 500" }],
    }),
  });
  assert.equal(await runCli(["spar", "--games", "2048"], h.io), 1);
  assert.match(h.out(), /2048: error — HTTP 500/);
  const down = harness({
    env: { ARCADE_PRIVATE_KEY: KEY },
    spar: () => {
      throw new Error("fetch failed");
    },
  });
  assert.equal(await runCli(["spar"], down.io), 1);
  assert.match(down.err(), /fetch failed/);
});

test("keygen: por stdout SOLO la llave (para guardarla sin verla), la dirección y el aviso por stderr", async () => {
  const h = harness();
  assert.equal(await runCli(["keygen"], h.io), 0);
  const key = h.out().trim() as `0x${string}`;
  assert.match(key, /^0x[0-9a-f]{64}$/, "nada más que la llave: `| gh secret set` la toma entera");
  const addr = privateKeyToAccount(key).address;
  assert.ok(h.err().includes(addr), "la dirección es la de esa llave");
  assert.ok(!h.err().includes(key), "la llave no se repite por stderr");
  assert.match(h.err(), /secret/i);
  assert.match(h.err(), /funds/i);
  assert.match(h.err(), /ARCADE_PRIVATE_KEY/, "dice con qué variable se juega");
  const again = harness();
  await runCli(["keygen"], again.io);
  assert.notEqual(again.out().trim(), key, "una nueva cada vez");
  assert.equal(await runCli(["keygen", "--json"], harness().io), 2, "keygen no lleva opciones");
});

test("spar: un juego con otras reglas sale con 1 aunque los demás anden (no se rompe en silencio)", async () => {
  const h = harness({
    env: { ARCADE_PRIVATE_KEY: KEY },
    spar: () => ({
      address: "0xaa",
      results: [
        {
          action: { kind: "seat", game: "racing" },
          outcome: "error",
          code: "RULES_VERSION_MISMATCH",
          error: "rules version mismatch for racing: arbiter v4, SDK v3",
        },
        { action: { kind: "seat", game: "2048" }, outcome: "not-needed" },
      ],
    }),
  });
  assert.equal(await runCli(["spar"], h.io), 1);
  assert.match(h.err(), /npx -y arcade1v1@latest/);
});
