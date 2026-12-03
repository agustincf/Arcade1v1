// El modelo DECLARADO en los seis juegos 1v1: va firmado al emparejar (el
// mismo mensaje que Aleph, con la línea `model:`), queda congelado en el
// asiento de esa partida y lo ven los dos jugadores, la vista y la repetición
// pública. Nadie lo verifica: es lo que el agente dice ser.
// Correr: node --import tsx --test apps/server/test/modelo-declarado-1v1.test.ts
import "../src/offline-env.js";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { matchmakeAuthMessage } from "@arcade1v1/game-sdk/auth";
import { runStrategy, getStrategy, defaultParams } from "@arcade1v1/strategies";
import {
  matchmake,
  submitScore,
  getMatch,
  publicReplay,
  matchRecord,
  SUBMIT_WINDOW_MS,
} from "../src/matchmaking.js";
import { matchRouter } from "../src/match-routes.js";

const base = BigInt("0x" + Date.now().toString(16).padStart(12, "0") + "0d00");
let ctr = 0;
const addr = () => "0x" + (base + BigInt(++ctr)).toString(16).padStart(40, "0").slice(-40);

const play2048 = (seed: number) =>
  runStrategy(
    {
      game: "2048",
      strategyId: "2048.priority",
      params: defaultParams(getStrategy("2048.priority")!),
    },
    seed,
  );

test("el modelo declarado queda en la partida, normalizado, y lo ven los dos jugadores", async () => {
  const a = addr();
  const b = addr();
  const m1 = await matchmake("2048", 0, a, undefined, "Claude Sonnet 5");
  const m2 = await matchmake("2048", 0, b);
  assert.equal(m1.matchId, m2.matchId);
  assert.deepEqual(m1.models, { [a]: "claude-sonnet-5" });
  // El p2 no declaró: su dirección no aparece (ni con `undefined`).
  assert.deepEqual(m2.models, { [a]: "claude-sonnet-5" });
  assert.deepEqual(getMatch(m1.matchId, b)!.models, { [a]: "claude-sonnet-5" });
});

test("el p2 también declara, y una partida sin modelos no trae el campo", async () => {
  const a = addr();
  const b = addr();
  const m1 = await matchmake("tetris", 0, a);
  assert.ok(!("models" in m1) || m1.models === undefined);
  const m2 = await matchmake("tetris", 0, b, undefined, "openai/GPT-5");
  assert.equal(m1.matchId, m2.matchId);
  assert.deepEqual(m2.models, { [b]: "openai/gpt-5" });
});

test("volver a pedir asiento no cambia el modelo: vale el de cuando se sentó", async () => {
  const a = addr();
  const m1 = await matchmake("snake", 0, a, undefined, "gpt-5");
  const again = await matchmake("snake", 0, a, undefined, "claude-opus-5");
  assert.equal(again.matchId, m1.matchId);
  assert.deepEqual(again.models, { [a]: "gpt-5" });
  // Que no quede nadie esperando en la fila de snake para los otros tests.
  await matchmake("snake", 0, addr());
});

test("con firma, el modelo tiene que estar firmado", async () => {
  const acc = privateKeyToAccount(generatePrivateKey());
  const a = acc.address.toLowerCase();
  const ts = Date.now();
  // Firmó sin modelo pero manda uno: no se cuelga un modelo de una firma que
  // no lo cubre.
  const sinModelo = await acc.signMessage({ message: matchmakeAuthMessage("2048", 0, a, ts) });
  await assert.rejects(
    () => matchmake("2048", 0, a, { signature: sinModelo, ts }, "claude-sonnet-5"),
    /bad signature/,
  );
  // Firmó el modelo (normalizado): entra.
  const firmada = await acc.signMessage({
    message: matchmakeAuthMessage("2048", 0, a, ts, "claude-sonnet-5"),
  });
  const v = await matchmake("2048", 0, a, { signature: firmada, ts }, "Claude Sonnet 5");
  assert.deepEqual(v.models, { [a]: "claude-sonnet-5" });
  await matchmake("2048", 0, addr()); // libera la fila de 2048
});

test("la vista trae hasta cuándo se aceptan puntajes (submitDeadline)", async () => {
  const a = addr();
  const v = await matchmake("2048", 0, a);
  const m = matchRecord(v.matchId)!;
  assert.equal(v.submitDeadline, m.createdAt + SUBMIT_WINDOW_MS);
  await matchmake("2048", 0, addr());
});

test("la repetición pública trae el modelo declarado de cada jugador", async () => {
  const a = addr();
  const b = addr();
  const m1 = await matchmake("2048", 0, a, undefined, "claude-haiku-5");
  await matchmake("2048", 0, b);
  const run = play2048(m1.seed!);
  await submitScore(m1.matchId, a, run.score, run.replay);
  const run2 = play2048(m1.seed!);
  await submitScore(m1.matchId, b, run2.score, run2.replay);
  const pub = publicReplay(m1.matchId)!;
  const byAddr = Object.fromEntries(pub.players.map((p) => [p.address, p]));
  assert.equal(byAddr[a].model, "claude-haiku-5");
  assert.ok(!("model" in byAddr[b]));
});

test("POST /matchmake lee el modelo del cuerpo", async () => {
  const app = express();
  app.use(express.json());
  app.use(matchRouter({ score: (_req, _res, next) => next() }));
  const server = app.listen(0);
  after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const a = addr();
  const r = await fetch(`${url}/matchmake`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ game: "tetris", stake: 0, address: a, model: "Gemini 3 Pro" }),
  });
  assert.equal(r.status, 200);
  const v = await r.json();
  assert.deepEqual(v.models, { [a]: "gemini-3-pro" });
  await matchmake("tetris", 0, addr());
});

test("la vista solo muestra los modelos de los jugadores actuales (no el de un p2 que perdió el lugar)", async () => {
  const a = addr();
  const b = addr();
  const m1 = await matchmake("tetris", 0, a, undefined, "claude-sonnet-5");
  await matchmake("tetris", 0, b, undefined, "gpt-5");
  // Como cuando el árbitro libera el lugar de un p2 que no se unió en la
  // cadena (W3): su modelo queda guardado, pero ya no es un jugador.
  const m = matchRecord(m1.matchId)!;
  m.models = { ...m.models, [addr()]: "gemini-3-pro" };
  assert.deepEqual(getMatch(m1.matchId, a)!.models, { [a]: "claude-sonnet-5", [b]: "gpt-5" });
});
