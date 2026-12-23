// Mesas de plata solo en los juegos en vivo (C13 de docs/MAINNET.md): en 2048,
// Line Stacker y Snake el árbitro entrega la semilla al emparejar y un programa puede
// simular la partida antes de jugarla, así que ahí no hay plata; la ladder
// gratis sigue con los seis. `PAID_SEEDED_GAMES=1` (solo pruebas) las abre.
//
// Correr: node --import tsx --test apps/server/test/mesas-solo-en-vivo.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";

// Escrow "activo" sin cadena de verdad, todo ANTES de importar (onchain.ts y
// sign.ts leen estas variables al cargarse). La clave es la cuenta #1 de anvil,
// pública y sin valor. Sin offline-env.ts a propósito: ese módulo prende
// PAID_SEEDED_GAMES para las demás pruebas, y acá se prueba la regla real.
process.env.ESCROW_ADDRESS = "0x" + "e".repeat(40);
process.env.CHAIN_ID = "31337";
process.env.RPC_URL = "http://127.0.0.1:9";
process.env.ARBITER_PRIVATE_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
delete process.env.PAID_SEEDED_GAMES;
const { matchmake, paidTablesFor } = await import("../src/matchmaking.js");
const { escrowVerified } = await import("./escrow-ok.js");

const A = "0x" + "1".repeat(40);
const B = "0x" + "2".repeat(40);

test("qué juegos tienen mesas de plata: los tres en vivo, no los tres con semilla", () => {
  for (const g of ["flappy", "racing", "invaders"]) assert.equal(paidTablesFor(g), true, g);
  for (const g of ["2048", "tetris", "snake"]) assert.equal(paidTablesFor(g), false, g);
});

test("una mesa de plata en un juego con semilla se rechaza antes de sentar a nadie", async () => {
  await escrowVerified();
  for (const g of ["2048", "tetris", "snake"]) {
    await assert.rejects(
      matchmake(g, 1, A),
      (e: Error) =>
        /paid tables are live games only/.test(e.message) &&
        e.message.includes(g) &&
        e.message.includes("flappy, racing, invaders"),
      g,
    );
  }
});

test("la ladder gratis sigue con los seis, y la plata en vivo empareja con su asiento", async () => {
  await escrowVerified();
  for (const g of ["2048", "tetris", "snake", "flappy", "racing", "invaders"]) {
    const v = await matchmake(g, 0, A);
    assert.equal(v.stake, 0, g);
  }
  const v = await matchmake("racing", 2, B);
  assert.equal(v.stake, 2);
  assert.ok(v.seatSig, "el asiento viene firmado");
});

test("PAID_SEEDED_GAMES=1 (solo pruebas) abre también los juegos con semilla", async () => {
  await escrowVerified();
  process.env.PAID_SEEDED_GAMES = "1";
  try {
    assert.equal(paidTablesFor("2048"), true);
    const v = await matchmake("2048", 5, B);
    assert.equal(v.stake, 5);
  } finally {
    delete process.env.PAID_SEEDED_GAMES;
  }
  assert.equal(paidTablesFor("2048"), false);
});
