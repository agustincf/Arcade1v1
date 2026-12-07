// SPARRING (ladder gratis): un agente de práctica se anuncia con `sparring: true`
// al pedir partida. El árbitro nunca empareja dos sparrings, a quien llega sin
// la marca le da primero un rival real, les da un cupo propio de presencias
// (SPARRING_PER_GAME) y sus asientos no cuentan en los topes de los reales.
// Diseño: docs/superpowers/specs/2026-12-07-sparring-design.md
//
// Correr: node --import tsx --test apps/server/test/sparring.test.ts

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
  allMatches,
  SparringNotNeededError,
  type MatchView,
} from "../src/matchmaking.js";
import { createDirectChallenge } from "../src/challenges.js";
import { matchRouter } from "../src/match-routes.js";
import { errorCodes } from "../src/error-codes.js";

RULES_V.flappy = 2;

const pass: express.RequestHandler = (_req, _res, next) => next();
const app = express();
app.use(errorCodes());
app.use(express.json());
app.use(matchRouter({ score: pass }));
const server = app.listen(0);
const BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

const base = BigInt("0x" + Date.now().toString(16).padStart(12, "0") + "0001");
let ctr = 0;
const addr = () => "0x" + (base + BigInt(++ctr)).toString(16).padStart(40, "0").slice(-40);

const SPAR = { sparring: true } as const;
const asSparring = (game: string, a: string) =>
  matchmake(game, 0, a, undefined, undefined, undefined, SPAR);

/** Juega la partida con la estrategia de la casa y presenta el intento. */
async function jugar(v: MatchView, a: string) {
  const { score, replay } = DEFAULT_STRATEGIES[v.game](v.seed!);
  await submitScore(v.matchId, a, score, replay);
}

/** Convierte una espera fresca en asiento guardado (nació hace 2 h). */
async function guardarAsiento(id: string) {
  const m = matchRecord(id)!;
  m.createdAt -= 2 * 60 * 60_000;
  m.submitDeadline = m.submitDeadline! - 2 * 60 * 60_000;
  await sweepMatches();
  assert.ok(matchRecord(id)?.seatUntil, "quedó como asiento guardado");
}

/** Una espera REAL junto a la presencia de un sparring. Por las reglas nuevas
 *  no pueden convivir (el que llega se sienta con el otro), salvo por una
 *  carrera: la armamos pidiendo con la marca y sacándosela al registro. */
async function esperaReal(game: string, a: string): Promise<MatchView> {
  const v = await asSparring(game, a);
  matchRecord(v.matchId)!.sparring = undefined;
  return v;
}

const contar = () => [...allMatches()].length;

beforeEach(async () => {
  delete process.env.SPARRING_PER_GAME;
  delete process.env.SEATS_TOTAL;
  await sweepMatches(Date.now() + 30 * 24 * 60 * 60_000);
});

test("dos sparrings nunca se emparejan", async () => {
  const s1 = await asSparring("2048", addr());
  const s2 = await asSparring("2048", addr());
  assert.notEqual(s1.matchId, s2.matchId);
  assert.equal(matchRecord(s1.matchId)!.p2, undefined);
  assert.equal(matchRecord(s2.matchId)!.p2, undefined);
});

test("quien llega sin marca toma primero al real, después el abierto, después al sparring", async () => {
  const s = addr();
  const sv = await asSparring("2048", s);
  const r1 = addr();
  const r1v = await esperaReal("2048", r1);
  const r2 = addr();
  const o = createDirectChallenge({ game: "2048", from: r2, to: null });

  const a = await matchmake("2048", 0, addr());
  assert.equal(a.matchId, r1v.matchId, "el real, aunque el sparring esperaba desde antes");
  const b = await matchmake("2048", 0, addr());
  assert.equal(b.matchId, o.matchId, "después el desafío abierto");
  const c = await matchmake("2048", 0, addr());
  assert.equal(c.matchId, sv.matchId, "el sparring, solo cuando no hay nadie más");
  assert.deepEqual(matchRecord(sv.matchId)!.sparring, [s]);
});

test("un real que re-pregunta después de sentarse con un sparring recibe esa misma partida", async () => {
  // Dos sparrings con su presencia: lo normal con el oficial + uno de la comunidad.
  const s1 = await asSparring("2048", addr());
  const s2 = await asSparring("2048", addr());
  const r = addr();
  const first = await matchmake("2048", 0, r);
  assert.equal(first.matchId, s1.matchId);
  const again = await matchmake("2048", 0, r); // un reintento, un doble click
  assert.equal(again.matchId, s1.matchId, "la misma, no una segunda partida");
  assert.equal(matchRecord(s2.matchId)!.p2, undefined, "la otra presencia sigue libre");
  // Ya jugada, pide otra: ahí sí se sienta con el segundo.
  await jugar(first, r);
  const next = await matchmake("2048", 0, r);
  assert.equal(next.matchId, s2.matchId);
});

test("un sparring que se sentó con un real y no jugó recibe esa partida al volver", async () => {
  const r = addr();
  const rv = await matchmake("2048", 0, r);
  await jugar(rv, r);
  const s = addr();
  const took = await asSparring("2048", s);
  assert.equal(took.matchId, rv.matchId);
  // La vuelta se cortó antes de jugar: la próxima la retoma.
  const again = await asSparring("2048", s);
  assert.equal(again.matchId, rv.matchId);
});

test("entre una partida real y otra, un p2 real que re-pregunta sigue como antes", async () => {
  const w = addr();
  const wv = await matchmake("snake", 0, w);
  const r = addr();
  assert.equal((await matchmake("snake", 0, r)).matchId, wv.matchId);
  const again = await matchmake("snake", 0, r);
  assert.notEqual(again.matchId, wv.matchId, "sin sparring en la partida, no cambia nada");
});

test("sparring sin nadie real y con el cupo lleno: 409 SPARRING_NOT_NEEDED y nada creado", async () => {
  process.env.SPARRING_PER_GAME = "2";
  await asSparring("2048", addr());
  await asSparring("2048", addr());
  const antes = contar();
  await assert.rejects(() => asSparring("2048", addr()), SparringNotNeededError);
  assert.equal(contar(), antes);
  // Otro juego tiene su propio cupo.
  await asSparring("snake", addr());
});

test("una presencia por dirección y juego: el mismo sparring ya jugado recibe 409", async () => {
  const s = addr();
  const v = await asSparring("2048", s);
  await jugar(v, s);
  const antes = contar();
  await assert.rejects(() => asSparring("2048", s), /sparring not needed: 2048/);
  assert.equal(contar(), antes);
  // Con su presencia ya hecha asiento, igual.
  await guardarAsiento(v.matchId);
  await assert.rejects(() => asSparring("2048", s), SparringNotNeededError);
});

test("una presencia jugada que pasó la hora y todavía no es asiento sigue contando", async () => {
  // El hueco entre `pruneQueue` (la saca de la fila a la hora) y el barrendero
  // (la hace asiento en su próximo tick): no se puede dejar una segunda.
  const s = addr();
  const v = await asSparring("2048", s);
  await jugar(v, s);
  matchRecord(v.matchId)!.createdAt -= 61 * 60_000;
  const antes = contar();
  await assert.rejects(() => asSparring("2048", s), SparringNotNeededError);
  assert.equal(contar(), antes);
  // Y cuenta para el cupo del juego.
  process.env.SPARRING_PER_GAME = "2";
  await asSparring("2048", addr());
  await assert.rejects(() => asSparring("2048", addr()), SparringNotNeededError);
});

test("una presencia sin jugar que pasó la hora (fuera de la fila) se devuelve, no se duplica", async () => {
  const s = addr();
  const v = await asSparring("2048", s);
  matchRecord(v.matchId)!.createdAt -= 61 * 60_000; // su ventana de 2 h sigue abierta
  const again = await asSparring("2048", s);
  assert.equal(again.matchId, v.matchId);
});

test("sparring con presencia propia sin jugar: se la devuelve", async () => {
  const s = addr();
  const v = await asSparring("2048", s);
  const again = await asSparring("2048", s);
  assert.equal(again.matchId, v.matchId);
});

test("sparring con su espera ya jugada + alguien real: se sienta y su espera sigue en la fila", async () => {
  const s = addr();
  const own = await asSparring("2048", s);
  await jugar(own, s);
  const r = addr();
  const rv = await esperaReal("2048", r);
  const took = await asSparring("2048", s);
  assert.equal(took.matchId, rv.matchId);
  assert.equal(matchRecord(rv.matchId)!.p2, s);
  assert.deepEqual(matchRecord(rv.matchId)!.sparring, [s]);
  // Su propia espera sigue: el próximo real se sienta ahí.
  const t = await matchmake("2048", 0, addr());
  assert.equal(t.matchId, own.matchId);
});

test("sparring con su asiento guardado + alguien real: se sienta y su asiento sigue en la fila", async () => {
  const s = addr();
  const own = await asSparring("2048", s);
  await jugar(own, s);
  await guardarAsiento(own.matchId);
  const rv = await esperaReal("2048", addr());
  const took = await asSparring("2048", s);
  assert.equal(took.matchId, rv.matchId);
  const t = await matchmake("2048", 0, addr());
  assert.equal(t.matchId, own.matchId, "un real se sienta en el asiento del sparring");
});

test("el sparring toma un desafío abierto aunque tenga su presencia", async () => {
  const s = addr();
  const own = await asSparring("2048", s);
  await jugar(own, s);
  const o = createDirectChallenge({ game: "2048", from: addr(), to: null });
  const took = await asSparring("2048", s);
  assert.equal(took.matchId, o.matchId);
  assert.equal(took.role, "p2");
  assert.deepEqual(matchRecord(o.matchId)!.sparring, [s]);
});

test("los asientos de sparring no tocan los topes reales", async () => {
  process.env.SEATS_TOTAL = "1";
  const r = addr();
  const rv = await matchmake("snake", 0, r);
  await jugar(rv, r);
  await guardarAsiento(rv.matchId); // el único lugar real, ocupado
  const s = addr();
  const sv = await asSparring("2048", s);
  await jugar(sv, s);
  await guardarAsiento(sv.matchId); // igual se guarda: no cuenta en el tope
  // Y un real en otro juego sigue sin lugar (el tope real no cambió).
  const r2 = addr();
  const r2v = await matchmake("tetris", 0, r2);
  await jugar(r2v, r2);
  const m = matchRecord(r2v.matchId)!;
  m.createdAt -= 2 * 60 * 60_000;
  m.submitDeadline = m.submitDeadline! - 2 * 60 * 60_000;
  await sweepMatches();
  assert.equal(matchRecord(r2v.matchId), undefined, "sin lugar real: se descarta como antes");
});

test("stake > 0 con la marca: sparring is free ladder only", async () => {
  await assert.rejects(
    () => matchmake("flappy", 1, addr(), undefined, undefined, undefined, SPAR),
    /^Error: sparring is free ladder only/,
  );
});

test("POST /matchmake con sparring: true pasa la marca; el 409 trae code y hint", async () => {
  const post = (body: object) =>
    fetch(`${BASE}/matchmake`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const s = addr();
  const r1 = await post({ game: "2048", stake: 0, address: s, sparring: true });
  assert.equal(r1.status, 200);
  const v = (await r1.json()) as MatchView;
  assert.deepEqual(matchRecord(v.matchId)!.sparring, [s]);
  await jugar(v, s);
  const r2 = await post({ game: "2048", stake: 0, address: s, sparring: true });
  assert.equal(r2.status, 409);
  const body = (await r2.json()) as { error: string; code: string; hint: string };
  assert.equal(body.code, "SPARRING_NOT_NEEDED");
  assert.ok(body.hint.length > 0);
  // Con stake > 0: 400 con su código.
  const r3 = await post({ game: "flappy", stake: 1, address: addr(), sparring: true });
  assert.equal(r3.status, 400);
  assert.equal(((await r3.json()) as { code: string }).code, "SPARRING_FREE_LADDER_ONLY");
});
