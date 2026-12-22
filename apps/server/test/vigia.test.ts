// Vigía del árbitro y del USDC (scripts/vigia.mjs, O4 de docs/MAINNET.md):
// qué cuenta como problema, cuándo abre y cierra issues, y que un RPC que
// parpadea no dispara nada. Sin red: fetch falso.
// Correr: node --import tsx --test apps/server/test/vigia.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";

const v = await import("../../../scripts/vigia.mjs");

const URL_ARB = "https://arbitro.test";
const slotDe = (impl: string) => `0x${"0".repeat(24)}${impl.slice(2)}`;

/** fetch falso: responde según el método JSON-RPC o la ruta pedida. */
function fetchFalso(respuestas: Record<string, () => Response | Promise<Response>>) {
  const pedidos: string[] = [];
  const f = async (url: string, init?: RequestInit) => {
    const clave = init?.body ? JSON.parse(String(init.body)).method : new URL(url).pathname;
    pedidos.push(clave);
    const r = respuestas[clave];
    if (!r) throw new Error(`sin respuesta para ${clave}`);
    return r();
  };
  return { f: f as unknown as typeof fetch, pedidos };
}
const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
const rpcOk = (result: unknown) => () => json({ jsonrpc: "2.0", id: 1, result });

test("leerHealth: reintenta una vez y devuelve el JSON del segundo intento", async () => {
  let n = 0;
  const { f } = fetchFalso({
    "/health": () => (n++ === 0 ? json({}, 503) : json({ ok: true, commit: "abc" })),
  });
  const esperas: number[] = [];
  const l = await v.leerHealth({
    url: URL_ARB,
    fetchImpl: f,
    esperar: async (ms: number) => void esperas.push(ms),
  });
  assert.deepEqual(l, { health: { ok: true, commit: "abc" } });
  assert.deepEqual(esperas, [15_000]);
});

test("leerHealth + evaluarArbitro: dos fallos son un problema con el motivo", async () => {
  const { f } = fetchFalso({ "/health": () => json({}, 502) });
  const l = await v.leerHealth({ url: URL_ARB, fetchImpl: f, esperar: async () => {} });
  const r = v.evaluarArbitro(l, URL_ARB);
  assert.equal(r.problema, `${URL_ARB}/health: HTTP 502`);
});

test("evaluarArbitro: sin ok:true es problema; con ok:true no", () => {
  assert.match(v.evaluarArbitro({ health: { ok: false } }, URL_ARB).problema, /sin ok/);
  assert.equal(v.evaluarArbitro({ health: { ok: true, commit: "c" } }, URL_ARB).problema, null);
});

test("evaluarEscrow: sin mesas de plata u ok no avisa; unverified pide otra mirada; blocked avisa", () => {
  assert.equal(v.evaluarEscrow({ ok: true }).problema, null);
  assert.equal(v.evaluarEscrow({ ok: true, escrow: "ok" }).problema, null);
  const u = v.evaluarEscrow({ ok: true, escrow: "unverified" });
  assert.equal(u.problema, null);
  assert.equal(u.reintentar, true);
  assert.match(v.evaluarEscrow({ ok: true, escrow: "blocked" }).problema, /blocked/);
});

// Las mesas de plata de ALEPH: otro contrato, que el árbitro publica en `aleph`
// de /health con su propio veredicto (W12 de docs/MAINNET.md).

test("evaluarAleph: sin mesas de plata u ok no avisa; unverified pide otra mirada; blocked avisa", () => {
  const con = (aleph?: object) => ({ ok: true, escrow: "ok", ...(aleph ? { aleph } : {}) });
  assert.deepEqual(v.evaluarAleph(con()), {
    tipo: "aleph",
    problema: null,
    detalle: "sin mesas de plata",
  });
  assert.equal(v.evaluarAleph(con({ escrow: "ok" })).problema, null);
  const u = v.evaluarAleph(con({ escrow: "unverified" }));
  assert.equal(u.problema, null);
  assert.equal(u.reintentar, true);
  const b = v.evaluarAleph(con({ escrow: "blocked" }));
  assert.equal(b.tipo, "aleph");
  assert.match(b.problema, /aleph\.escrow: "blocked"/);
});

test("cada contrato con su aviso: uno cerrado no abre ni cierra el issue del otro", () => {
  const soloAleph = { ok: true, escrow: "ok", aleph: { escrow: "blocked" } };
  assert.equal(v.evaluarEscrow(soloAleph).problema, null);
  assert.ok(v.evaluarAleph(soloAleph).problema);
  const solo1v1 = { ok: true, escrow: "blocked", aleph: { escrow: "ok" } };
  assert.ok(v.evaluarEscrow(solo1v1).problema);
  const acciones = v.decidir(
    [v.evaluarEscrow(solo1v1), v.evaluarAleph(solo1v1)],
    [{ number: 8, body: "<!-- vigia:aleph -->" }],
  );
  assert.deepEqual(
    acciones.map((a: { accion: string; tipo: string }) => `${a.accion} ${a.tipo}`),
    ["abrir escrow", "cerrar aleph"],
  );
});

test("aleph: en un cambio de red el aviso dice cuántas salas faltan cerrar", () => {
  const r = v.evaluarAleph({
    ok: true,
    aleph: { escrow: "blocked", networkSwitch: { from: "84532:0xa", to: "8453:0xb", open: 2 } },
  });
  assert.match(r.problema, /2 sala\(s\) de la red anterior/);
});

test("aleph: su issue tiene título, marca y qué hacer propios", () => {
  const b = v.cuerpoIssue("aleph", "x");
  assert.ok(b.startsWith("<!-- vigia:aleph -->"));
  assert.match(b, /ALEPH_ESCROW_ADDRESS/);
  assert.match(v.tituloIssue("aleph"), /Aleph/);
  assert.notEqual(v.tituloIssue("aleph"), v.tituloIssue("escrow"));
});

test("mirarContratos: recién arrancado espera UNA vez por los dos, y lo que sigue sin verificar es un problema", async () => {
  const esperas: number[] = [];
  let lecturas = 0;
  const r = await v.mirarContratos({
    health: { ok: true, escrow: "unverified", aleph: { escrow: "unverified" } },
    releer: async () => {
      lecturas++;
      return { health: { ok: true, escrow: "ok", aleph: { escrow: "unverified" } } };
    },
    esperar: async (ms: number) => void esperas.push(ms),
  });
  assert.deepEqual(esperas, [90_000]);
  assert.equal(lecturas, 1);
  assert.deepEqual(
    r.map((x: { tipo: string }) => x.tipo),
    ["escrow", "aleph"],
  );
  assert.equal(r[0].problema, null);
  assert.match(r[1].problema, /aleph\.escrow: "unverified" después de 90 s/);
});

test("mirarContratos: con los dos verificados no espera, y si la segunda lectura falla no hay veredicto", async () => {
  const nunca = async () => assert.fail("no tenía que esperar ni releer");
  const bien = await v.mirarContratos({
    health: { ok: true, escrow: "ok", aleph: { escrow: "blocked" } },
    releer: nunca,
    esperar: nunca,
  });
  assert.equal(bien[0].problema, null);
  assert.ok(bien[1].problema);

  const caido = await v.mirarContratos({
    health: { ok: true, escrow: "blocked", aleph: { escrow: "unverified" } },
    releer: async () => ({ motivo: "HTTP 502" }),
    esperar: async () => {},
  });
  assert.ok(caido[0].problema, "el que ya tenía veredicto lo conserva");
  assert.equal(caido[1].sinDatos, true);
  const abiertos = [{ number: 5, body: "<!-- vigia:aleph -->" }];
  assert.deepEqual(v.decidir([caido[1]], abiertos), []);
});

test("mirarContratos: con el árbitro caído no abre ni cierra nada", async () => {
  const r = await v.mirarContratos({ health: undefined });
  assert.deepEqual(
    r.map((x: { tipo: string; sinDatos?: boolean }) => [x.tipo, x.sinDatos]),
    [
      ["escrow", true],
      ["aleph", true],
    ],
  );
});

test("evaluarUsdc: la implementación de las pruebas no avisa", async () => {
  const { f } = fetchFalso({
    eth_getStorageAt: rpcOk(slotDe(v.USDC_IMPL_ESPERADA)),
    eth_blockNumber: rpcOk("0x10"),
  });
  const r = await v.evaluarUsdc({ rpcUrl: "https://rpc.test", fetchImpl: f });
  assert.equal(r.problema, null);
});

test("evaluarUsdc: otra implementación avisa, con la nueva y el bloque para correr las pruebas", async () => {
  const nueva = "0x" + "ab".repeat(20);
  const { f } = fetchFalso({
    eth_getStorageAt: rpcOk(slotDe(nueva)),
    eth_blockNumber: rpcOk("0x3e8"),
  });
  const r = await v.evaluarUsdc({ rpcUrl: "https://rpc.test", fetchImpl: f });
  assert.match(r.problema, new RegExp(nueva));
  assert.match(r.problema, /Bloque actual: 1000\./);
});

test("evaluarUsdc: si el RPC falla no hay veredicto (ni abre ni cierra)", async () => {
  const { f } = fetchFalso({
    eth_getStorageAt: () => json({ jsonrpc: "2.0", id: 1, error: { message: "rate limited" } }),
  });
  const r = await v.evaluarUsdc({ rpcUrl: "https://rpc.test", fetchImpl: f });
  assert.equal(r.sinDatos, true);
  assert.deepEqual(v.decidir([r], [{ number: 7, body: "<!-- vigia:usdc -->" }]), []);
});

test("decidir: abre lo nuevo, no repite lo abierto y cierra lo que se normalizó", () => {
  const abiertos = [
    { number: 3, body: "<!-- vigia:escrow -->\nalgo" },
    { number: 4, body: "<!-- vigia:usdc -->\nalgo" },
  ];
  const acciones = v.decidir(
    [
      { tipo: "arbitro", problema: "caído" },
      { tipo: "escrow", problema: "blocked" },
      { tipo: "usdc", problema: null, detalle: "ok" },
    ],
    abiertos,
  );
  assert.deepEqual(acciones, [
    { accion: "abrir", tipo: "arbitro", problema: "caído" },
    { accion: "cerrar", tipo: "usdc", numero: 4, detalle: "ok" },
  ]);
});

test("cuerpoIssue: lleva la marca que lo identifica y qué hacer", () => {
  const b = v.cuerpoIssue("usdc", "cambió", new Date("2026-11-28T12:00:00Z"));
  assert.ok(b.startsWith("<!-- vigia:usdc -->"));
  assert.match(b, /FORK_BLOCK=<bloque>/);
  assert.match(b, /2026-11-28T12:00:00.000Z/);
  assert.match(v.tituloIssue("arbitro"), /no responde/);
});

test("gas: avisa con gas.low, con la dirección y el saldo; si no, ok", async () => {
  const gas = { enabled: true, address: "0xabc", balanceEth: "0.001", thresholdEth: "0.005" };
  const bajo = fetchFalso({ "/stats": () => json({ gas: { ...gas, low: true } }) });
  const r = v.evaluarGas(await v.leerGas({ url: URL_ARB, fetchImpl: bajo.f }));
  assert.equal(r.problema, "0.001 ETH en 0xabc (umbral 0.005 ETH)");
  const bien = fetchFalso({
    "/stats": () => json({ gas: { ...gas, balanceEth: "0.02", low: false } }),
  });
  assert.equal(v.evaluarGas(await v.leerGas({ url: URL_ARB, fetchImpl: bien.f })).problema, null);
  assert.match(v.cuerpoIssue("gas", r.problema), /mandar ETH/);
});

test("gas: sin /stats o con el monitor apagado no hay veredicto (ni abre ni cierra)", async () => {
  const caido = fetchFalso({ "/stats": () => json({}, 503) });
  const r1 = v.evaluarGas(await v.leerGas({ url: URL_ARB, fetchImpl: caido.f }));
  assert.equal(r1.sinDatos, true);
  const apagado = v.evaluarGas({ gas: { enabled: false } });
  assert.equal(apagado.sinDatos, true);
  assert.deepEqual(v.decidir([r1, apagado], [{ number: 9, body: "<!-- vigia:gas -->" }]), []);
});
