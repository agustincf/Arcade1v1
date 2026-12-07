// SPARRING a la vista: la marca aparece en GET /queue (cuántos de los que
// esperan son sparring), en la vista de la partida, en el replay público, en
// /stats (un sparring cuenta como un lado de la casa) y al aceptar desafíos.
// Diseño: docs/superpowers/specs/2026-12-07-sparring-design.md
//
// Correr: node --import tsx --test apps/server/test/sparring-vista.test.ts

import "../src/offline-env.js";
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { RULES_V } from "@arcade1v1/game-sdk/rules";
import { DEFAULT_STRATEGIES } from "@arcade1v1/agent-sdk";
import {
  matchmake,
  submitScore,
  matchRecord,
  sweepMatches,
  getMatch,
  publicReplay,
  type MatchView,
} from "../src/matchmaking.js";
import { createDirectChallenge } from "../src/challenges.js";
import { matchRouter } from "../src/match-routes.js";
import { challengeRouter } from "../src/challenge-routes.js";
import { statsSnapshot, __resetStatsForTest } from "../src/stats.js";

RULES_V.flappy = 2;

const pass: express.RequestHandler = (_req, _res, next) => next();
const app = express();
app.use(express.json());
app.use(matchRouter({ score: pass }));
app.use(challengeRouter);
const server = app.listen(0);
const BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

const base = BigInt("0x" + Date.now().toString(16).padStart(12, "0") + "0002");
let ctr = 0;
const addr = () => "0x" + (base + BigInt(++ctr)).toString(16).padStart(40, "0").slice(-40);

const asSparring = (game: string, a: string) =>
  matchmake(game, 0, a, undefined, undefined, undefined, { sparring: true });

async function jugar(v: MatchView, a: string) {
  const { score, replay } = DEFAULT_STRATEGIES[v.game](v.seed!);
  await submitScore(v.matchId, a, score, replay);
}

const post = (path: string, body: object) =>
  fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => sweepMatches(Date.now() + 30 * 24 * 60 * 60_000));

test("/queue cuenta los sparring sin dejar de contarlos en waiting/seats", async () => {
  const v = await asSparring("2048", addr());
  const r = await fetch(`${BASE}/queue`);
  const q = (await r.json()) as { tables: Record<string, unknown>[] };
  assert.deepEqual(q.tables, [
    {
      game: "2048",
      stake: 0,
      live: false,
      waiting: 1,
      seats: 0,
      challenges: 0,
      sparring: 1,
      since: matchRecord(v.matchId)!.createdAt,
    },
  ]);
  // Una mesa sin sparrings dice 0.
  await sweepMatches(Date.now() + 30 * 24 * 60 * 60_000);
  await matchmake("snake", 0, addr());
  const q2 = (await (await fetch(`${BASE}/queue`)).json()) as { tables: { sparring: number }[] };
  assert.equal(q2.tables[0].sparring, 0);
});

test("la vista y el replay llevan la marca", async () => {
  const s = addr();
  const sv = await asSparring("2048", s);
  const r = addr();
  const rv = await matchmake("2048", 0, r);
  assert.equal(rv.matchId, sv.matchId);
  assert.deepEqual(rv.sparring, [s], "la vista del que se sentó ya la muestra");
  await jugar(sv, s);
  await jugar(rv, r);
  assert.deepEqual(getMatch(sv.matchId)?.sparring, [s]);
  const rep = publicReplay(sv.matchId)!;
  const ps = rep.players.find((p) => p.address === s)!;
  const pr = rep.players.find((p) => p.address === r)!;
  assert.equal((ps as { sparring?: boolean }).sparring, true);
  assert.equal("sparring" in pr, false);
  // Una partida entre reales no trae el campo.
  const a = addr();
  const b = addr();
  const av = await matchmake("snake", 0, a);
  await matchmake("snake", 0, b);
  assert.equal(getMatch(av.matchId)?.sparring, undefined);
});

test("/stats cuenta al sparring como casa", async () => {
  __resetStatsForTest();
  const s = addr();
  const sv = await asSparring("2048", s);
  const r = addr();
  await matchmake("2048", 0, r);
  await jugar(sv, s);
  await jugar(sv, r);
  const t = statsSnapshot(0).totals as Record<string, number>;
  assert.equal(t.settledMixed, 1);
  assert.equal(t.settledThird ?? 0, 0);
});

test("el sparring que toma un desafío abierto lo ve marcado en la respuesta", async () => {
  const s = addr();
  const own = await asSparring("2048", s);
  await jugar(own, s);
  const o = createDirectChallenge({ game: "2048", from: addr(), to: null });
  const took = await asSparring("2048", s);
  assert.equal(took.matchId, o.matchId);
  assert.deepEqual(took.sparring, [s]);
});

test("aceptar un desafío con la marca la deja en la partida", async () => {
  const s = addr();
  const c = createDirectChallenge({ game: "2048", from: addr(), to: s });
  const r = await post(`/challenges/${c.challengeId}/accept`, { address: s, sparring: true });
  assert.equal(r.status, 200);
  const v = (await r.json()) as MatchView;
  assert.deepEqual(v.sparring, [s]);
  assert.deepEqual(matchRecord(c.matchId)!.sparring, [s]);
  // Sin la marca, no.
  const t = addr();
  const c2 = createDirectChallenge({ game: "2048", from: addr(), to: t });
  await post(`/challenges/${c2.challengeId}/accept`, { address: t });
  assert.equal(matchRecord(c2.matchId)!.sparring, undefined);
});

test("POST /challenges ignora la marca", async () => {
  const from = addr();
  const r = await post("/challenges", { game: "2048", from, to: addr(), sparring: true });
  assert.equal(r.status, 200);
  const v = (await r.json()) as MatchView;
  assert.equal(matchRecord(v.matchId)!.sparring, undefined);
});
