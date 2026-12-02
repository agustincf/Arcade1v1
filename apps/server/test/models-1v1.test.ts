// LA TABLA POR MODELO del 1v1: por juego, cómo le va a cada modelo DECLARADO
// (partidas, ganadas, empatadas, perdidas, puntaje promedio y mejor). Se suma
// al decidirse cada partida, con el mismo criterio que el ELO, y una partida
// que se decide dos veces (tras una caída) no suma dos veces.
// Correr: node --import tsx --test apps/server/test/models-1v1.test.ts
import "../src/offline-env.js";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { runStrategy, getStrategy, defaultParams } from "@arcade1v1/strategies";
import * as T from "../src/models-1v1.js";
import { matchmake, submitScore } from "../src/matchmaking.js";
import { matchRouter } from "../src/match-routes.js";

const base = BigInt("0x" + Date.now().toString(16).padStart(12, "0") + "0e00");
let ctr = 0;
const addr = () => "0x" + (base + BigInt(++ctr)).toString(16).padStart(40, "0").slice(-40);
let ids = 0;
const id = () => `0x${(++ids).toString(16).padStart(64, "0")}`;

function partida(over: Partial<Parameters<typeof T.recordMatchModels>[0]> = {}) {
  const p1 = addr();
  const p2 = addr();
  return {
    id: id(),
    game: "2048",
    p1,
    p2,
    models: { [p1]: "claude-sonnet-5", [p2]: "gpt-5" },
    scores: { [p1]: 3000, [p2]: 1000 },
    outcome: "p1" as const,
    winner: p1,
    ...over,
  };
}

const row = (game: string, model: string) => T.modelStats1v1(game).find((r) => r.model === model);

test("una partida decidida suma a cada modelo: ganó, perdió, puntaje", () => {
  T.__resetModels1v1ForTest();
  T.recordMatchModels(partida(), 1000);
  assert.deepEqual(row("2048", "claude-sonnet-5"), {
    model: "claude-sonnet-5",
    games: 1,
    wins: 1,
    draws: 0,
    losses: 0,
    scored: 1,
    avgScore: 3000,
    bestScore: 3000,
    firstAt: 1000,
    lastAt: 1000,
  });
  const gpt = row("2048", "gpt-5")!;
  assert.equal(gpt.losses, 1);
  assert.equal(gpt.avgScore, 1000);
  // Cada juego tiene su tabla.
  assert.deepEqual(T.modelStats1v1("tetris"), []);
});

test("empate, promedio y mejor puntaje a lo largo de varias partidas", () => {
  T.__resetModels1v1ForTest();
  const a = partida();
  T.recordMatchModels(a, 1);
  const b = partida({ scores: {}, outcome: "draw", winner: undefined });
  b.scores = { [b.p1]: 2000, [b.p2]: 2000 };
  T.recordMatchModels(b, 2);
  const c = row("2048", "claude-sonnet-5")!;
  assert.equal(c.games, 2);
  assert.equal(c.wins, 1);
  assert.equal(c.draws, 1);
  assert.equal(c.avgScore, 2500);
  assert.equal(c.bestScore, 3000);
  assert.equal(c.firstAt, 1);
  assert.equal(c.lastAt, 2);
});

test("el que no declaró no suma, y la misma partida no cuenta dos veces", () => {
  T.__resetModels1v1ForTest();
  const m = partida();
  m.models = { [m.p1]: "claude-sonnet-5" };
  T.recordMatchModels(m);
  T.recordMatchModels(m);
  assert.equal(row("2048", "claude-sonnet-5")!.games, 1);
  assert.equal(T.modelStats1v1("2048").length, 1);
});

test("el que no presentó a tiempo suma la partida perdida, sin puntaje", () => {
  T.__resetModels1v1ForTest();
  const m = partida();
  m.scores = { [m.p1]: 500 };
  T.recordMatchModels(m);
  const gpt = row("2048", "gpt-5")!;
  assert.equal(gpt.games, 1);
  assert.equal(gpt.losses, 1);
  assert.equal(gpt.scored, 0);
  assert.equal(gpt.avgScore, null);
  assert.equal(gpt.bestScore, null);
});

test("las filas van con más partidas primero y, a igual cantidad, por nombre", () => {
  T.__resetModels1v1ForTest();
  T.recordMatchModels(partida({ models: undefined }));
  for (const models of [
    ["b-model", "a-model"],
    ["c-model", "c-model"],
  ]) {
    const m = partida();
    m.models = { [m.p1]: models[0], [m.p2]: models[1] };
    T.recordMatchModels(m);
  }
  assert.deepEqual(
    T.modelStats1v1("2048").map((r) => [r.model, r.games]),
    [
      ["c-model", 2],
      ["a-model", 1],
      ["b-model", 1],
    ],
  );
});

test("se guarda y se restaura; algo ilegible arranca vacío", () => {
  T.__resetModels1v1ForTest();
  const m = partida();
  T.recordMatchModels(m);
  const json = T.serializeModels1v1();
  T.__resetModels1v1ForTest();
  T.restoreModels1v1From(json);
  assert.equal(row("2048", "claude-sonnet-5")!.games, 1);
  // Restaurada, sigue sabiendo qué partidas ya contó.
  T.recordMatchModels(m);
  assert.equal(row("2048", "claude-sonnet-5")!.games, 1);
  T.restoreModels1v1From("{esto no es json");
  assert.deepEqual(T.modelStats1v1("2048"), []);
});

test("decidir una partida real suma a la tabla de su juego", async () => {
  T.__resetModels1v1ForTest();
  const a = addr();
  const b = addr();
  const m1 = await matchmake("2048", 0, a, undefined, "claude-opus-5");
  await matchmake("2048", 0, b, undefined, "gemini-3-pro");
  const play = () =>
    runStrategy(
      {
        game: "2048",
        strategyId: "2048.priority",
        params: defaultParams(getStrategy("2048.priority")!),
      },
      m1.seed!,
    );
  const r = play();
  await submitScore(m1.matchId, a, r.score, r.replay);
  await submitScore(m1.matchId, b, r.score, r.replay);
  assert.equal(row("2048", "claude-opus-5")!.draws, 1);
  assert.equal(row("2048", "gemini-3-pro")!.draws, 1);
});

test("GET /models/:game devuelve la tabla del juego; un juego desconocido es 404", async () => {
  T.__resetModels1v1ForTest();
  T.recordMatchModels(partida());
  const app = express();
  app.use(express.json());
  app.use(matchRouter({ score: (_req, _res, next) => next() }));
  const server = app.listen(0);
  after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const ok = await fetch(`${url}/models/2048`);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.game, "2048");
  assert.deepEqual(
    body.models.map((r: { model: string }) => r.model),
    ["claude-sonnet-5", "gpt-5"],
  );
  const no = await fetch(`${url}/models/ajedrez`);
  assert.equal(no.status, 404);
});
