// SPARRING en el SDK: el cliente y el agente mandan la marca `sparring` (sin
// firma) al emparejar, al jugar y al aceptar un desafío, y leen GET /queue.
// Diseño: docs/superpowers/specs/2026-12-07-sparring-design.md
//
// Correr: node --import tsx --test packages/agent-sdk/test/sparring-agent.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { ArbiterClient } from "../src/client.ts";
import { createAgent } from "../src/agent.ts";

type Call = { method: string; path: string; body?: Record<string, unknown> };

/** Un árbitro falso por fetch: anota cada pedido y contesta según la ruta. */
function fakeArbiter(routes: Record<string, (body?: Record<string, unknown>) => unknown> = {}) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const method = init?.method ?? "GET";
    const body = init?.body
      ? (JSON.parse(String(init.body)) as Record<string, unknown>)
      : undefined;
    calls.push({ method, path, body });
    const key = Object.keys(routes).find((k) => path.startsWith(k));
    const out = key ? routes[key](body) : {};
    return new Response(JSON.stringify(out), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  const client = new ArbiterClient("http://arbiter.test", { fetchImpl });
  return { client, calls };
}

const view2048 = (body?: Record<string, unknown>) => ({
  matchId: "m_1",
  game: "2048",
  stake: 0,
  seed: 42,
  rulesV: 1,
  status: "waiting",
  scores: {},
  ...(body?.sparring ? { sparring: [String(body.address).toLowerCase()] } : {}),
});

test("client.matchmake con sparring manda sparring: true; sin la marca, el campo no va", async () => {
  const { client, calls } = fakeArbiter({ "/matchmake": view2048 });
  await client.matchmake("2048", 0, "0xP", undefined, undefined, undefined, true);
  await client.matchmake("2048", 0, "0xP");
  assert.equal(calls[0].body?.sparring, true);
  assert.equal("sparring" in (calls[1].body ?? {}), false);
});

test("client.queue hace GET /queue", async () => {
  const tables = [
    {
      game: "2048",
      stake: 0,
      live: false,
      waiting: 1,
      seats: 0,
      challenges: 0,
      sparring: 1,
      since: 1,
    },
  ];
  const { client, calls } = fakeArbiter({ "/queue": () => ({ now: 5, tables }) });
  const q = await client.queue();
  assert.deepEqual(calls[0], { method: "GET", path: "/queue", body: undefined });
  assert.deepEqual(q, { now: 5, tables });
});

test("client.respondChallenge con sparring lo manda en el body", async () => {
  const { client, calls } = fakeArbiter({ "/challenges/": () => ({ ok: true }) });
  await client.respondChallenge("ch_1", "accept", { address: "0xP", sparring: true });
  assert.equal(calls[0].path, "/challenges/ch_1/accept");
  assert.equal(calls[0].body?.sparring, true);
});

test("agent.playAndSubmit con sparring y stake > 0 tira antes de tocar la red", async () => {
  const { client, calls } = fakeArbiter();
  const agent = createAgent({ client });
  await assert.rejects(
    () => agent.playAndSubmit({ game: "racing", stake: 1, sparring: true }),
    /sparring is free ladder only/,
  );
  assert.equal(calls.length, 0);
});

test("agent.matchmake y playAndSubmit con sparring mandan la marca", async () => {
  const { client, calls } = fakeArbiter({
    "/matchmake": view2048,
    "/match/m_1/score": () => ({ ...view2048(), status: "waiting", scores: {} }),
  });
  const agent = createAgent({ client });
  const v = await agent.matchmake("2048", 0, { sparring: true });
  assert.deepEqual(v.sparring, [agent.address.toLowerCase()]);
  await agent.playAndSubmit({ game: "2048", stake: 0, sparring: true });
  const mm = calls.filter((c) => c.path === "/matchmake");
  assert.equal(mm.length, 2);
  assert.ok(mm.every((c) => c.body?.sparring === true));
  assert.ok(
    calls.some((c) => c.path === "/match/m_1/score"),
    "jugó y presentó",
  );
});

test("agent.acceptChallenge con sparring lo manda al aceptar", async () => {
  const { client, calls } = fakeArbiter({
    "/challenges/ch_1/accept": () => ({ ...view2048(), challengeId: "ch_1", role: "p2" }),
    "/challenges": () => ({ now: 1, open: [], incoming: [], outgoing: [] }),
  });
  const agent = createAgent({ client });
  await agent.acceptChallenge("ch_1", { sparring: true, play: false });
  const accept = calls.find((c) => c.path === "/challenges/ch_1/accept")!;
  assert.equal(accept.body?.sparring, true);
});
