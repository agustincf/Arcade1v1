// LA ESPERA NO SE TIRA (asiento guardado, ladder gratis). Antes, si nadie
// llegaba en una hora (WAIT_TTL), el árbitro borraba la partida y el intento del
// que esperaba se perdía. Ahora, si ya jugó (y sacó más de 0), su partida queda
// como asiento unos días: el próximo que llega a esa mesa juega la misma semilla
// —o el mismo secreto en vivo, que nunca se publicó— con su propia ventana, y el
// que esperaba recibe el resultado tarde por GET /match/:id.
// Diseño: docs/superpowers/specs/2026-12-02-asiento-guardado-y-cola-design.md
//
// Correr: node --import tsx --test apps/server/test/asiento-guardado.test.ts

import "../src/offline-env.js";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Game2048, type Dir } from "@arcade1v1/game-sdk/g2048";
import { RULES_V } from "@arcade1v1/game-sdk/rules";
import { liveSecretHash } from "@arcade1v1/game-sdk/live";
import { FlappyEngine, FLAPPY_CONST } from "@arcade1v1/game-sdk/flappy";
import { playFlappyLive, type FlappyLiveReply } from "@arcade1v1/game-sdk/flappy-live";
import {
  matchmake,
  submitScore,
  getMatch,
  matchRecord,
  sweepMatches,
  peekWaiterAddress,
  WAIT_TTL,
  SUBMIT_WINDOW_MS,
} from "../src/matchmaking.js";
import { liveStart, liveCommit, type LiveStartView } from "../src/live.js";

RULES_V.flappy = 2;

const H = 60 * 60_000;
const D = 24 * H;
const GRACE = 15 * 60_000; // el margen del barrendero sobre la ventana de envío

const base = BigInt("0x" + Date.now().toString(16).padStart(12, "0") + "0000");
let ctr = 0;
const addr = () => "0x" + (base + BigInt(++ctr)).toString(16).padStart(40, "0").slice(-40);

function play2048(seed: number | undefined, maxMoves = 40) {
  if (seed === undefined) throw new Error("2048 sin semilla");
  const g = new Game2048(seed);
  const moves: Dir[] = [];
  const dirs: Dir[] = ["left", "up", "right", "down"];
  for (let i = 0; !g.over && moves.length < maxMoves && i < 4000; i++) {
    if (g.move(dirs[i % 4])) moves.push(dirs[i % 4]);
  }
  return { score: g.score, replay: { seed, moves } };
}

/** `who` pide partida de 2048, nadie lo espera, y presenta su intento. */
async function waitAndPlay(who = addr()) {
  const v = await matchmake("2048", 0, who);
  assert.equal(v.role, "p1", "tenía que quedar esperando");
  const run = play2048(v.seed);
  assert.ok(run.score > 0);
  await submitScore(v.matchId, who, run.score, run.replay);
  return { id: v.matchId, a: who, createdAt: matchRecord(v.matchId)!.createdAt, score: run.score };
}

/** Corre el reloj de una partida hacia atrás: como si hubiera nacido `ms` antes. */
function nacioAntes(id: string, ms: number) {
  const m = matchRecord(id)!;
  m.createdAt -= ms;
  m.submitDeadline = (m.submitDeadline ?? m.createdAt + SUBMIT_WINDOW_MS) - ms;
}

/** Pasó la hora de espera de esa partida. */
const vencer = (createdAt: number) => sweepMatches(createdAt + WAIT_TTL + 1);

beforeEach(async () => {
  delete process.env.SEATS_PER_PLAYER;
  delete process.env.SEATS_PER_GAME;
  delete process.env.SEATS_TOTAL;
  // Cada prueba arranca con la fila vacía: lo de las anteriores vence.
  await sweepMatches(Date.now() + 30 * D);
});

test("una espera vencida cuyo dueño jugó queda guardada como asiento", async () => {
  const s = await waitAndPlay();
  await vencer(s.createdAt);
  const v = getMatch(s.id, s.a)!;
  assert.equal(v.status, "waiting");
  assert.equal(v.seatUntil, s.createdAt + 3 * D);

  // El próximo que llega a la mesa se sienta en ese asiento, con la misma semilla.
  const b = addr();
  const vb = await matchmake("2048", 0, b);
  assert.equal(vb.matchId, s.id);
  assert.equal(vb.role, "p2");
  assert.equal(vb.seed, matchRecord(s.id)!.seed);
  assert.equal(vb.rivalSubmitted, true);
  assert.equal(vb.seatUntil, undefined, "ya no es un asiento: tiene rival");
});

test("el que se sienta en un asiento viejo tiene sus 2 horas y el que esperaba ve el resultado tarde", async () => {
  const s = await waitAndPlay();
  nacioAntes(s.id, D); // nadie vino en un día
  await sweepMatches();

  const b = addr();
  const vb = await matchmake("2048", 0, b);
  assert.equal(vb.matchId, s.id);
  assert.ok(matchRecord(s.id)!.submitDeadline! >= Date.now() + SUBMIT_WINDOW_MS - 60_000);
  const run = play2048(vb.seed, 6);
  const after = await submitScore(s.id, b, run.score, run.replay);
  assert.ok(after.status === "settled" || after.status === "draw");

  const va = getMatch(s.id, s.a)!;
  assert.equal(va.yourScore, s.score);
  assert.equal(va.rivalScore, run.score);
  assert.equal(typeof va.ratingDelta, "number");
});

test("sin jugar no se guarda todavía, pero conserva su ventana: si juega a tiempo, se guarda", async () => {
  const a = addr();
  const v = await matchmake("2048", 0, a);
  const c0 = matchRecord(v.matchId)!.createdAt;
  await vencer(c0);

  // Nadie se sienta con alguien que no jugó y al que le queda poco tiempo.
  const vb = await matchmake("2048", 0, addr());
  assert.notEqual(vb.matchId, v.matchId);
  assert.equal(vb.role, "p1");

  const run = play2048(v.seed);
  await submitScore(v.matchId, a, run.score, run.replay);
  await sweepMatches(c0 + WAIT_TTL + 2);
  assert.equal(getMatch(v.matchId, a)!.seatUntil, c0 + 3 * D);
});

test("sin jugar en su ventana, se borra como antes", async () => {
  const a = addr();
  const v = await matchmake("2048", 0, a);
  const c0 = matchRecord(v.matchId)!.createdAt;
  await vencer(c0);
  assert.ok(getMatch(v.matchId, a), "todavía puede jugar");
  await sweepMatches(c0 + SUBMIT_WINDOW_MS + GRACE + 1);
  assert.equal(getMatch(v.matchId, a), null);
});

test("con puntaje 0 no se guarda", async () => {
  const a = addr();
  const v = await matchmake("2048", 0, a);
  await submitScore(v.matchId, a, 0, { seed: v.seed, moves: [] });
  await vencer(matchRecord(v.matchId)!.createdAt);
  assert.equal(getMatch(v.matchId, a), null);
});

test("el que vuelve a pedir partida no recibe su propio asiento", async () => {
  const s = await waitAndPlay();
  await vencer(s.createdAt);
  const again = await matchmake("2048", 0, s.a);
  assert.notEqual(again.matchId, s.id);
  assert.equal(again.role, "p1");
  assert.equal(again.status, "waiting");
  // El próximo rival se sienta en el asiento (el más viejo), no en la espera nueva.
  const vb = await matchmake("2048", 0, addr());
  assert.equal(vb.matchId, s.id);
});

test("un asiento que nadie juega vence a los 3 días", async () => {
  const s = await waitAndPlay();
  await vencer(s.createdAt);
  await sweepMatches(s.createdAt + 3 * D - 1);
  assert.ok(getMatch(s.id, s.a));
  await sweepMatches(s.createdAt + 3 * D + 1);
  assert.equal(getMatch(s.id, s.a), null);
});

test("tope por jugador: el intento que no entra se borra y el guardado no se toca", async () => {
  process.env.SEATS_PER_PLAYER = "1";
  const s1 = await waitAndPlay();
  await vencer(s1.createdAt);
  const s2 = await waitAndPlay(s1.a);
  await sweepMatches(s2.createdAt + WAIT_TTL + 1);
  assert.equal(getMatch(s1.id, s1.a)!.seatUntil, s1.createdAt + 3 * D);
  assert.equal(getMatch(s2.id, s1.a), null);
});

/** `n` jugadores distintos esperando a la vez: cada uno vence sin jugar (sale de
 *  la fila), así el siguiente no se sienta con él. Después juegan todos. */
async function variosEsperando(n: number) {
  const out: { id: string; a: string }[] = [];
  for (let i = 0; i < n; i++) {
    const a = addr();
    const v = await matchmake("2048", 0, a);
    assert.equal(v.role, "p1");
    nacioAntes(v.matchId, WAIT_TTL + 1);
    await sweepMatches();
    out.push({ id: v.matchId, a });
  }
  for (const { id, a } of out) {
    const run = play2048(matchRecord(id)!.seed);
    await submitScore(id, a, run.score, run.replay);
  }
  await sweepMatches();
  return out.map(({ id, a }) => getMatch(id, a)?.seatUntil !== undefined);
}

test("tope por juego: entran los primeros, el resto se borra", async () => {
  process.env.SEATS_PER_GAME = "2";
  assert.deepEqual(await variosEsperando(3), [true, true, false]);
});

test("tope total: entran los primeros, el resto se borra", async () => {
  process.env.SEATS_TOTAL = "2";
  assert.deepEqual(await variosEsperando(3), [true, true, false]);
});

test("SEATS_TOTAL=0 apaga los asientos", async () => {
  process.env.SEATS_TOTAL = "0";
  assert.deepEqual(await variosEsperando(1), [false]);
});

test("un cambio de reglas descarta los asientos: ya no se pueden jugar", async () => {
  const s = await waitAndPlay();
  await vencer(s.createdAt);
  RULES_V["2048"] = 2;
  try {
    await sweepMatches();
    assert.equal(getMatch(s.id, s.a), null);
  } finally {
    RULES_V["2048"] = 1;
  }
});

test("si el que se sienta no presenta, gana el del asiento", async () => {
  const s = await waitAndPlay();
  await vencer(s.createdAt);
  const b = addr();
  await matchmake("2048", 0, b);
  await sweepMatches(matchRecord(s.id)!.submitDeadline! + GRACE + 1);
  const va = getMatch(s.id, s.a)!;
  assert.equal(va.winner, s.a);
  assert.equal(va.noShow, b);
});

test("la partida de un asiento se guarda 2 días desde que se sentó el rival", async () => {
  const s = await waitAndPlay();
  nacioAntes(s.id, 2.5 * D);
  await sweepMatches();
  const b = addr();
  const vb = await matchmake("2048", 0, b);
  assert.equal(vb.matchId, s.id);
  const run = play2048(vb.seed, 6);
  await submitScore(s.id, b, run.score, run.replay);

  await sweepMatches(Date.now() + D);
  assert.ok(getMatch(s.id, s.a), "el que esperaba todavía ve su resultado");
  await sweepMatches(Date.now() + 2 * D + 60_000);
  assert.equal(getMatch(s.id, s.a), null);
});

test("el runner de la casa ve el asiento como el rival que toca", async () => {
  const s = await waitAndPlay();
  nacioAntes(s.id, 2 * H);
  await sweepMatches();
  assert.equal(peekWaiterAddress("2048", 0), s.a);
});

// ---- En vivo -------------------------------------------------------------------

function flapPolicy(g: FlappyEngine, t: number): boolean {
  if (t === 0) return true;
  if (t % 2 !== 0) return false;
  const next = g.pipes.find((p) => p.x + FLAPPY_CONST.PIPE_W >= FLAPPY_CONST.BIRD_X);
  const target = (next ? next.gapY : FLAPPY_CONST.HEIGHT / 2) + 15;
  return g.birdY > target && g.birdVy > 0;
}

async function playFlappy(id: string, address: string, maxTicks = 3_000) {
  const s = (await liveStart(id, address)) as Extract<LiveStartView, { over: false }>;
  assert.equal(s.over, false);
  return playFlappyLive({
    start: s,
    decide: flapPolicy,
    maxTicks,
    commit: async (c) =>
      (await liveCommit(id, address, { token: s.token, ...c })) as FlappyLiveReply,
  });
}

test("en vivo: el que se sienta juega el mismo secreto, que no se ve hasta decidir", async () => {
  const a = addr();
  const va = await matchmake("flappy", 0, a);
  await playFlappy(va.matchId, a);
  assert.ok((matchRecord(va.matchId)!.scores[a] ?? 0) > 0, "el pájaro pasó algún tubo");
  nacioAntes(va.matchId, 2 * H);
  await sweepMatches();
  assert.equal(getMatch(va.matchId, a)!.seatUntil !== undefined, true);

  const b = addr();
  const vb = await matchmake("flappy", 0, b);
  assert.equal(vb.matchId, va.matchId);
  assert.equal(vb.secretHash, va.secretHash);
  assert.equal(vb.secret, undefined);
  assert.equal(getMatch(va.matchId)!.secret, undefined);

  await playFlappy(va.matchId, b, 300);
  const done = getMatch(va.matchId, a)!;
  assert.ok(done.status === "settled" || done.status === "draw");
  assert.equal(liveSecretHash(done.secret!), va.secretHash);
});
