// AVISO DE RESULTADO desde el SDK: el timbre (`notifyUrl` al emparejar, y
// `verifyArbiterNotice` para comprobar que el aviso lo firmó el árbitro) y la
// espera larga (`client.getMatch(..., { wait })` y `agent.waitForResult`).
// Correr: node --import tsx --test packages/agent-sdk/test/notice.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { ArbiterClient } from "../src/client.ts";
import { createAgent } from "../src/agent.ts";
import { verifyArbiterNotice, NOTICE_SIGNATURE_HEADER } from "../src/notice.ts";

const KEY = generatePrivateKey();
const ID = "0x" + "ab".repeat(32);

const json = (b: unknown) =>
  new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });

/** Un árbitro de mentira que contesta GET /match/:id con `views` en orden. */
function fakeArbiter(views: Record<string, unknown>[], delayMs = 0) {
  const gets: string[] = [];
  const posts: Record<string, unknown>[] = [];
  let i = 0;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      posts.push(body);
      return json({ matchId: ID, game: body.game, stake: 0, status: "waiting", scores: {} });
    }
    gets.push(String(url));
    if (delayMs > 0) {
      await new Promise((ok, ko) => {
        const t = setTimeout(ok, delayMs);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(t);
          ko(init.signal!.reason);
        });
      });
    }
    return json(views[Math.min(i++, views.length - 1)]);
  }) as typeof fetch;
  return { fetchImpl, gets, posts };
}

const v = (status: string, extra: Record<string, unknown> = {}) => ({
  matchId: ID,
  game: "2048",
  stake: 0,
  status,
  scores: {},
  ...extra,
});

test("getMatch con wait: va en el query y el tope del pedido lo incluye", async () => {
  const f = fakeArbiter([v("ready")], 300);
  // Tope de 100 ms: sin sumar la espera, este pedido de 300 ms se cortaría.
  const client = new ArbiterClient("http://arbiter.test", {
    fetchImpl: f.fetchImpl,
    timeoutMs: 100,
    coldStartTimeoutMs: 100,
  });
  const keep = setInterval(() => {}, 1_000);
  try {
    const got = await client.getMatch(ID, "0xAbC", { wait: 1 });
    assert.equal(got.status, "ready");
  } finally {
    clearInterval(keep);
  }
  const u = new URL(f.gets[0]);
  assert.equal(u.searchParams.get("wait"), "1");
  assert.equal(u.searchParams.get("address"), "0xAbC");
});

test("matchmake: createAgent({ notifyUrl }) la manda; matchmake(..., { notifyUrl }) la pisa", async () => {
  const f = fakeArbiter([]);
  const client = new ArbiterClient("http://arbiter.test", { fetchImpl: f.fetchImpl });
  const agent = createAgent({ client, privateKey: KEY, notifyUrl: "https://me.example/hook" });
  await agent.matchmake("2048", 0);
  await agent.matchmake("2048", 0, { notifyUrl: "https://me.example/otra" });
  await agent.matchmake("2048", 0, { notifyUrl: null });
  assert.equal(f.posts[0].notifyUrl, "https://me.example/hook");
  assert.equal(f.posts[1].notifyUrl, "https://me.example/otra");
  assert.equal("notifyUrl" in f.posts[2], false);
});

test("waitForResult: espera con wait hasta que la partida se decide", async () => {
  const f = fakeArbiter([v("waiting"), v("ready"), v("settled", { yourScore: 10 })]);
  const client = new ArbiterClient("http://arbiter.test", { fetchImpl: f.fetchImpl });
  const sleeps: number[] = [];
  const agent = createAgent({
    client,
    privateKey: KEY,
    sleep: async (ms) => void sleeps.push(ms),
  });
  const seen: string[] = [];
  const got = await agent.waitForResult(ID, { onUpdate: (x) => seen.push(x.status) });
  assert.equal(got.status, "settled");
  assert.equal(got.yourScore, 10);
  assert.equal(f.gets.length, 3);
  for (const g of f.gets) assert.equal(new URL(g).searchParams.get("wait"), "60");
  assert.deepEqual(seen, ["waiting", "ready", "settled"]);
});

test("waitForResult: contra un árbitro sin espera larga no martilla", async () => {
  const f = fakeArbiter([v("waiting"), v("waiting"), v("waiting"), v("draw")]);
  const client = new ArbiterClient("http://arbiter.test", { fetchImpl: f.fetchImpl });
  const sleeps: number[] = [];
  const agent = createAgent({ client, privateKey: KEY, sleep: async (ms) => void sleeps.push(ms) });
  const got = await agent.waitForResult(ID);
  assert.equal(got.status, "draw");
  assert.ok(sleeps.length >= 2, "duerme entre consultas que vuelven sin cambios");
  assert.ok(sleeps.every((ms) => ms >= 1_000));
});

test("waitForResult: al vencer devuelve la última vista sin decidir", async () => {
  const f = fakeArbiter([v("waiting")]);
  const client = new ArbiterClient("http://arbiter.test", { fetchImpl: f.fetchImpl });
  let now = 0;
  const agent = createAgent({
    client,
    privateKey: KEY,
    clock: () => now,
    sleep: async (ms) => void (now += ms),
  });
  const got = await agent.waitForResult(ID, { timeoutMs: 10_000 });
  assert.equal(got.status, "waiting");
  const waits = f.gets.map((g) => Number(new URL(g).searchParams.get("wait")));
  assert.ok(
    waits.every((w) => w <= 10),
    `nunca pide esperar más que lo que queda: ${waits}`,
  );
});

test("verifyArbiterNotice: vale con la firma del árbitro sobre el body crudo", async () => {
  const arbiter = privateKeyToAccount(generatePrivateKey());
  const body = JSON.stringify({ type: "arcade1v1.match", event: "decided", matchId: ID });
  const signature = await arbiter.signMessage({ message: body });
  assert.equal(NOTICE_SIGNATURE_HEADER, "x-arcade-arbiter-signature");
  assert.equal(await verifyArbiterNotice({ body, signature, arbiter: arbiter.address }), true);
  // Otro body, otro firmante o basura: no.
  assert.equal(
    await verifyArbiterNotice({ body: body + " ", signature, arbiter: arbiter.address }),
    false,
  );
  const other = privateKeyToAccount(generatePrivateKey()).address;
  assert.equal(await verifyArbiterNotice({ body, signature, arbiter: other }), false);
  assert.equal(await verifyArbiterNotice({ body, signature: "0x12", arbiter: other }), false);
});
