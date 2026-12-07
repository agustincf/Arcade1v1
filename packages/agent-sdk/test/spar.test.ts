// SPARRING: el plan de una vuelta, puro (sin red). Primero los desafíos que le
// llegaron, después las mesas con alguien real esperando, después dejar una
// presencia en cada juego que quede.
// Diseño: docs/superpowers/specs/2026-12-07-sparring-design.md
//
// Correr: node --import tsx --test packages/agent-sdk/test/spar.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { planSparring, sparRound, type SparDeps } from "../src/spar.ts";
import type { ChallengeRow, QueueTable } from "../src/client.ts";
import { RULES_V } from "@arcade1v1/game-sdk/rules";

const row = (o: Partial<ChallengeRow> & { challengeId: string; game: string }): ChallengeRow => ({
  from: "0xaaa",
  to: "0xbbb",
  createdAt: 1,
  expiresAt: 2,
  played: true,
  fromRating: 1000,
  ...o,
});

const table = (o: Partial<QueueTable> & { game: string }): QueueTable => ({
  stake: 0,
  live: false,
  waiting: 0,
  seats: 0,
  challenges: 0,
  sparring: 0,
  since: 1,
  ...o,
});

test("planSparring: desafíos, después rivales reales, después asientos", () => {
  const plan = planSparring(
    [
      table({ game: "2048", waiting: 1 }),
      table({ game: "racing", live: true, seats: 1, sparring: 1 }),
      table({ game: "racing", stake: 1, live: true, waiting: 1 }),
    ],
    [row({ challengeId: "ch_1", game: "tetris" })],
    ["2048", "racing", "tetris"],
  );
  assert.deepEqual(plan, [
    { kind: "challenge", game: "tetris", challengeId: "ch_1" },
    { kind: "rival", game: "2048" },
    { kind: "seat", game: "racing" },
    { kind: "seat", game: "tetris" },
  ]);
});

test("planSparring: un desafío por juego, y solo de los juegos pedidos", () => {
  const plan = planSparring(
    [],
    [
      row({ challengeId: "ch_1", game: "snake" }),
      row({ challengeId: "ch_2", game: "snake" }),
      row({ challengeId: "ch_3", game: "flappy" }),
    ],
    ["snake"],
  );
  assert.deepEqual(plan, [
    { kind: "challenge", game: "snake", challengeId: "ch_1" },
    { kind: "seat", game: "snake" },
  ]);
});

test("planSparring: los desafíos abiertos de la cola cuentan como alguien real", () => {
  const plan = planSparring([table({ game: "snake", challenges: 1 })], [], ["snake"]);
  assert.deepEqual(plan, [{ kind: "rival", game: "snake" }]);
});

test("planSparring: una mesa con solo sparrings no es un rival", () => {
  const plan = planSparring(
    [table({ game: "2048", waiting: 1, seats: 1, sparring: 2 })],
    [],
    ["2048"],
  );
  assert.deepEqual(plan, [{ kind: "seat", game: "2048" }]);
});

test("planSparring: árbitro sin el campo sparring (anterior a 3.21) cuenta todo como real", () => {
  const t = table({ game: "2048", waiting: 1 });
  delete (t as Partial<QueueTable>).sparring;
  delete (t as Partial<QueueTable>).challenges;
  assert.deepEqual(planSparring([t], [], ["2048"]), [{ kind: "rival", game: "2048" }]);
});

test("sparRound: pide la política de nuevo para cada partida (una liveStrategy por partida)", async () => {
  const got: unknown[] = [];
  let n = 0;
  const deps: SparDeps = {
    address: "0xAA",
    queue: async () => ({ now: 1, tables: [] }),
    challenges: async () => ({
      now: 1,
      open: [],
      outgoing: [],
      incoming: [row({ challengeId: "ch_1", game: "racing" })],
    }),
    acceptChallenge: async (_id, args) => {
      got.push(args.liveStrategy);
      return {
        matchId: "m_1",
        game: "racing",
        stake: 0,
        status: "settled",
        scores: { "0xaa": 5 },
      } as never;
    },
    playAndSubmit: async (args) => {
      got.push(args.liveStrategy);
      return { matchId: "m_2", game: "racing", stake: 0, status: "waiting", scores: {} } as never;
    },
  };
  const r = await sparRound(deps, {
    games: ["racing"],
    strategyFor: () => ({ liveStrategy: { maxTicks: ++n, decide: () => null } }),
  });
  assert.deepEqual(
    r.results.map((x) => x.outcome),
    ["played", "played"],
  );
  assert.equal(r.results[0].score, 5);
  assert.equal(got.length, 2);
  assert.notEqual(got[0], got[1]);
});

test("sparRound: una política que tira al armar la partida es un error de ese paso", async () => {
  let calls = 0;
  const deps: SparDeps = {
    address: "0xaa",
    queue: async () => ({ now: 1, tables: [] }),
    challenges: async () => ({ now: 1, open: [], outgoing: [], incoming: [] }),
    acceptChallenge: async () => {
      throw new Error("unused");
    },
    playAndSubmit: async (args) =>
      ({
        matchId: `m_${args.game}`,
        game: args.game,
        stake: 0,
        status: "waiting",
        scores: {},
      }) as never,
  };
  const r = await sparRound(deps, {
    games: ["2048", "snake"],
    strategyFor: (g) => {
      if (g === "2048" && ++calls > 1) throw new Error("no brain today");
      return {};
    },
  });
  assert.deepEqual(
    r.results.map((x) => [x.action.game, x.outcome]),
    [
      ["2048", "error"],
      ["snake", "played"],
    ],
  );
  assert.match(r.results[0].error!, /no brain today/);
});

test("sparRound: un juego con otras reglas en el árbitro se saltea antes de cualquier POST", async () => {
  const played: string[] = [];
  const deps: SparDeps = {
    address: "0xaa",
    queue: async () => ({
      now: 1,
      tables: [table({ game: "2048", waiting: 1 })],
    }),
    challenges: async () => ({
      now: 1,
      open: [],
      outgoing: [],
      incoming: [row({ challengeId: "ch_1", game: "2048" })],
    }),
    rules: async () => ({ ...RULES_V, "2048": (RULES_V["2048"] ?? 1) + 1 }),
    acceptChallenge: async () => {
      played.push("accept");
      throw new Error("no debería aceptar");
    },
    playAndSubmit: async (args) => {
      played.push(args.game);
      return {
        matchId: `m_${args.game}`,
        game: args.game,
        stake: 0,
        status: "waiting",
        scores: {},
      } as never;
    },
  };
  const r = await sparRound(deps, { games: ["2048", "snake"] });
  assert.deepEqual(played, ["snake"], "nada de 2048: ni el desafío ni el rival");
  const e = r.results.find((x) => x.action.game === "2048")!;
  assert.equal(e.outcome, "error");
  assert.equal(e.code, "RULES_VERSION_MISMATCH");
  assert.match(e.error!, /rules version mismatch for 2048/);
  assert.equal(r.results.find((x) => x.action.game === "snake")!.outcome, "played");
});

test("sparRound: sin /health (o sin rules) juega igual", async () => {
  const deps: SparDeps = {
    address: "0xaa",
    queue: async () => ({ now: 1, tables: [] }),
    challenges: async () => ({ now: 1, open: [], outgoing: [], incoming: [] }),
    rules: async () => {
      throw new Error("404");
    },
    acceptChallenge: async () => {
      throw new Error("unused");
    },
    playAndSubmit: async (args) =>
      ({ matchId: "m_1", game: args.game, stake: 0, status: "waiting", scores: {} }) as never,
  };
  const r = await sparRound(deps, { games: ["2048"] });
  assert.equal(r.results[0].outcome, "played");
});

test("sparRound: el error del árbitro trae su code en el resultado", async () => {
  const { ArbiterError } = await import("../src/client.ts");
  const deps: SparDeps = {
    address: "0xaa",
    queue: async () => ({ now: 1, tables: [] }),
    challenges: async () => ({ now: 1, open: [], outgoing: [], incoming: [] }),
    acceptChallenge: async () => {
      throw new Error("unused");
    },
    playAndSubmit: async () => {
      throw new ArbiterError(
        "boom",
        400,
        JSON.stringify({ error: "rules", code: "RULES_VERSION_MISMATCH", hint: "upgrade" }),
      );
    },
  };
  const r = await sparRound(deps, { games: ["2048"] });
  assert.equal(r.results[0].code, "RULES_VERSION_MISMATCH");
});
