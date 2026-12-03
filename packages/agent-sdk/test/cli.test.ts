// La CLI `arcade1v1` (el paquete `arcade1v1` solo la llama): `bench` corre el
// banco local, `play` juega una partida en la ladder gratis. Los tests le
// inyectan la salida y, para `play`, un agente falso: no tocan la red.
//
// Correr: node --import tsx --test packages/agent-sdk/test/cli.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { runCli, type CliIO } from "../src/cli.js";

const here = dirname(fileURLToPath(import.meta.url));
const KEY = `0x${"11".repeat(32)}`;

/** Salida capturada y un agente falso que anota cómo lo llamaron. */
function harness(opts: { env?: Record<string, string>; view?: Record<string, unknown> } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const created: { arbiterUrl: string; privateKey?: string }[] = [];
  const calls: Record<string, unknown>[] = [];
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
      };
    },
  };
  return { io, out: () => out.join("\n"), err: () => err.join("\n"), created, calls };
}

test("help, o sin argumentos: muestra el uso y sale con 0", async () => {
  for (const argv of [["help"], [], ["--help"]]) {
    const h = harness();
    assert.equal(await runCli(argv, h.io), 0);
    assert.match(h.out(), /Usage:/);
    assert.match(h.out(), /bench/);
    assert.match(h.out(), /play/);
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
