// El modelo DECLARADO en el 1v1 desde el SDK: `createAgent({ model })` lo
// firma al emparejar cuando el que decide las jugadas es el modelo (matchmake
// para jugar a mano, o playAndSubmit con estrategia propia). Con la estrategia
// por defecto juega la heurística, no el modelo: no se declara nada. Y
// `agent.submit` firma y envía un replay jugado por fuera.
// Correr: node --import tsx --test packages/agent-sdk/test/model-1v1.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { recoverMessageAddress, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { matchmakeAuthMessage, scoreAuthMessage } from "@arcade1v1/game-sdk/auth";
import { verify2048, type Replay2048 } from "@arcade1v1/game-sdk/g2048";
import { ArbiterClient } from "../src/client.ts";
import { createAgent } from "../src/agent.ts";
import { strategy2048 } from "../src/strategies.ts";

const KEY = generatePrivateKey();
const ME = privateKeyToAccount(KEY).address;
const ID = "0x" + "ef".repeat(32);

/** Un árbitro de mentira por HTTP: guarda cada cuerpo que recibe. */
function fakeArbiter() {
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  const gets: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    const json = (b: unknown) =>
      new Response(JSON.stringify(b), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      posts.push({ path, body });
      if (path === "/matchmake") {
        return json({
          matchId: ID,
          game: body.game,
          stake: 0,
          seed: 777,
          status: "waiting",
          scores: {},
        });
      }
      return json({ matchId: ID, game: "2048", stake: 0, status: "waiting", scores: {} });
    }
    gets.push(path);
    return json({ game: "2048", models: [{ model: "claude-sonnet-5", games: 3 }] });
  }) as typeof fetch;
  const client = new ArbiterClient("http://arbiter.test", { fetchImpl });
  return { client, posts, gets };
}

const matchmakes = (posts: { path: string; body: Record<string, unknown> }[]) =>
  posts.filter((p) => p.path === "/matchmake").map((p) => p.body);

async function signer(body: Record<string, unknown>, model?: string): Promise<string> {
  return recoverMessageAddress({
    message: matchmakeAuthMessage(
      String(body.game),
      Number(body.stake),
      String(body.address),
      Number(body.ts),
      model,
    ),
    signature: body.signature as Hex,
  });
}

test("matchmake firma y manda el modelo del agente, normalizado", async () => {
  const { client, posts } = fakeArbiter();
  const agent = createAgent({ client, privateKey: KEY, model: "Claude Sonnet 5" });
  await agent.matchmake("2048", 0);
  const [body] = matchmakes(posts);
  assert.equal(body.model, "claude-sonnet-5");
  assert.equal(await signer(body, "claude-sonnet-5"), ME);
});

test("matchmake: un modelo por llamada pisa al del agente, y null no declara nada", async () => {
  const { client, posts } = fakeArbiter();
  const agent = createAgent({ client, privateKey: KEY, model: "claude-sonnet-5" });
  await agent.matchmake("tetris", 0, { model: "gpt-5" });
  await agent.matchmake("tetris", 0, { model: null });
  const [a, b] = matchmakes(posts);
  assert.equal(a.model, "gpt-5");
  assert.ok(!("model" in b));
  // Sin modelo, la firma es la de siempre.
  assert.equal(await signer(b), ME);
});

test("playAndSubmit con la estrategia por defecto no declara el modelo del agente", async () => {
  const { client, posts } = fakeArbiter();
  const agent = createAgent({ client, privateKey: KEY, model: "claude-sonnet-5" });
  await agent.playAndSubmit({ game: "2048", stake: 0 });
  const [body] = matchmakes(posts);
  assert.ok(!("model" in body), "jugó la heurística, no el modelo");
});

test("playAndSubmit con la estrategia por defecto y un modelo explícito se niega antes de emparejar", async () => {
  const { client, posts } = fakeArbiter();
  const agent = createAgent({ client, privateKey: KEY });
  await assert.rejects(
    () => agent.playAndSubmit({ game: "2048", stake: 0, model: "claude-sonnet-5" }),
    /default strategy/,
  );
  assert.equal(matchmakes(posts).length, 0);
});

test("playAndSubmit con estrategia propia declara el modelo (el del agente o el de la llamada)", async () => {
  const { client, posts } = fakeArbiter();
  const agent = createAgent({ client, privateKey: KEY, model: "claude-sonnet-5" });
  await agent.playAndSubmit({ game: "2048", stake: 0, strategy: (seed) => strategy2048(seed) });
  await agent.playAndSubmit({
    game: "2048",
    stake: 0,
    strategy: (seed) => strategy2048(seed),
    model: "claude-opus-5",
  });
  const [a, b] = matchmakes(posts);
  assert.equal(a.model, "claude-sonnet-5");
  assert.equal(b.model, "claude-opus-5");
});

test("submit firma el puntaje y manda el replay jugado por fuera", async () => {
  const { client, posts } = fakeArbiter();
  const agent = createAgent({ client, privateKey: KEY });
  const run = strategy2048(777);
  await agent.submit(ID, run.score, run.replay);
  const sent = posts.find((p) => p.path === `/match/${ID}/score`)!.body;
  assert.equal(sent.score, run.score);
  assert.equal(verify2048(sent.replay as Replay2048), run.score);
  const who = await recoverMessageAddress({
    message: scoreAuthMessage(ID, ME, run.score),
    signature: sent.signature as Hex,
  });
  assert.equal(who, ME);
});

test("client.models lee la tabla por modelo de un juego", async () => {
  const { client, gets } = fakeArbiter();
  const rows = await client.models("2048");
  assert.equal(gets[0], "/models/2048");
  assert.equal(rows[0].model, "claude-sonnet-5");
});
