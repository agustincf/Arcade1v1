// El modelo ve el código fijo del árbitro: "[CODE] mensaje (HTTP n). Hint: …".
// Correr: node --import tsx --test apps/mcp/test/errors.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { ArbiterError } from "@arcade1v1/agent-sdk";
import { explainError } from "../src/errors";

const body = JSON.stringify({
  error: "rules version mismatch (match v2, replay v1, arbiter v2) — update @arcade1v1/mcp",
  code: "RULES_VERSION_MISMATCH",
  hint: "Upgrade @arcade1v1/game-sdk until its RULES_V matches.",
});

test("un ArbiterError con code sale como [CODE] mensaje (HTTP n). Hint: …", () => {
  const e = new ArbiterError(`arbiter /match/m/score 400: ${body}`, 400, body);
  const out = explainError(e) as Error & { code?: string; hint?: string };
  assert.equal(
    out.message,
    "[RULES_VERSION_MISMATCH] rules version mismatch (match v2, replay v1, arbiter v2) — update @arcade1v1/mcp (HTTP 400). Hint: Upgrade @arcade1v1/game-sdk until its RULES_V matches.",
  );
  assert.equal(out.code, "RULES_VERSION_MISMATCH");
  assert.equal(out.hint, "Upgrade @arcade1v1/game-sdk until its RULES_V matches.");
});

test("explicarlo dos veces no lo repite", () => {
  const e = new ArbiterError(`arbiter /matchmake 400: ${body}`, 400, body);
  const once = explainError(e) as Error;
  assert.equal((explainError(once) as Error).message, once.message);
});

test("un error sin code (red, proxy, del SDK) pasa tal cual", () => {
  const plain = new Error("arbiter /matchmake timeout after 15000ms");
  assert.equal(explainError(plain), plain);
  const proxy = new ArbiterError("arbiter /matchmake 502: <html>", 502, "<html>");
  assert.equal(explainError(proxy), proxy);
});

test("el mensaje pasa por el saneador (URLs del RPC), el hint no", () => {
  const b = JSON.stringify({
    error: "rpc https://secret.example/KEY failed",
    code: "X_Y",
    hint: "See GET /openapi.json.",
  });
  const e = new ArbiterError("…", 400, b);
  const out = explainError(e, (s) => s.replace(/https?:\/\/\S+/g, "[redacted]")) as Error;
  assert.equal(out.message, "[X_Y] rpc [redacted] failed (HTTP 400). Hint: See GET /openapi.json.");
});
