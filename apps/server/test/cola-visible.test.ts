// COLA VISIBLE: GET /queue dice, por juego y mesa, cuántos esperan ahora,
// cuántos asientos guardados hay y desde cuándo espera el más viejo. Nunca una
// dirección ni el id de una partida: con el id de una espera con semilla,
// cualquiera leería esa semilla en GET /match/:id.
// Diseño: docs/superpowers/specs/2026-12-02-asiento-guardado-y-cola-design.md
//
// Correr: node --import tsx --test apps/server/test/cola-visible.test.ts

import "../src/offline-env.js";
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { Game2048, type Dir } from "@arcade1v1/game-sdk/g2048";
import { RULES_V } from "@arcade1v1/game-sdk/rules";
import { matchmake, submitScore, matchRecord, sweepMatches, WAIT_TTL } from "../src/matchmaking.js";
import { matchRouter } from "../src/match-routes.js";

RULES_V.flappy = 2;

const pass: express.RequestHandler = (_req, _res, next) => next();
const app = express();
app.use(express.json());
app.use(matchRouter({ score: pass }));
const server = app.listen(0);
const BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

const base = BigInt("0x" + Date.now().toString(16).padStart(12, "0") + "0000");
let ctr = 0;
const addr = () => "0x" + (base + BigInt(++ctr)).toString(16).padStart(40, "0").slice(-40);

async function getQueue() {
  const r = await fetch(`${BASE}/queue`);
  assert.equal(r.status, 200);
  return (await r.json()) as {
    now: number;
    tables: {
      game: string;
      stake: number;
      live: boolean;
      waiting: number;
      seats: number;
      since: number;
    }[];
  };
}

function nacioAntes(id: string, ms: number) {
  const m = matchRecord(id)!;
  m.createdAt -= ms;
  m.submitDeadline = m.submitDeadline! - ms;
}

beforeEach(() => sweepMatches(Date.now() + 30 * 24 * 60 * 60_000));

test("sin nadie esperando: ninguna mesa", async () => {
  const q = await getQueue();
  assert.deepEqual(q.tables, []);
  assert.ok(Math.abs(q.now - Date.now()) < 5_000);
});

test("una espera fresca y un asiento guardado, sin direcciones ni ids", async () => {
  const a = addr();
  const v = await matchmake("2048", 0, a);
  const c0 = matchRecord(v.matchId)!.createdAt;
  assert.deepEqual((await getQueue()).tables, [
    {
      game: "2048",
      stake: 0,
      live: false,
      waiting: 1,
      seats: 0,
      challenges: 0,
      sparring: 0,
      since: c0,
    },
  ]);

  // Juega, nadie viene en dos horas: su intento queda guardado.
  const g = new Game2048(v.seed!);
  const moves: Dir[] = [];
  for (const d of ["left", "up", "right", "down", "left", "up"] as Dir[]) {
    if (g.move(d)) moves.push(d);
  }
  await submitScore(v.matchId, a, g.score, { seed: v.seed, moves });
  nacioAntes(v.matchId, 2 * 60 * 60_000);
  await sweepMatches();
  // Vuelve y queda esperando otra vez (su asiento no le toca a él).
  const v2 = await matchmake("2048", 0, a);
  assert.notEqual(v2.matchId, v.matchId);

  const q = await getQueue();
  assert.deepEqual(q.tables, [
    {
      game: "2048",
      stake: 0,
      live: false,
      waiting: 1,
      seats: 1,
      challenges: 0,
      sparring: 0,
      since: matchRecord(v.matchId)!.createdAt,
    },
  ]);
  const raw = JSON.stringify(q).toLowerCase();
  assert.ok(!raw.includes(a.slice(2)), "sin la dirección");
  assert.ok(!raw.includes(v.matchId.slice(2)) && !raw.includes(v2.matchId.slice(2)), "sin ids");
});

test("en vivo dice live; una espera vencida que todavía no jugó no cuenta", async () => {
  const b = await matchmake("flappy", 0, addr());
  nacioAntes(b.matchId, WAIT_TTL + 1);
  await sweepMatches(); // vencida y sin jugar: sale de la fila
  const c = await matchmake("flappy", 0, addr());
  assert.notEqual(c.matchId, b.matchId);
  assert.deepEqual((await getQueue()).tables, [
    {
      game: "flappy",
      stake: 0,
      live: true,
      waiting: 1,
      seats: 0,
      challenges: 0,
      sparring: 0,
      since: matchRecord(c.matchId)!.createdAt,
    },
  ]);
});
