// DESAFÍOS por HTTP, con firma obligatoria: crear, listar, aceptar, revancha.
// Diseño: docs/superpowers/specs/2026-12-03-desafios-revancha-design.md
//
// Correr: node --import tsx --test apps/server/test/desafios-routes.test.ts

import "../src/offline-env.js";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  directChallengeAuthMessage,
  challengeActionAuthMessage,
  rematchAuthMessage,
} from "@arcade1v1/game-sdk/auth";

process.env.REQUIRE_AUTH = "true";
const { challengeRouter } = await import("../src/challenge-routes.js");
const { matchRecord } = await import("../src/matchmaking.js");

const app = express();
app.use(express.json());
app.use(challengeRouter);
const server = app.listen(0);
const BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

async function call(method: string, path: string, body?: unknown) {
  const r = await fetch(BASE + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json()) as Record<string, any> };
}

const wallet = () => {
  const acc = privateKeyToAccount(generatePrivateKey());
  return { acc, a: acc.address.toLowerCase() };
};

async function challenge(
  from: ReturnType<typeof wallet>,
  game: string,
  to: string | null,
  model?: string,
) {
  const ts = Date.now();
  const signature = await from.acc.signMessage({
    message: directChallengeAuthMessage(game, from.a, to, ts, model),
  });
  return call("POST", "/challenges", { game, from: from.a, to, model, signature, ts });
}

async function respond(who: ReturnType<typeof wallet>, action: string, id: string) {
  const ts = Date.now();
  const signature = await who.acc.signMessage({
    message: challengeActionAuthMessage(action as any, id, who.a, ts),
  });
  return call("POST", `/challenges/${id}/${action}`, { address: who.a, signature, ts });
}

test("crear sin firma o con firma ajena: 400", async () => {
  const a = wallet();
  const b = wallet();
  const r = await call("POST", "/challenges", { game: "2048", from: a.a, to: b.a });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /signature required/);
  const ts = Date.now();
  const signature = await b.acc.signMessage({
    message: directChallengeAuthMessage("2048", a.a, b.a, ts),
  });
  const r2 = await call("POST", "/challenges", { game: "2048", from: a.a, to: b.a, signature, ts });
  assert.equal(r2.status, 400);
  assert.match(r2.body.error, /bad signature/);
});

test("el modelo declarado va firmado", async () => {
  const a = wallet();
  const ts = Date.now();
  const signature = await a.acc.signMessage({
    message: directChallengeAuthMessage("2048", a.a, null, ts),
  });
  const r = await call("POST", "/challenges", {
    game: "2048",
    from: a.a,
    to: null,
    model: "x",
    signature,
    ts,
  });
  assert.match(r.body.error, /bad signature/);
});

test("crear, listar, aceptar y pedir revancha", async () => {
  const a = wallet();
  const b = wallet();
  const c = await challenge(a, "2048", b.a, "claude-opus");
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.match(c.body.challengeId, /^ch_/);

  const list = await call("GET", `/challenges?address=${b.a}`);
  assert.equal(list.status, 200);
  assert.equal(list.body.incoming.length, 1);
  assert.equal(list.body.incoming[0].model, "claude-opus");
  assert.ok(
    !JSON.stringify(list.body).includes(c.body.matchId.slice(2)),
    "sin el id de la partida",
  );

  // Un tercero firmando por sí mismo no puede aceptarlo.
  const x = await respond(wallet(), "accept", c.body.challengeId);
  assert.equal(x.status, 400);

  const acc = await respond(b, "accept", c.body.challengeId);
  assert.equal(acc.status, 200, JSON.stringify(acc.body));
  assert.equal(acc.body.role, "p2");
  assert.equal(acc.body.matchId, c.body.matchId);

  // Revancha antes de decidir: 400.
  const ts = Date.now();
  const sig = await a.acc.signMessage({ message: rematchAuthMessage(c.body.matchId, a.a, ts) });
  const early = await call("POST", `/match/${c.body.matchId}/rematch`, {
    address: a.a,
    signature: sig,
    ts,
  });
  assert.equal(early.status, 400);
  assert.match(early.body.error, /not decided/);

  // Se decide (empate 0-0 a mano) y la revancha sale con un llamado.
  const m = matchRecord(c.body.matchId)!;
  m.status = "draw";
  m.outcome = "draw";
  const ts2 = Date.now();
  const sig2 = await a.acc.signMessage({ message: rematchAuthMessage(c.body.matchId, a.a, ts2) });
  const r = await call("POST", `/match/${c.body.matchId}/rematch`, {
    address: a.a,
    signature: sig2,
    ts: ts2,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.rematchOf, c.body.matchId);
  assert.equal(r.body.status, "waiting");
});

test("abierto: aparece en la lista pública; rechazar y retirar", async () => {
  const a = wallet();
  const o = await challenge(a, "snake", null);
  assert.equal(o.status, 200);
  const pub = await call("GET", "/challenges");
  assert.ok(pub.body.open.some((r: any) => r.challengeId === o.body.challengeId));
  assert.deepEqual(pub.body.incoming, []);
  const cancel = await respond(a, "cancel", o.body.challengeId);
  assert.equal(cancel.status, 200);
  assert.deepEqual(cancel.body, { ok: true });

  const b = wallet();
  const d = await challenge(a, "2048", b.a);
  const dec = await respond(b, "decline", d.body.challengeId);
  assert.equal(dec.status, 200);
  const gone = await respond(b, "accept", d.body.challengeId);
  assert.match(gone.body.error, /challenge not found/);
});

test("acción desconocida: 404", async () => {
  const r = await call("POST", "/challenges/ch_x/robar", {});
  assert.equal(r.status, 404);
});
