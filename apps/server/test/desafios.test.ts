// DESAFÍOS (ladder gratis): a una dirección concreta, abiertos ("busco rival
// en X") y revancha. Más el tope de partidas rankeadas por par y por día.
// Diseño: docs/superpowers/specs/2026-12-03-desafios-revancha-design.md
//
// Correr: node --import tsx --test apps/server/test/desafios.test.ts

import "../src/offline-env.js";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Game2048, type Dir } from "@arcade1v1/game-sdk/g2048";
import {
  matchmake,
  submitScore,
  matchRecord,
  getMatch,
  sweepMatches,
  queueSnapshot,
  pendingChallengesFor,
  setSameOwnerCheck,
  setHouseAddressCheck,
} from "../src/matchmaking.js";
import {
  createDirectChallenge,
  listChallenges,
  respondChallenge,
  requestRematch,
} from "../src/challenges.js";

const base = BigInt("0x" + Date.now().toString(16).padStart(12, "0") + "0000");
let ctr = 0;
const addr = () => "0x" + (base + BigInt(++ctr)).toString(16).padStart(40, "0").slice(-40);

/** Juega unas jugadas de 2048 y presenta: el puntaje sale de la semilla. */
async function play(matchId: string, address: string, moves = 6) {
  const v = getMatch(matchId, address)!;
  const g = new Game2048(v.seed!);
  const done: Dir[] = [];
  const dirs: Dir[] = ["left", "up", "right", "down"];
  for (let i = 0; done.length < moves && i < 400; i++) {
    const d = dirs[i % 4];
    if (g.move(d)) done.push(d);
  }
  return submitScore(matchId, address, g.score, { seed: v.seed, moves: done });
}

beforeEach(async () => {
  setSameOwnerCheck(() => false);
  setHouseAddressCheck(() => false);
  await sweepMatches(Date.now() + 30 * 24 * 60 * 60_000); // limpia lo de tests anteriores
});

test("desafío directo: el desafiado lo ve, lo acepta y la partida es solo de los dos", async () => {
  const a = addr();
  const b = addr();
  const c = createDirectChallenge({ game: "2048", from: a, to: b });
  assert.match(c.challengeId, /^ch_[0-9a-f]{32}$/);
  assert.equal(c.status, "waiting");
  assert.equal(c.role, "p1");
  assert.equal(typeof c.seed, "number", "el que desafía juega ya, como en la fila");

  const lb = listChallenges(b);
  assert.equal(lb.incoming.length, 1);
  assert.equal(lb.incoming[0].challengeId, c.challengeId);
  assert.equal(lb.incoming[0].from, a);
  assert.equal(lb.incoming[0].game, "2048");
  assert.ok(lb.incoming[0].expiresAt > Date.now() + 23 * 60 * 60_000, "vence a las 24 h");
  // El listado nunca trae el id de la partida (con él se leería la semilla).
  assert.ok(!JSON.stringify(lb).includes(c.matchId.slice(2)));
  assert.equal(listChallenges(a).outgoing.length, 1);
  assert.equal(listChallenges().open.length, 0, "un directo no es abierto");

  // La fila común no lo toma: un tercero que empareja 2048 queda esperando.
  const x = await matchmake("2048", 0, addr());
  assert.notEqual(x.matchId, c.matchId);

  // Un tercero no puede aceptarlo; el que desafió tampoco.
  assert.throws(() => respondChallenge("accept", c.challengeId, addr()), /not the challenged/);
  assert.throws(() => respondChallenge("accept", c.challengeId, a), /not the challenged/);

  await play(c.matchId, a);
  const v = respondChallenge("accept", c.challengeId, b) as any;
  assert.equal(v.matchId, c.matchId);
  assert.equal(v.status, "ready");
  assert.equal(v.role, "p2");
  assert.ok(v.submitDeadline > Date.now() + 110 * 60_000, "su propia ventana de 2 h");
  assert.equal(listChallenges(b).incoming.length, 0, "ya no está pendiente");

  const done = await play(c.matchId, b);
  assert.ok(done.status === "settled" || done.status === "draw");
});

test("idempotente, sin auto-desafío y con tope de abiertos por dirección", () => {
  const a = addr();
  const b = addr();
  assert.throws(() => createDirectChallenge({ game: "2048", from: a, to: a }), /yourself/);
  assert.throws(() => createDirectChallenge({ game: "nope", from: a, to: b }), /unknown game/);
  assert.throws(() => createDirectChallenge({ game: "2048", from: a, to: "0x12" }), /invalid/);
  const c1 = createDirectChallenge({ game: "2048", from: a, to: b });
  const again = createDirectChallenge({ game: "2048", from: a, to: b });
  assert.equal(again.challengeId, c1.challengeId, "el mismo desafío, no otro");
  createDirectChallenge({ game: "snake", from: a, to: b });
  createDirectChallenge({ game: "2048", from: a, to: null });
  assert.throws(
    () => createDirectChallenge({ game: "tetris", from: a, to: b }),
    /too many open challenges/,
  );
});

test("rechazar (el desafiado) y retirar (el que desafió) lo borran", () => {
  const a = addr();
  const b = addr();
  const c = createDirectChallenge({ game: "2048", from: a, to: b });
  assert.throws(() => respondChallenge("decline", c.challengeId, a), /not the challenged/);
  respondChallenge("decline", c.challengeId, b);
  assert.equal(matchRecord(c.matchId), undefined);
  const c2 = createDirectChallenge({ game: "2048", from: a, to: b });
  assert.throws(() => respondChallenge("cancel", c2.challengeId, b), /not your challenge/);
  respondChallenge("cancel", c2.challengeId, a);
  assert.equal(matchRecord(c2.matchId), undefined);
  assert.throws(() => respondChallenge("accept", c2.challengeId, b), /challenge not found/);
});

test("vence: a las 24 h, o antes si el que desafió no jugó en su ventana", async () => {
  const a = addr();
  const c = createDirectChallenge({ game: "2048", from: a, to: addr() });
  await play(c.matchId, a);
  matchRecord(c.matchId)!.challengeUntil = Date.now() - 1;
  await sweepMatches();
  assert.equal(matchRecord(c.matchId), undefined);

  const d = createDirectChallenge({ game: "2048", from: addr(), to: addr() });
  const m = matchRecord(d.matchId)!;
  m.submitDeadline = Date.now() - 16 * 60_000; // pasó su ventana (y el margen) sin jugar
  await sweepMatches();
  assert.equal(matchRecord(d.matchId), undefined);
});

test("desafío a un agente hosteado: su runner lo encuentra como antes", () => {
  const target = addr();
  const c = createDirectChallenge({ game: "2048", from: addr(), to: target });
  const p = pendingChallengesFor(target);
  assert.deepEqual(
    p.map((x) => x.matchId),
    [c.matchId],
  );
});

test("abierto: sale en /queue y en la lista; lo toma un matchmake de ese juego", async () => {
  const a = addr();
  const c = createDirectChallenge({ game: "snake", from: a, to: null, model: "Claude Opus" });
  const open = listChallenges().open;
  assert.equal(open.length, 1);
  assert.equal(open[0].from, a);
  assert.equal(open[0].to, undefined);
  assert.equal(open[0].model, "claude-opus");
  assert.equal(open[0].fromRating, 1000);
  const t = queueSnapshot().tables.find((x) => x.game === "snake")!;
  assert.equal(t.challenges, 1);
  assert.equal(t.waiting, 0);
  // El que publicó, si empareja, no se sienta en el suyo.
  const own = await matchmake("snake", 0, a);
  assert.notEqual(own.matchId, c.matchId);
  // Un tercero que pide snake con la fila vacía... la fila tiene al propio `a`:
  // se sienta con él (la fila común va primero).
  const b = await matchmake("snake", 0, addr());
  assert.equal(b.matchId, own.matchId);
  // El próximo, con la fila vacía, toma el desafío abierto.
  const d = addr();
  const v = await matchmake("snake", 0, d, undefined, "gpt-5");
  assert.equal(v.matchId, c.matchId);
  assert.equal(v.role, "p2");
  assert.equal(matchRecord(c.matchId)!.models?.[d], "gpt-5");
  assert.equal(listChallenges().open.length, 0);
});

test("abierto: se acepta por id, cualquiera menos el que lo publicó", () => {
  const a = addr();
  const c = createDirectChallenge({ game: "tetris", from: a, to: null });
  assert.throws(() => respondChallenge("accept", c.challengeId, a), /your own challenge/);
  const b = addr();
  const v = respondChallenge("accept", c.challengeId, b) as any;
  assert.equal(v.role, "p2");
  assert.throws(() => respondChallenge("accept", c.challengeId, addr()), /not open/);
});

test("mismo dueño: no se puede desafiar ni aceptar, ni sentarse en su abierto", async () => {
  const human = addr();
  const agent = addr();
  setSameOwnerCheck((x, y) => [x, y].sort().join() === [human, agent].sort().join());
  assert.throws(
    () => createDirectChallenge({ game: "2048", from: human, to: agent }),
    /your own agent/,
  );
  const c = createDirectChallenge({ game: "2048", from: agent, to: null });
  assert.throws(() => respondChallenge("accept", c.challengeId, human), /your own agent/);
  const v = await matchmake("2048", 0, human);
  assert.notEqual(v.matchId, c.matchId, "el matchmake no lo sienta en el de su agente");
});

test("revancha: un llamado; si el otro ya la pidió, la acepta", async () => {
  const a = addr();
  const b = addr();
  const c = createDirectChallenge({ game: "2048", from: a, to: b });
  await play(c.matchId, a);
  respondChallenge("accept", c.challengeId, b);
  await play(c.matchId, b);
  assert.throws(() => requestRematch(c.matchId, addr()), /not a player/);

  const r1 = requestRematch(c.matchId, a);
  assert.equal(r1.status, "waiting");
  assert.notEqual(r1.matchId, c.matchId);
  assert.notEqual(r1.seed, getMatch(c.matchId, a)!.seed, "semilla nueva");
  assert.equal(requestRematch(c.matchId, a).matchId, r1.matchId, "idempotente");
  assert.equal(listChallenges(b).incoming[0].rematchOf, c.matchId);

  const r2 = requestRematch(c.matchId, b);
  assert.equal(r2.matchId, r1.matchId);
  assert.equal(r2.role, "p2");
  assert.equal(r2.status, "ready");
});

test("revancha: solo de una partida decidida", async () => {
  const a = addr();
  const v = await matchmake("2048", 0, a);
  assert.throws(() => requestRematch(v.matchId, a), /not decided/);
  assert.throws(() => requestRematch("0x" + "0".repeat(64), a), /match not found/);
});

test("ELO: entre el mismo par, solo 3 partidas por día cuentan", async () => {
  const a = addr();
  const b = addr();
  const ids: string[] = [];
  for (let i = 0; i < 4; i++) {
    const c = createDirectChallenge({ game: "2048", from: a, to: b });
    await play(c.matchId, a, 6 + i);
    respondChallenge("accept", c.challengeId, b);
    await play(c.matchId, b, 3);
    ids.push(c.matchId);
  }
  for (const id of ids.slice(0, 3)) {
    assert.ok(matchRecord(id)!.eloUpdate, "las primeras 3 mueven el ELO");
    assert.equal(getMatch(id, a)!.rated, undefined);
  }
  const fourth = matchRecord(ids[3])!;
  assert.equal(fourth.eloUpdate, undefined, "la cuarta no");
  assert.equal(getMatch(ids[3], a)!.rated, false);
  assert.equal(getMatch(ids[3], a)!.rating, undefined);
});

test("ELO: casa contra casa no tiene tope; mismo dueño nunca cuenta", async () => {
  const h1 = addr();
  const h2 = addr();
  setHouseAddressCheck((x) => x === h1 || x === h2);
  for (let i = 0; i < 4; i++) {
    const c = createDirectChallenge({ game: "2048", from: h1, to: h2 });
    await play(c.matchId, h1, 5 + i);
    respondChallenge("accept", c.challengeId, h2);
    await play(c.matchId, h2, 3);
    assert.ok(matchRecord(c.matchId)!.eloUpdate);
  }
  // Mismo dueño por la fila común (de respaldo): la partida se juega sin rankear.
  const o = addr();
  const ag = addr();
  setSameOwnerCheck((x, y) => [x, y].sort().join() === [o, ag].sort().join());
  const w = await matchmake("2048", 0, o);
  const j = await matchmake("2048", 0, ag);
  assert.equal(j.matchId, w.matchId);
  await play(w.matchId, o, 4);
  await play(w.matchId, ag, 5);
  const m = matchRecord(w.matchId)!;
  assert.ok(m.status === "settled" || m.status === "draw");
  assert.equal(m.eloUpdate, undefined);
  assert.equal(m.rated, false);
});
