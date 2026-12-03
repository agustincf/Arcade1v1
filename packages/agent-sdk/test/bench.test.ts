// El banco de pruebas local: juega la política del dev y las estrategias de la
// casa en las mismas partidas fijas, rechaza lo que rechazaría el árbitro y da
// promedio, percentiles y un ELO estimado. Todo en la máquina, sin red.
//
// Correr: node --import tsx --test packages/agent-sdk/test/bench.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { getStrategy, defaultParams, strategiesFor } from "@arcade1v1/strategies";
import {
  bench,
  benchSeed,
  benchSecret,
  estimateElo,
  summarize,
  formatBench,
  type BenchPolicy,
} from "../src/bench.js";

/** Una estrategia de la casa con sus parámetros por defecto, como `strategy(seed)`. */
const house = (id: string) => {
  const def = getStrategy(id)!;
  return (seed: number) => def.play(seed, defaultParams(def));
};

test("las partidas son fijas: la semilla y el secreto salen de sha256 del nombre", () => {
  assert.equal(
    benchSecret("2048", 0),
    "26ef885ee9269d068ed4b028b34137343dec95e25cb7dbd117a1eb66dc207a70",
  );
  assert.equal(benchSeed("2048", 0), 653232222);
  assert.notEqual(benchSeed("2048", 1), benchSeed("2048", 0));
  assert.notEqual(benchSeed("snake", 0), benchSeed("2048", 0));
});

test("sin política corre solo las estrategias de la casa, en las mismas partidas", async () => {
  const r = await bench({ game: "2048", seeds: 3 });
  assert.equal(r.game, "2048");
  assert.equal(r.seeds, 3);
  assert.equal(r.live, false);
  assert.deepEqual(
    r.rows.map((row) => row.name).sort(),
    strategiesFor("2048")
      .map((d) => d.id)
      .sort(),
  );
  for (const row of r.rows) {
    assert.equal(row.house, true);
    assert.equal(row.scores.length, 3);
    assert.deepEqual(row.rejected, []);
  }
});

test("una política igual a una estrategia de la casa saca sus mismos números y su mismo ELO", async () => {
  const r = await bench({
    game: "2048",
    seeds: 4,
    policy: { strategy: house("2048.priority") },
    name: "mine",
  });
  const mine = r.rows.find((row) => row.name === "mine")!;
  const theirs = r.rows.find((row) => row.name === "2048.priority")!;
  assert.equal(mine.house, false);
  assert.deepEqual(mine.scores, theirs.scores);
  assert.equal(mine.mean, theirs.mean);
  assert.equal(mine.elo, theirs.elo);
});

test("un puntaje inflado es un rechazo por score mismatch, con puntaje 0", async () => {
  const play = house("2048.priority");
  const r = await bench({
    game: "2048",
    seeds: 2,
    policy: { strategy: (seed) => ({ ...play(seed), score: play(seed).score + 4 }) },
  });
  const mine = r.rows.find((row) => !row.house)!;
  assert.deepEqual(mine.scores, [0, 0]);
  assert.equal(mine.rejected.length, 2);
  assert.match(mine.rejected[0].reason, /score mismatch/);
  assert.equal(mine.rejected[0].index, 0);
});

test("un replay de otra semilla es un rechazo por seed mismatch", async () => {
  const play = house("2048.priority");
  const r = await bench({ game: "2048", seeds: 1, policy: { strategy: (seed) => play(seed + 1) } });
  assert.match(r.rows.find((row) => !row.house)!.rejected[0].reason, /seed mismatch/);
});

test("un replay de Snake sin la versión de reglas es un rechazo, como en el árbitro", async () => {
  const play = house("snake.greedy");
  const r = await bench({
    game: "snake",
    seeds: 1,
    policy: {
      strategy: (seed) => {
        const res = play(seed);
        const { v: _v, ...replay } = res.replay as Record<string, unknown>;
        return { score: res.score, replay };
      },
    },
  });
  assert.match(r.rows.find((row) => !row.house)!.rejected[0].reason, /rules version/);
});

test("una política que tira es un rechazo con su mensaje, y el banco sigue", async () => {
  const r = await bench({
    game: "2048",
    seeds: 2,
    policy: {
      strategy: () => {
        throw new Error("boom");
      },
    },
  });
  const mine = r.rows.find((row) => !row.house)!;
  assert.equal(mine.rejected.length, 2);
  assert.match(mine.rejected[1].reason, /boom/);
});

test("en vivo: una acción que el juego no tiene es un rechazo", async () => {
  const policy: BenchPolicy = { liveStrategy: () => ({ maxTicks: 600, decide: () => "x" }) };
  const r = await bench({ game: "racing", seeds: 1, policy });
  assert.equal(r.live, true);
  assert.match(r.rows.find((row) => !row.house)!.rejected[0].reason, /unknown action "x"/);
});

test("en vivo: liveStrategy vale como fábrica o como objeto, con el mismo resultado", async () => {
  const make = () => ({ maxTicks: 900, decide: () => null });
  const a = await bench({ game: "invaders", seeds: 1, policy: { liveStrategy: make } });
  const b = await bench({ game: "invaders", seeds: 1, policy: { liveStrategy: make() } });
  const mine = (r: typeof a) => r.rows.find((row) => !row.house)!;
  assert.deepEqual(mine(a).scores, mine(b).scores);
  assert.deepEqual(mine(a).rejected, []);
});

test("una política sin la forma que pide el juego se rechaza antes de jugar", async () => {
  await assert.rejects(
    bench({ game: "racing", seeds: 1, policy: { strategy: house("2048.priority") } }),
    /racing is played live: .*liveStrategy/,
  );
  await assert.rejects(
    bench({
      game: "2048",
      seeds: 1,
      policy: { liveStrategy: () => ({ maxTicks: 1, decide: () => null }) },
    }),
    /2048 is played with a seed: .*strategy/,
  );
});

test("valida el juego y la cantidad de partidas", async () => {
  await assert.rejects(bench({ game: "chess" }), /unknown game "chess"/);
  await assert.rejects(bench({ game: "2048", seeds: 0 }), /seeds/);
  await assert.rejects(bench({ game: "2048", seeds: 1.5 }), /seeds/);
});

test("es determinista: dos corridas dan el mismo reporte", async () => {
  const policy: BenchPolicy = { strategy: house("2048.corner") };
  assert.deepEqual(
    await bench({ game: "2048", seeds: 3, policy }),
    await bench({ game: "2048", seeds: 3, policy }),
  );
});

test("summarize: promedio y percentiles por rango más cercano", () => {
  assert.deepEqual(summarize([10, 1, 2, 3, 4, 5, 6, 7, 8, 9]), {
    mean: 5.5,
    p10: 1,
    p50: 5,
    p90: 9,
    min: 1,
    max: 10,
  });
});

test("estimateElo: parejos quedan en 1000; quien gana todo queda arriba y finito", () => {
  const even = estimateElo(2, [
    { a: 0, b: 1, scoreA: 1 },
    { a: 0, b: 1, scoreA: 0 },
  ]);
  assert.equal(Math.round(even[0]), 1000);
  assert.equal(Math.round(even[1]), 1000);
  const sweep = estimateElo(
    2,
    Array.from({ length: 10 }, () => ({ a: 0, b: 1, scoreA: 1 as const })),
  );
  assert.ok(Number.isFinite(sweep[0]) && Number.isFinite(sweep[1]));
  assert.ok(sweep[0] > 1000 && sweep[1] < 1000);
});

test("formatBench: una tabla con cada jugador, sus números y la aclaración del ELO", async () => {
  const r = await bench({ game: "2048", seeds: 2, policy: { strategy: house("2048.priority") } });
  const out = formatBench(r);
  assert.match(out, /2048/);
  assert.match(out, /your policy/);
  assert.match(out, /2048\.corner/);
  assert.match(out, /mean/);
  assert.match(out, /ELO/);
  assert.match(out, /estimate/i);
});

test("el agent-sdk re-exporta describeState y la descripción de cada juego", async () => {
  const sdk = await import("../src/index.js");
  for (const name of [
    "describeState",
    "describe2048",
    "describeTetris",
    "describeSnake",
    "describeFlappy",
    "describeRacing",
    "describeInvaders",
  ]) {
    assert.equal(typeof (sdk as Record<string, unknown>)[name], "function", name);
  }
});
