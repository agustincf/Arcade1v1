// Las piezas compartidas de las partidas en vivo: el interruptor por versión de
// reglas y las dos fuentes de azar, la del jugador y la del árbitro. La del
// árbitro sale de un secreto de 256 bits: con mulberry32 y una semilla de 32
// bits, el primer valor revelado alcanzaba para recuperar la semilla por fuerza
// bruta en unos 3 segundos y simular la partida entera.
//
// Correr: node --import tsx --test packages/game-sdk/test/live.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { RULES_V } from "@arcade1v1/game-sdk/rules";
import {
  BufferedRandom,
  SecretSource,
  liveSecretHash,
  checkLiveReveals,
  NeedsReveal,
  isLiveMatch,
  LIVE_LEAD_TICKS,
  MAX_COMMIT_TICKS,
  LIVE_SINCE_RULES_V,
} from "@arcade1v1/game-sdk/live";

/** Referencia independiente de la librería: el SHA-256 de node:crypto. */
function reference(secret: string, i: number): number {
  const msg = Buffer.alloc(36);
  Buffer.from(secret, "hex").copy(msg, 0);
  msg.writeUInt32BE(i, 32);
  return createHash("sha256").update(msg).digest().readUInt32BE(0) / 2 ** 32;
}

const SECRET = "7f".repeat(32);

test("el interruptor: Pipe Pilot se juega en vivo desde las reglas v2, Carrera desde las v3, Alien Waves desde las v2, y nada más", () => {
  assert.equal(isLiveMatch("flappy", 1), false);
  assert.equal(isLiveMatch("flappy", undefined), false, "sin versión es v1");
  assert.equal(isLiveMatch("flappy", 2), true);
  assert.equal(isLiveMatch("flappy", 3), true);
  assert.equal(isLiveMatch("racing", 2), false, "Carrera v2 sigue con semilla");
  assert.equal(isLiveMatch("racing", 3), true);
  assert.equal(
    isLiveMatch("invaders", undefined),
    false,
    "una partida de Alien Waves de las reglas v1 sigue con semilla",
  );
  assert.equal(isLiveMatch("invaders", 1), false);
  assert.equal(isLiveMatch("invaders", 2), true);
  assert.equal(isLiveMatch("2048", 9), false);
  assert.deepEqual(LIVE_SINCE_RULES_V, { flappy: 2, racing: 3, invaders: 2 });
  // El interruptor está prendido: las reglas vigentes de los tres se juegan en vivo.
  assert.equal(isLiveMatch("flappy", RULES_V.flappy), true);
  assert.equal(isLiveMatch("racing", RULES_V.racing), true);
  assert.equal(isLiveMatch("invaders", RULES_V.invaders), true);
  // Y los otros tres juegos siguen con semilla.
  for (const g of ["2048", "tetris", "snake"]) {
    assert.equal(isLiveMatch(g, RULES_V[g]), false, `${g} todavía se juega con semilla`);
  }
});

test("constantes del protocolo", () => {
  assert.equal(LIVE_LEAD_TICKS, 15);
  assert.equal(MAX_COMMIT_TICKS, 3_600);
});

test("SecretSource: cada valor es SHA-256(secreto ‖ índice) / 2^32, y adelantar valores no los consume", () => {
  const src = new SecretSource(SECRET);
  const expected = Array.from({ length: 300 }, (_, i) => reference(SECRET, i));
  assert.deepEqual(src.slice(0, 300), expected, "adelanta sin consumir");
  assert.equal(src.consumed, 0);
  assert.equal(src.next(), expected[0]);
  assert.equal(src.next(), expected[1]);
  assert.equal(src.consumed, 2);
  assert.deepEqual(src.slice(2, 4), expected.slice(2, 4));
  assert.ok(expected.every((v) => v >= 0 && v < 1));
});

test("SecretSource: otro secreto da otra secuencia, y un secreto mal formado no se acepta", () => {
  assert.notDeepEqual(
    new SecretSource("80".repeat(32)).slice(0, 5),
    new SecretSource(SECRET).slice(0, 5),
  );
  for (const bad of ["", "7f", "zz".repeat(32), "7F".repeat(32), "7f".repeat(33), 42]) {
    assert.throws(() => new SecretSource(bad as string), /invalid live secret/);
  }
});

test("liveSecretHash: el SHA-256 del secreto, que el árbitro publica al emparejar", () => {
  assert.equal(
    liveSecretHash(SECRET),
    createHash("sha256").update(Buffer.from(SECRET, "hex")).digest("hex"),
  );
});

test("checkLiveReveals: el secreto publicado tiene que ser el comprometido y explicar lo revelado", () => {
  const hash = liveSecretHash(SECRET);
  const reveals = new SecretSource(SECRET).slice(0, 7);
  assert.equal(checkLiveReveals(SECRET, hash, reveals), true);
  assert.equal(checkLiveReveals(SECRET, hash, []), true, "sin nada revelado, alcanza con el hash");
  assert.equal(checkLiveReveals("80".repeat(32), hash, reveals), false, "otro secreto");
  assert.equal(checkLiveReveals(SECRET, liveSecretHash("80".repeat(32)), reveals), false);
  const tampered = [...reveals];
  tampered[3] = 0.5;
  assert.equal(
    checkLiveReveals(SECRET, hash, tampered),
    false,
    "un valor que no salió del secreto",
  );
  assert.equal(
    checkLiveReveals("nope", hash, reveals),
    false,
    "un secreto mal formado no tira: no verifica",
  );
});

test("BufferedRandom: entrega en orden y avisa qué valor falta", () => {
  const b = new BufferedRandom();
  assert.throws(
    () => b.next(),
    (e: unknown) => e instanceof NeedsReveal && e.index === 0,
  );
  b.push([0.25, 0.5]);
  assert.equal(b.received, 2);
  assert.equal(b.available, 2);
  assert.equal(b.next(), 0.25);
  assert.equal(b.available, 1);
  b.push([0.75]);
  assert.equal(b.next(), 0.5);
  assert.equal(b.next(), 0.75);
  assert.equal(b.received, 3);
  assert.equal(b.available, 0);
  assert.throws(
    () => b.next(),
    (e: unknown) => e instanceof NeedsReveal && e.index === 3,
  );
});
