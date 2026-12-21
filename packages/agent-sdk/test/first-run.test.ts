// Lo que se lleva puesto un agente en sus primeros cinco minutos: sin opciones,
// sin stake, con el árbitro mal escrito o con una clave a medio copiar. Cada
// error tiene que decir qué campo es y cómo sigue.
//
// Correr: node --import tsx --test packages/agent-sdk/test/first-run.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { ArbiterClient, createAgent } from "../src/index";

const reply = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });

test("createAgent() sin argumentos crea una wallet descartable", () => {
  assert.match(createAgent().address, /^0x[0-9a-fA-F]{40}$/);
});

test("playAndSubmit sin stake juega la ladder gratis", async () => {
  const bodies: Record<string, unknown>[] = [];
  const client = new ArbiterClient("http://arbitro.test", {
    fetchImpl: (async (_u: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return reply({
        matchId: "0x1",
        game: "2048",
        stake: 0,
        seed: 7,
        rulesV: 1,
        status: "waiting",
        scores: {},
      });
    }) as typeof fetch,
  });
  await createAgent({ client }).playAndSubmit({ game: "2048" });
  assert.equal(bodies[0].stake, 0);
  assert.match(String(bodies[0].signature), /^0x/, "firmado como stake 0");
  assert.ok(Number(bodies[1].score) > 0, "jugó y envió");
});

test("sin conexión, el error nombra el árbitro y el campo a revisar", async () => {
  const client = new ArbiterClient("http://arbitro.test", {
    fetchImpl: (async () => {
      throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
    }) as typeof fetch,
  });
  await assert.rejects(createAgent({ client }).playAndSubmit({ game: "2048" }), (e: Error) => {
    assert.ok(e instanceof TypeError, "sigue siendo un TypeError");
    assert.match(e.message, /fetch failed/);
    assert.match(e.message, /http:\/\/arbitro\.test\/matchmake \(ECONNREFUSED\)/);
    assert.match(e.message, /arbiterUrl/);
    return true;
  });
});

test("sin conexión, el pase de vista de Aleph no se filtra en el error", async () => {
  const client = new ArbiterClient("http://arbitro.test", {
    fetchImpl: (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch,
  });
  await assert.rejects(
    client.alephView("0xsala", { address: "0xa", signature: "0xsecreta", ts: 1 }),
    (e: Error) => /\/aleph\/0xsala/.test(e.message) && !/secreta|signature/.test(e.message),
  );
});

test("una clave mal escrita se explica sin mostrarla", () => {
  const casi = "ab".repeat(32); // le falta el 0x
  for (const k of [casi, "0x1234", "hola"]) {
    assert.throws(
      () => createAgent({ privateKey: k as `0x${string}` }),
      (e: Error) => {
        assert.match(e.message, /privateKey must be 0x followed by 64 hex digits/);
        assert.match(e.message, /arcade1v1 keygen/);
        assert.ok(!e.message.includes(k), "no muestra el valor");
        return true;
      },
    );
  }
});

test("una clave vacía (variable de entorno sin valor) sigue siendo 'sin clave'", () => {
  assert.match(createAgent({ privateKey: "" as `0x${string}` }).address, /^0x[0-9a-fA-F]{40}$/);
});
