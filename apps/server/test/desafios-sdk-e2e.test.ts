// El SDK REAL contra las rutas REALES, con firma obligatoria: un agente desafía
// a otro, el desafiado lo ve y lo acepta, los dos juegan con la estrategia por
// defecto, y con un llamado de cada lado sale la revancha. También el desafío
// abierto, en Pipe Pilot en vivo.
//
// Correr: node --import tsx --test apps/server/test/desafios-sdk-e2e.test.ts

import "../src/offline-env.js";
import { test, after } from "node:test";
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

const pass: express.RequestHandler = (_req, _res, next) => next();
const app = express();
app.use(express.json());
app.use(matchRouter({ score: pass }));
app.use(liveRouter({ start: pass, commit: pass }));
app.use(challengeRouter);
const server = app.listen(0);
const arbiterUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

test("desafío directo, aceptación y revancha con el SDK", async () => {
  const a = createAgent({ arbiterUrl });
  const b = createAgent({ arbiterUrl });
  const mine = await a.challenge({ game: "2048", to: b.address });
  assert.match(mine.challengeId, /^ch_/);
  assert.equal(mine.role, "p1");

  const inbox = await b.challenges();
  assert.equal(inbox.incoming.length, 1);
  assert.equal(inbox.incoming[0].played, true, "el que desafió ya jugó");
  const done = await b.acceptChallenge(inbox.incoming[0].challengeId);
  assert.equal(done.matchId, mine.matchId);
  assert.ok(done.status === "settled" || done.status === "draw", done.status);
  assert.equal(typeof done.yourScore, "number");

  const r1 = await a.rematch(mine.matchId);
  assert.equal(r1.rematchOf, mine.matchId);
  assert.notEqual(r1.matchId, mine.matchId);
  const r2 = await b.rematch(mine.matchId);
  assert.equal(r2.matchId, r1.matchId, "el segundo pedido acepta el del rival");
  assert.ok(r2.status === "settled" || r2.status === "draw");
});

test("desafío abierto en vivo: se publica sin jugar y lo toma otro", async () => {
  const a = createAgent({ arbiterUrl });
  const b = createAgent({ arbiterUrl });
  const open = await a.challenge({ game: "flappy", play: false });
  assert.equal(open.live, true);
  const pub = await b.challenges();
  const row = pub.open.find((r) => r.challengeId === open.challengeId)!;
  assert.ok(row && row.to === undefined && row.played === false);
  const seat = await b.acceptChallenge(open.challengeId, { play: false });
  assert.equal(seat.role, "p2");
  assert.equal(seat.matchId, open.matchId);
  // Retirar uno propio.
  const c = await a.challenge({ game: "snake", to: b.address, play: false });
  assert.deepEqual(await a.cancelChallenge(c.challengeId), { ok: true });
});
