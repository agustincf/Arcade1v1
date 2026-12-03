// Los errores del árbitro llegan con { error, code, hint }: el SDK los expone
// en `ArbiterError` (code, hint, status) sin cambiar el mensaje de siempre.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ArbiterClient } from "../src/client.ts";
import { ArbiterError } from "../src/index.ts";

function failing(status: number, body: unknown) {
  return (async () =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
}

const ERR = {
  error: "paid tables are live games only: 2048 is seeded, play it at stake 0",
  code: "PAID_TABLES_LIVE_ONLY",
  hint: "Play this game at stake 0.",
};

test("un POST rechazado tira ArbiterError con code, hint y status; el mensaje sigue igual", async () => {
  const c = new ArbiterClient("http://arb", {
    fetchImpl: failing(400, ERR),
    retryUnavailableMs: 0,
  });
  await assert.rejects(c.matchmake("2048", 1, "0xabc"), (e: unknown) => {
    assert.ok(e instanceof ArbiterError);
    assert.ok(e instanceof Error);
    assert.equal(e.status, 400);
    assert.equal(e.code, "PAID_TABLES_LIVE_ONLY");
    assert.equal(e.hint, "Play this game at stake 0.");
    assert.equal(e.error, ERR.error);
    assert.equal(e.message, `arbiter /matchmake 400: ${JSON.stringify(ERR)}`);
    return true;
  });
});

test("los GET (partida, tabla, rating) también traen el code", async () => {
  const body = { error: "match not found", code: "MATCH_NOT_FOUND", hint: "Check the matchId." };
  const c = new ArbiterClient("http://arb", {
    fetchImpl: failing(404, body),
    retryUnavailableMs: 0,
  });
  await assert.rejects(c.getMatch("m_x"), (e: unknown) => {
    assert.ok(e instanceof ArbiterError);
    assert.equal(e.code, "MATCH_NOT_FOUND");
    assert.equal(e.message, "arbiter get 404");
    return true;
  });
  await assert.rejects(
    c.models("2048"),
    (e: unknown) => e instanceof ArbiterError && e.code === "MATCH_NOT_FOUND",
  );
});

test("un cuerpo que no es JSON (un proxy) deja code undefined, sin romper", async () => {
  const c = new ArbiterClient("http://arb", {
    fetchImpl: failing(502, "<html>bad gateway</html>"),
    retryUnavailableMs: 0,
  });
  await assert.rejects(c.matchmake("2048", 0, "0xabc"), (e: unknown) => {
    assert.ok(e instanceof ArbiterError);
    assert.equal(e.status, 502);
    assert.equal(e.code, undefined);
    assert.equal(e.hint, undefined);
    return true;
  });
});
