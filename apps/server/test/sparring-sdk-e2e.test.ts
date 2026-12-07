// SPARRING con el SDK REAL contra las rutas REALES y firma obligatoria: una
// vuelta de `sparOnce` deja una presencia por juego, la segunda no hace nada,
// juega contra un real que espera, acepta un desafío recibido, `dryRun` no
// toca nada y un paso que falla no corta la vuelta.
//
// Correr: node --import tsx --test apps/server/test/sparring-sdk-e2e.test.ts

import "../src/offline-env.js";
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { RULES_V } from "@arcade1v1/game-sdk/rules";
import { createAgent } from "@arcade1v1/agent-sdk";

process.env.REQUIRE_AUTH = "true"; // como en producción
RULES_V.flappy = 2;
const { matchRouter } = await import("../src/match-routes.js");
const { liveRouter } = await import("../src/live-routes.js");
const { challengeRouter } = await import("../src/challenge-routes.js");
const { errorCodes } = await import("../src/error-codes.js");
const { sweepMatches, allMatches, matchRecord } = await import("../src/matchmaking.js");

const pass: express.RequestHandler = (_req, _res, next) => next();
const app = express();
app.use(errorCodes());
app.use(express.json());
app.use(matchRouter({ score: pass }));
app.use(liveRouter({ start: pass, commit: pass }));
app.use(challengeRouter);
const server = app.listen(0);
const arbiterUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

// Dos barridas: la primera convierte las presencias jugadas en asientos
// guardados y la segunda los vence (si no, el real del test siguiente se
// sentaría con el sparring del anterior).
beforeEach(async () => {
  const lejos = Date.now() + 30 * 24 * 60 * 60_000;
  await sweepMatches(lejos);
  await sweepMatches(lejos);
});

const outcomes = (r: { results: { outcome: string }[] }) => r.results.map((x) => x.outcome);

test("una vuelta deja una presencia por juego y la segunda no hace nada", async () => {
  const s = createAgent({ arbiterUrl });
  const r1 = await s.sparOnce({ games: ["2048", "snake"] });
  assert.equal(r1.address, s.address);
  assert.deepEqual(
    r1.results.map((x) => x.action),
    [
      { kind: "seat", game: "2048" },
      { kind: "seat", game: "snake" },
    ],
  );
  assert.deepEqual(outcomes(r1), ["played", "played"]);
  for (const x of r1.results) {
    assert.deepEqual(matchRecord(x.matchId!)!.sparring, [s.address.toLowerCase()]);
    assert.equal(typeof x.score, "number");
  }
  const r2 = await s.sparOnce({ games: ["2048", "snake"] });
  assert.deepEqual(outcomes(r2), ["not-needed", "not-needed"]);
});

test("juega contra un real que espera y acepta un desafío recibido", async () => {
  const s = createAgent({ arbiterUrl });
  const real = createAgent({ arbiterUrl });
  const wait = await real.matchmake("2048", 0); // espera fresca, sin jugar
  const c = createAgent({ arbiterUrl });
  const ch = await c.challenge({ game: "snake", to: s.address });

  const r = await s.sparOnce({ games: ["2048", "snake"] });
  assert.deepEqual(
    r.results.map((x) => x.action),
    [
      { kind: "challenge", game: "snake", challengeId: ch.challengeId },
      { kind: "rival", game: "2048" },
      { kind: "seat", game: "snake" },
    ],
  );
  assert.deepEqual(outcomes(r), ["played", "played", "played"]);
  assert.equal(r.results[0].matchId, ch.matchId);
  assert.ok(r.results[0].status === "settled" || r.results[0].status === "draw");
  assert.equal(r.results[1].matchId, wait.matchId, "se sentó con el real");
  assert.deepEqual(matchRecord(wait.matchId)!.sparring, [s.address.toLowerCase()]);
  assert.deepEqual(matchRecord(ch.matchId)!.sparring, [s.address.toLowerCase()]);
});

test("dryRun no hace ningún POST", async () => {
  const real = createAgent({ arbiterUrl });
  await real.matchmake("2048", 0);
  const antes = [...allMatches()].length;
  const s = createAgent({ arbiterUrl });
  const r = await s.sparOnce({ games: ["2048", "snake"], dryRun: true });
  assert.deepEqual(
    r.results.map((x) => x.action),
    [
      { kind: "rival", game: "2048" },
      { kind: "seat", game: "snake" },
    ],
  );
  assert.deepEqual(outcomes(r), ["planned", "planned"]);
  assert.equal([...allMatches()].length, antes);
});

test("un paso que falla no corta la vuelta", async () => {
  const s = createAgent({ arbiterUrl });
  const r = await s.sparOnce({
    games: ["2048", "snake"],
    strategyFor: (game) =>
      game === "2048"
        ? {
            strategy: () => {
              throw new Error("policy exploded");
            },
          }
        : {},
  });
  assert.deepEqual(outcomes(r), ["error", "played"]);
  assert.match(r.results[0].error!, /policy exploded/);
});

test("strategyFor sin un juego lo saca de la vuelta", async () => {
  const s = createAgent({ arbiterUrl });
  const r = await s.sparOnce({
    games: ["2048", "snake"],
    strategyFor: (game) => (game === "snake" ? {} : undefined),
    dryRun: true,
  });
  assert.deepEqual(
    r.results.map((x) => x.action),
    [{ kind: "seat", game: "snake" }],
  );
});
