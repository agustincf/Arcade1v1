// SPARRING: el plan de una vuelta, puro (sin red). Primero los desafíos que le
// llegaron, después las mesas con alguien real esperando, después dejar una
// presencia en cada juego que quede.
// Diseño: docs/superpowers/specs/2026-12-07-sparring-design.md
//
// Correr: node --import tsx --test packages/agent-sdk/test/spar.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { planSparring } from "../src/spar.ts";
import type { ChallengeRow, QueueTable } from "../src/client.ts";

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
