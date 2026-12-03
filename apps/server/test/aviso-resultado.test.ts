// AVISO DE RESULTADO. Con el asiento guardado, el que esperaba recibe su
// resultado horas o días después, y hasta ahora no se enteraba salvo que
// consultara GET /match/:id todo el tiempo. Dos formas de avisarle:
//
//  - TIMBRE: `notifyUrl` en POST /matchmake. El árbitro hace un POST firmado
//    con SU clave (EIP-191 sobre el body crudo, verificable con GET /arbiter)
//    cuando llega el rival y cuando la partida se decide.
//  - ESPERA LARGA: GET /match/:id?wait=N responde apenas cambia la vista, o a
//    los N segundos (máx. 60), con un tope de esperas abiertas.
//
// Correr: node --import tsx --test apps/server/test/aviso-resultado.test.ts

import "../src/offline-env.js";
// Solo tests: el receptor del timbre vive en 127.0.0.1 por http.
process.env.WEBHOOK_ALLOW_PRIVATE = "true";

import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import type { AddressInfo } from "node:net";
import { recoverMessageAddress, type Hex } from "viem";
import { Game2048, type Dir } from "@arcade1v1/game-sdk/g2048";
import {
  matchmake,
  submitScore,
  sweepMatches,
  publicReplay,
  recentMatches,
} from "../src/matchmaking.js";
import { matchRouter } from "../src/match-routes.js";
import { arbiterAddress } from "../src/sign.js";
import { setNoticeRetryDelaysForTest, NOTICE_SIGNATURE_HEADER } from "../src/match-notify.js";
import { setWaitLimitsForTest, openWaits } from "../src/match-wait.js";
import { setMode } from "../src/readiness.js";

setMode("ready");
setNoticeRetryDelaysForTest([20, 40, 60]);

// ---- el árbitro (las mismas rutas que producción) ----
const pass: express.RequestHandler = (_req, _res, next) => next();
const app = express();
app.use(express.json({ limit: "256kb" }));
app.use(matchRouter({ score: pass }));
const server = app.listen(0);
const BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

// ---- el receptor del timbre (el servidor del agente) ----
interface Received {
  path: string;
  raw: string;
  signature: string;
  body: {
    type: string;
    event: "paired" | "decided";
    matchId: string;
    address: string;
    sentAt: number;
    match: Record<string, unknown>;
  };
}
const received: Received[] = [];
/** Cuántas veces responde 500 antes de aceptar (para probar el reintento). */
let failFirst = 0;
const hook = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    if (failFirst > 0) {
      failFirst--;
      res.statusCode = 500;
      return res.end();
    }
    received.push({
      path: req.url ?? "",
      raw,
      signature: String(req.headers[NOTICE_SIGNATURE_HEADER] ?? ""),
      body: JSON.parse(raw),
    });
    res.end("ok");
  });
});
hook.listen(0);
const HOOK = `http://127.0.0.1:${(hook.address() as AddressInfo).port}`;

after(() => {
  server.close();
  hook.close();
});

const base = BigInt("0x" + Date.now().toString(16).padStart(12, "0") + "0000");
let ctr = 0;
const addr = () => "0x" + (base + BigInt(++ctr)).toString(16).padStart(40, "0").slice(-40);

function play2048(seed: number | undefined, maxMoves = 30) {
  if (seed === undefined) throw new Error("2048 sin semilla");
  const g = new Game2048(seed);
  const moves: Dir[] = [];
  const dirs: Dir[] = ["left", "up", "right", "down"];
  for (let i = 0; !g.over && moves.length < maxMoves && i < 4000; i++) {
    if (g.move(dirs[i % 4])) moves.push(dirs[i % 4]);
  }
  return { score: g.score, replay: { seed, moves } };
}

async function until(cond: () => boolean, ms = 3_000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timeout esperando la condición");
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function post(path: string, body: unknown) {
  const r = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
}

beforeEach(async () => {
  await sweepMatches(Date.now() + 30 * 24 * 60 * 60_000);
  received.length = 0;
  failFirst = 0;
  setWaitLimitsForTest(undefined);
});

// ------------------------------------------------------------------------- //
// TIMBRE
// ------------------------------------------------------------------------- //

test("notifyUrl inválida: 400 sin crear la partida", async () => {
  delete process.env.WEBHOOK_ALLOW_PRIVATE;
  try {
    for (const notifyUrl of [
      "http://example.com/hook",
      "https://127.0.0.1/hook",
      "https://localhost/x",
      "no es url",
    ]) {
      const r = await post("/matchmake", { game: "2048", stake: 0, address: addr(), notifyUrl });
      assert.equal(r.status, 400, notifyUrl);
      assert.match(String(r.json.error), /notifyUrl/);
    }
  } finally {
    process.env.WEBHOOK_ALLOW_PRIVATE = "true";
  }
  const r = await fetch(`${BASE}/queue`);
  assert.deepEqual(((await r.json()) as { tables: unknown[] }).tables, []);
});

test("timbre: el que espera recibe 'paired' y los dos 'decided', firmados por el árbitro", async () => {
  const a = addr();
  const b = addr();
  const va = await post("/matchmake", {
    game: "2048",
    stake: 0,
    address: a,
    notifyUrl: `${HOOK}/a`,
  });
  assert.equal(va.status, 200);
  const id = String(va.json.matchId);
  assert.equal(JSON.stringify(va.json).includes(HOOK), false, "la URL no sale en la vista");

  const vb = await post("/matchmake", {
    game: "2048",
    stake: 0,
    address: b,
    notifyUrl: `${HOOK}/b`,
  });
  assert.equal(vb.json.matchId, id);

  // Llega el rival: solo el que esperaba recibe "paired" (el otro ya lo sabe).
  await until(() => received.length >= 1);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(received.length, 1);
  const paired = received[0];
  assert.equal(paired.path, "/a");
  assert.equal(paired.body.type, "arcade1v1.match");
  assert.equal(paired.body.event, "paired");
  assert.equal(paired.body.matchId, id);
  assert.equal(paired.body.address, a.toLowerCase());
  assert.equal(paired.body.match.status, "ready");
  assert.equal(paired.body.match.opponent, b.toLowerCase());
  const signer = await recoverMessageAddress({
    message: paired.raw,
    signature: paired.signature as Hex,
  });
  assert.equal(signer.toLowerCase(), arbiterAddress().toLowerCase());

  // Juegan los dos: la partida se decide y les llega a ambos.
  const run = play2048(Number(va.json.seed));
  await submitScore(id, a, run.score, run.replay);
  const runB = play2048(Number(va.json.seed), 10);
  await submitScore(id, b, runB.score, runB.replay);
  await until(() => received.filter((x) => x.body.event === "decided").length >= 2);
  const decided = received.filter((x) => x.body.event === "decided");
  assert.deepEqual(decided.map((x) => x.path).sort(), ["/a", "/b"]);
  for (const d of decided) {
    assert.ok(["settled", "draw"].includes(String(d.body.match.status)));
    assert.equal(typeof d.body.match.yourScore, "number", "trae la vista rica");
    const s = await recoverMessageAddress({ message: d.raw, signature: d.signature as Hex });
    assert.equal(s.toLowerCase(), arbiterAddress().toLowerCase());
  }

  // Cada aviso, una sola vez: otro cambio que guarda no los repite.
  await sweepMatches();
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(received.length, 3);

  // La URL nunca es pública.
  const pub = JSON.stringify([publicReplay(id), recentMatches("2048")]);
  assert.equal(pub.includes(HOOK), false);
});

test("timbre: reintenta si el receptor falla", async () => {
  failFirst = 2;
  const a = addr();
  const va = await matchmake("2048", 0, a, undefined, undefined, `${HOOK}/retry`);
  await matchmake("2048", 0, addr());
  await until(() => received.some((x) => x.body.matchId === va.matchId));
  const got = received.find((x) => x.body.matchId === va.matchId)!;
  assert.equal(got.body.event, "paired");
});

test("timbre: re-preguntar no cambia la URL guardada", async () => {
  const a = addr();
  const v1 = await matchmake("2048", 0, a, undefined, undefined, `${HOOK}/primera`);
  const v2 = await matchmake("2048", 0, a, undefined, undefined, `${HOOK}/otra`);
  assert.equal(v2.matchId, v1.matchId);
  await matchmake("2048", 0, addr());
  const mine = () => received.filter((x) => x.body.matchId === v1.matchId);
  await until(() => mine().length >= 1);
  assert.deepEqual(
    mine().map((x) => x.path),
    ["/primera"],
  );
});

// ------------------------------------------------------------------------- //
// ESPERA LARGA
// ------------------------------------------------------------------------- //

test("wait: responde apenas llega el rival", async () => {
  const a = addr();
  const v = await matchmake("2048", 0, a);
  const t0 = Date.now();
  const pending = fetch(`${BASE}/match/${v.matchId}?address=${a}&wait=20`);
  await until(() => openWaits() === 1);
  await matchmake("2048", 0, addr());
  const r = await pending;
  const body = (await r.json()) as { status: string };
  assert.equal(body.status, "ready");
  assert.equal(r.headers.get("x-arcade-wait"), "changed");
  assert.ok(Date.now() - t0 < 5_000);
  assert.equal(openWaits(), 0);
});

test("wait: sin cambios vuelve al vencer, con la misma vista", async () => {
  const a = addr();
  const v = await matchmake("2048", 0, a);
  const t0 = Date.now();
  const r = await fetch(`${BASE}/match/${v.matchId}?address=${a}&wait=1`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("x-arcade-wait"), "timeout");
  assert.ok(Date.now() - t0 >= 900);
  assert.equal(((await r.json()) as { status: string }).status, "waiting");
});

test("wait: una partida decidida (o inexistente) responde al toque", async () => {
  const a = addr();
  const b = addr();
  const v = await matchmake("2048", 0, a);
  await matchmake("2048", 0, b);
  const run = play2048(v.seed);
  await submitScore(v.matchId, a, run.score, run.replay);
  await submitScore(v.matchId, b, run.score, run.replay);
  const t0 = Date.now();
  const r = await fetch(`${BASE}/match/${v.matchId}?address=${a}&wait=30`);
  assert.equal(r.status, 200);
  assert.ok(Date.now() - t0 < 1_000);
  const nf = await fetch(`${BASE}/match/0x${"9".repeat(64)}?wait=30`);
  assert.equal(nf.status, 404);
});

test("wait: pasado el tope de esperas abiertas responde al toque", async () => {
  setWaitLimitsForTest({ max: 1, perIp: 10 });
  const a = addr();
  const v = await matchmake("2048", 0, a);
  const first = fetch(`${BASE}/match/${v.matchId}?address=${a}&wait=20`);
  await until(() => openWaits() === 1);
  const t0 = Date.now();
  const r = await fetch(`${BASE}/match/${v.matchId}?address=${a}&wait=20`);
  assert.equal(r.headers.get("x-arcade-wait"), "busy");
  assert.ok(Date.now() - t0 < 1_000);
  await matchmake("2048", 0, addr()); // libera la primera
  await first;
});

test("wait: al entregar la posta (deploy) se sueltan todas las esperas", async () => {
  const a = addr();
  const v = await matchmake("2048", 0, a);
  const pending = fetch(`${BASE}/match/${v.matchId}?address=${a}&wait=30`);
  await until(() => openWaits() === 1);
  const t0 = Date.now();
  setMode("draining");
  try {
    const r = await pending;
    assert.equal(r.headers.get("x-arcade-wait"), "released");
    assert.ok(Date.now() - t0 < 1_000);
    assert.equal(openWaits(), 0);
  } finally {
    setMode("ready");
  }
});
