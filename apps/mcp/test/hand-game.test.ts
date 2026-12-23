// Una partida jugada A MANO por el modelo (2048 y Line Stacker): el registro guarda
// la semilla y las jugadas, el motor se reconstruye desde ahí, una jugada
// imposible se rechaza sin tocar nada, y el replay que sale verifica en el
// árbitro igual que el de cualquier estrategia.
// Correr: node --import tsx --test apps/mcp/test/hand-game.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { verify2048, type Replay2048 } from "@arcade1v1/game-sdk/g2048";
import { verifyTetris, type ReplayTetris } from "@arcade1v1/game-sdk/tetris";
import {
  newRecord,
  applyMove,
  stateOf,
  replayOf,
  placementsOf,
  MAX_DIRECTIONS,
  type HandRecord,
} from "../src/hand-game";
import { describeState } from "@arcade1v1/game-sdk/describe";
import { Game2048 } from "@arcade1v1/game-sdk/g2048";

const SEED = 4242;

/** Una dirección que mueve el tablero ahora (la primera legal). */
const firstLegal = (rec: HandRecord) => stateOf(rec).legal[0];

test("2048: una dirección se aplica y el replay verifica con el mismo puntaje", () => {
  let rec = newRecord("2048", SEED);
  for (let i = 0; i < 30 && !stateOf(rec).over; i++) {
    rec = applyMove(rec, { directions: [firstLegal(rec) as never] }).rec;
  }
  const s = stateOf(rec);
  assert.ok(s.score > 0);
  assert.equal(verify2048(replayOf(rec) as Replay2048), s.score);
  assert.equal((replayOf(rec) as Replay2048).seed, SEED);
});

test("2048: una dirección que no mueve el tablero se rechaza y el registro no cambia", () => {
  const rec = newRecord("2048", SEED);
  const all = ["left", "right", "up", "down"];
  const dead = all.find((d) => !stateOf(rec).legal.includes(d));
  // Con dos fichas al empezar, siempre hay al menos una que no mueve... salvo
  // casos raros: buscamos una semilla que la tenga.
  let r = rec;
  let seed = SEED;
  let blocked = dead;
  while (!blocked) {
    r = newRecord("2048", ++seed);
    blocked = all.find((d) => !stateOf(r).legal.includes(d));
  }
  const before = JSON.stringify(r);
  assert.throws(() => applyMove(r, { directions: [blocked as never] }), /does not move/);
  assert.equal(JSON.stringify(r), before);
});

test("2048: hasta 10 direcciones en una llamada, en orden; 11 se rechazan", () => {
  assert.equal(MAX_DIRECTIONS, 10);
  const rec = newRecord("2048", SEED);
  assert.throws(() => applyMove(rec, { directions: Array(11).fill("left") }), /at most 10/);
  // Se aplican en orden hasta la primera que no mueve (que corta, sin error).
  const out = applyMove(rec, { directions: ["left", "left", "right"] as never });
  assert.ok(out.applied >= 1 && out.applied <= 3);
  assert.equal(out.rec.moves!.length, out.applied);
});

test("2048: el texto muestra el tablero y las jugadas legales", () => {
  const s = stateOf(newRecord("2048", SEED));
  assert.match(s.text, /score 0/);
  // El texto oficial del SDK (describeState), con sus jugadas legales.
  assert.match(s.text, /Legal actions: /);
  assert.match(s.text, /Moves so far: 0/);
  assert.ok(s.legal.length >= 1);
  // describeState del game-sdk da lo mismo que el motor.
  const d = describeState("2048", new Game2048(SEED));
  assert.equal(d.score, 0);
  assert.equal(d.over, false);
});

test("Line Stacker: una pieza cae con su celda más a la izquierda en la columna pedida", () => {
  let rec = newRecord("tetris", SEED);
  const [p0] = placementsOf(rec);
  const col = p0.columns[0];
  rec = applyMove(rec, { rotation: p0.rotation, column: col }).rec;
  assert.equal(rec.ticks, 1);
  // La pieza quedó fija abajo, con su celda más a la izquierda en `col`.
  const s = stateOf(rec);
  const rows = s.text
    .split("\n")
    .map((l) => /^\s*\d+ \|([.#@+]{10})\|$/.exec(l)?.[1])
    .filter((r): r is string => r !== undefined);
  const fixed = rows.map((r) => r.indexOf("#")).filter((i) => i >= 0);
  assert.equal(Math.min(...fixed), col);
  assert.equal(verifyTetris(replayOf(rec) as ReplayTetris), s.score);
});

test("Line Stacker: rotación o columna imposibles se rechazan sin tocar nada", () => {
  const rec = newRecord("tetris", SEED);
  const before = JSON.stringify(rec);
  for (const bad of [
    { rotation: 4, column: 0 },
    { rotation: -1, column: 0 },
    { rotation: 0, column: -1 },
    { rotation: 0, column: 10 },
    { rotation: 0.5, column: 2 },
    { rotation: 0, column: 9 }, // ninguna pieza de 1 de ancho en rotación 0
  ]) {
    assert.throws(() => applyMove(rec, bad), /rotation|column/, JSON.stringify(bad));
  }
  assert.equal(JSON.stringify(rec), before);
});

test("Line Stacker: el texto nombra la pieza actual y la siguiente y lista las columnas por rotación", () => {
  const s = stateOf(newRecord("tetris", SEED));
  assert.match(s.text, /Falling piece: [IOTSZJL]/);
  assert.match(s.text, /Next piece: [IOTSZJL]/);
  // Se juega por pieza, no tecla por tecla: no quedan las teclas del motor.
  assert.doesNotMatch(s.text, /Legal actions:|^Actions: l \/ r/m);
  assert.match(s.text, /rotation 0 .*columns \d+[-–]\d+/);
  assert.ok(s.legal.length > 0);
});

test("Line Stacker: jugar hasta el final termina con over y un replay verificable", () => {
  let rec = newRecord("tetris", SEED);
  // Política tonta: siempre la primera colocación legal (apila a la izquierda).
  for (let i = 0; i < 500 && !stateOf(rec).over; i++) {
    const [p] = placementsOf(rec);
    rec = applyMove(rec, { rotation: p.rotation, column: p.columns[0] }).rec;
  }
  const s = stateOf(rec);
  assert.equal(s.over, true);
  assert.equal(verifyTetris(replayOf(rec) as ReplayTetris), s.score);
  assert.throws(() => applyMove(rec, { rotation: 0, column: 0 }), /over/);
});
