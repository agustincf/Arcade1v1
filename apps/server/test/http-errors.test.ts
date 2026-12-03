// responderError: un error conocido (con su fila en el catálogo de códigos) es
// un 400 del cliente, nunca un 500 mudo. Antes, "paid tables are live games
// only" no calzaba con ERRORES_ESPERABLES y salía 500 "internal error".
//
// Correr: node --import tsx --test apps/server/test/http-errors.test.ts

import "../src/offline-env.js";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { responderError } from "../src/http-errors.js";
import { errorCodes } from "../src/error-codes.js";

const app = express();
app.use(errorCodes());
app.get("/throw", (req, res) => responderError(req, res, new Error(String(req.query.m))));
const server = app.listen(0);
const BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

async function lanzar(m: string) {
  const r = await fetch(`${BASE}/throw?m=${encodeURIComponent(m)}`);
  return { status: r.status, body: (await r.json()) as Record<string, string> };
}

test("mesa paga en un juego con semilla: 400 PAID_TABLES_LIVE_ONLY, no 500", async () => {
  const msg =
    "paid tables are live games only: 2048 is seeded, play it at stake 0 (paid: flappy, racing, invaders)";
  const r = await lanzar(msg);
  assert.equal(r.status, 400);
  assert.equal(r.body.error, msg);
  assert.equal(r.body.code, "PAID_TABLES_LIVE_ONLY");
});

test("cualquier mensaje del catálogo es 400 (p. ej. 'cannot challenge yourself')", async () => {
  const r = await lanzar("cannot challenge yourself");
  assert.equal(r.status, 400);
  assert.equal(r.body.code, "SELF_CHALLENGE");
});

test("un error desconocido sigue siendo 500 sin filtrar el mensaje", async () => {
  const r = await lanzar("TypeError: cannot read properties of undefined");
  assert.equal(r.status, 500);
  assert.deepEqual(Object.keys(r.body).sort(), ["code", "error", "hint"]);
  assert.equal(r.body.error, "internal error");
  assert.equal(r.body.code, "INTERNAL_ERROR");
});
