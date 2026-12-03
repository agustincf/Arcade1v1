// Errores con código fijo: { error, code, hint }.
//
// - Cada mensaje de error que el árbitro devuelve tiene un `code` propio (no el
//   genérico del estado HTTP). El test lee los mensajes de las fuentes: si un PR
//   suma un `throw new Error("…")` en una ruta pública, este test pide su fila en
//   el catálogo (apps/server/src/error-codes.ts).
// - La capa de salida agrega `code` y `hint` sin tocar `error`.
//
// Correr: node --import tsx --test apps/server/test/error-codes.test.ts

import "../src/offline-env.js";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import express from "express";
import type { AddressInfo } from "node:net";
import {
  describeError,
  errorCodes,
  routeNotFound,
  jsonErrorHandler,
  ERROR_CODES,
  GENERIC_CODES,
} from "../src/error-codes.js";
import { cuerpoJson } from "../src/cuerpo-json.js";

const CODE_RE = /^[A-Z][A-Z0-9_]*$/;

test("los mensajes que piden el pedido tienen su código propio", () => {
  const casos: [string, string][] = [
    [
      "rules version mismatch (match v2, replay v1, arbiter v2) — update @arcade1v1/mcp",
      "RULES_VERSION_MISMATCH",
    ],
    [
      "paid tables are live games only: 2048 is seeded, play it at stake 0 (paid: flappy, racing, invaders)",
      "PAID_TABLES_LIVE_ONLY",
    ],
    ["paid tables disabled: escrow check pending; try again in a minute", "PAID_TABLES_DISABLED"],
    ["stake not allowed: 3 (mesas: 0, 1, 2, 5, 10)", "STAKE_NOT_ALLOWED"],
    ["unknown game: chess", "UNKNOWN_GAME"],
    ["bad signature", "BAD_SIGNATURE"],
    ["auth expired", "AUTH_EXPIRED"],
    ["signature required", "SIGNATURE_REQUIRED"],
    ["falta ts (junto con signature)", "TS_REQUIRED"],
    // Desafíos y revancha (#94), timbre de resultado (#93).
    ["invalid: notifyUrl must be https", "INVALID_WEBHOOK_URL"],
    ["webhookUrl host not allowed", "INVALID_WEBHOOK_URL"],
    ["invalid: game and from are required", "MISSING_FIELDS"],
    ["invalid: to must be an address", "INVALID_ADDRESS"],
    ["cannot challenge your own agent", "SELF_CHALLENGE"],
    ["too many open challenges (max 3 per address)", "CHALLENGE_LIMIT"],
    ["challenge not found", "CHALLENGE_NOT_FOUND"],
    ["not your challenge", "NOT_YOUR_CHALLENGE"],
    ["an open challenge cannot be declined", "CHALLENGE_ACTION_NOT_ALLOWED"],
    ["invalid: action jump", "CHALLENGE_ACTION_NOT_ALLOWED"],
    ["rematch is free ladder (stake 0) only", "REMATCH_NOT_AVAILABLE"],
    ["no rival to rematch", "REMATCH_NOT_AVAILABLE"],
    ["not found", "ROUTE_NOT_FOUND"],
    ["invalid: something else", "INVALID_REQUEST"],
    ["faltan game, stake o address", "MISSING_FIELDS"],
    ["match not found", "MATCH_NOT_FOUND"],
    ["match already decided", "MATCH_ALREADY_DECIDED"],
    ["match expired", "MATCH_EXPIRED"],
    ["score already submitted", "SCORE_ALREADY_SUBMITTED"],
    ["score mismatch (claimed 10, verified 8)", "SCORE_MISMATCH"],
    ["seed mismatch (expected 1, got 2)", "SEED_MISMATCH"],
    [
      "replay not allowed: flappy is live — play through /match/:id/live/start and /live/commit",
      "REPLAY_NOT_ALLOWED",
    ],
    ["no on-chain deposit found for this address in this match", "DEPOSIT_NOT_FOUND"],
    ["could not verify your deposit on-chain — retry in a moment", "DEPOSIT_UNVERIFIED"],
    ["bad token", "BAD_LIVE_TOKEN"],
    ["missing live attempt: call /match/:id/live/start first", "LIVE_NOT_STARTED"],
    ["stage or phase mismatch (now 2/decide)", "STAGE_PHASE_MISMATCH"],
    ["max 3 agents per owner", "AGENT_LIMIT"],
    ["demasiados pedidos, esperá un momento", "RATE_LIMITED"],
    ["arbiter restarting, retry in a few seconds", "ARBITER_RESTARTING"],
    ["internal error", "INTERNAL_ERROR"],
  ];
  for (const [msg, code] of casos) {
    const d = describeError(400, msg);
    assert.equal(d.code, code, msg);
    assert.ok(d.hint.length > 20, `hint corto para ${code}`);
  }
});

test("los códigos son estables, en MAYÚSCULAS, únicos, y los hints en inglés", () => {
  assert.equal(new Set(ERROR_CODES).size, ERROR_CODES.length);
  for (const c of ERROR_CODES) assert.match(c, CODE_RE);
  for (const c of GENERIC_CODES) assert.ok(ERROR_CODES.includes(c), c);
  for (const c of ERROR_CODES) {
    const { hint } = describeError(400, `__${c}__`);
    assert.doesNotMatch(hint, /[áéíóúñ¿¡]/i, `hint en castellano para ${c}`);
  }
});

test("un mensaje desconocido cae en el código genérico de su estado", () => {
  assert.equal(describeError(400, "algo nuevo").code, "BAD_REQUEST");
  assert.equal(describeError(404, "algo nuevo").code, "NOT_FOUND");
  assert.equal(describeError(409, "algo nuevo").code, "CONFLICT");
  assert.equal(describeError(429, "algo nuevo").code, "RATE_LIMITED");
  assert.equal(describeError(503, "algo nuevo").code, "UNAVAILABLE");
  assert.equal(describeError(500, "algo nuevo").code, "INTERNAL_ERROR");
});

// Los mensajes de las rutas públicas, leídos de las fuentes. `${…}` → "x".
const FUENTES = [
  "matchmaking.ts",
  "match-routes.ts",
  "live.ts",
  "live-routes.ts",
  "live-store.ts",
  "onchain.ts",
  "escrow-check.ts",
  "aleph.ts",
  "aleph-routes.ts",
  "agents.ts",
  "agents-routes.ts",
  "challenge-routes.ts",
  "challenges.ts",
  "match-notify.ts",
  "match-wait.ts",
  "match-events.ts",
  "profiles.ts",
  "profiles-routes.ts",
  "webhook-fetch.ts",
  "readiness.ts",
  "index.ts",
].map((f) => new URL(`../src/${f}`, import.meta.url));
const SDK = ["aleph.ts", "aleph-rules.ts"].map(
  (f) => new URL(`../../../packages/game-sdk/src/${f}`, import.meta.url),
);

/** Mensajes que nunca llegan a un cliente como 4xx (se loguean, son 500, o los
 *  usa el árbitro para hablar con otro). Cada uno con su porqué. */
const INTERNOS = [
  /^the decision is not saved yet/, // 500: reintento interno del cobro
  /^could not re-sign/, // 500: idem
  /^the new signature is not saved yet/, // 500: idem
  /^webhook (host|responded)/, // el árbitro llamando al webhook: va al log del agente
  /^invalid (seed|seats|deck)/, // motor de Aleph: los arma el árbitro, no el cliente
  /^empty payout table/, // motor de Aleph: idem
  /^the (escrow|arbiter)/, // diagnósticos de escrow-check que no son respuestas
];

function mensajes(): string[] {
  const out = new Set<string>();
  const re =
    /(?:throw new (?:Error|LiveError|AlephError|LiveUnavailableError)\(|json\(\{ error: |return |super\()\s*(["`])((?:(?!\1).)+)\1/g;
  for (const url of [...FUENTES, ...SDK]) {
    const src = readFileSync(url, "utf8");
    for (const m of src.matchAll(re)) {
      // `${field}` es el nombre del campo de una URL (webhookUrl o notifyUrl).
      const msg = m[2].replace(/\$\{field\}/g, "webhookUrl").replace(/\$\{[^}]*\}/g, "x");
      // `return "…"` es demasiado general: solo los que parecen un error.
      if (m[0].includes("return") && !/^(no |this match|paid tables)/.test(msg)) continue;
      out.add(msg);
    }
  }
  return [...out];
}

test("cada mensaje de error de las rutas tiene un código propio", () => {
  const sinCodigo: string[] = [];
  const todos = mensajes();
  assert.ok(todos.length > 60, `leí pocos mensajes (${todos.length}): ¿cambió el patrón?`);
  for (const msg of todos) {
    if (INTERNOS.some((r) => r.test(msg))) continue;
    // Con un estado sin genérico propio, solo el catálogo da algo distinto de ERROR.
    if (describeError(418, msg).code === "ERROR") sinCodigo.push(msg);
  }
  assert.deepEqual(sinCodigo, [], "sumá estas filas a ERROR_CATALOG (error-codes.ts)");
});

// --- La capa de salida, sobre una app como la de index.ts ---
const app = express();
app.use(errorCodes());
app.use(cuerpoJson());
app.get("/bad", (_req, res) => res.status(400).json({ error: "match expired" }));
app.get("/limit", (_req, res) =>
  res.status(429).json({ error: "demasiados pedidos, esperá un momento" }),
);
app.get("/own", (_req, res) => res.status(409).json({ error: "x", code: "MINE" }));
app.get("/ok", (_req, res) => res.json({ error: "shown to the user", status: "draw" }));
app.get("/conflict", (_req, res) => res.status(409).json({ conflict: true, tick: 5 }));
app.post("/echo", (req, res) => res.json(req.body));
app.use(routeNotFound);
app.use(jsonErrorHandler);
const server = app.listen(0);
const BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

async function get(path: string, init?: RequestInit) {
  const r = await fetch(BASE + path, init);
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
}

test("un 400 lleva error (igual), code y hint", async () => {
  const r = await get("/bad");
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "match expired");
  assert.equal(r.body.code, "MATCH_EXPIRED");
  assert.equal(typeof r.body.hint, "string");
});

test("el 429 del límite también", async () => {
  const r = await get("/limit");
  assert.equal(r.status, 429);
  assert.equal(r.body.code, "RATE_LIMITED");
});

test("no pisa un code que la ruta ya puso, ni toca respuestas 2xx ni cuerpos sin error", async () => {
  assert.deepEqual((await get("/own")).body, { error: "x", code: "MINE" });
  assert.deepEqual((await get("/ok")).body, { error: "shown to the user", status: "draw" });
  assert.deepEqual((await get("/conflict")).body, { conflict: true, tick: 5 });
});

test("una ruta que no existe contesta 404 JSON con ROUTE_NOT_FOUND y apunta al openapi", async () => {
  const r = await get("/nope");
  assert.equal(r.status, 404);
  assert.equal(r.body.code, "ROUTE_NOT_FOUND");
  assert.match(String(r.body.hint), /openapi\.json/);
});

test("JSON roto, cuerpo comprimido o enorme: JSON con su código, no una página HTML", async () => {
  const roto = await get("/echo", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{nope",
  });
  assert.equal(roto.status, 400);
  assert.equal(roto.body.code, "INVALID_JSON");

  const gz = await get("/echo", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Content-Encoding": "gzip" },
    body: "{}",
  });
  assert.equal(gz.status, 415);
  assert.equal(gz.body.code, "CONTENT_ENCODING_UNSUPPORTED");

  const grande = await get("/echo", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ x: "a".repeat(300_000) }),
  });
  assert.equal(grande.status, 413);
  assert.equal(grande.body.code, "BODY_TOO_LARGE");
});
