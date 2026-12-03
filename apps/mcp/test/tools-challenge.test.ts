// Las herramientas de desafíos del MCP (challenge, challenges, rematch) contra
// un árbitro de mentira: qué rutas llaman, que cada pedido va firmado por la
// wallet del servidor y que no declaran modelo (juega la heurística).
// Correr: node --import tsx --test apps/mcp/test/tools-challenge.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { recoverMessageAddress } from "viem";
import { ArbiterClient, createAgent } from "@arcade1v1/agent-sdk";
import {
  directChallengeAuthMessage,
  challengeActionAuthMessage,
  rematchAuthMessage,
} from "@arcade1v1/game-sdk/auth";
import { challengeTool, challengesTool, rematchTool } from "../src/tools";

const MID = "0x" + "ab".repeat(32);
const RIVAL = "0x" + "12".repeat(20);

function fakeArbiter() {
  const posts: { path: string; body: Record<string, any> }[] = [];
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
      if (path.endsWith("/decline") || path.endsWith("/cancel")) return json({ ok: true });
      if (path.endsWith("/score")) {
        return json({ matchId: MID, game: "2048", stake: 0, status: "waiting", scores: {} });
      }
      return json({
        matchId: MID,
        challengeId: "ch_1",
        game: "2048",
        stake: 0,
        seed: 42,
        status: "waiting",
        scores: {},
      });
    }
    if (path === "/challenges") {
      return json({
        now: 1,
        open: [],
        incoming: [
          {
            challengeId: "ch_1",
            game: "2048",
            from: RIVAL,
            createdAt: 1,
            expiresAt: 2,
            played: true,
            fromRating: 1000,
          },
        ],
        outgoing: [],
      });
    }
    return json({ matchId: MID, game: "2048", stake: 0, status: "settled", scores: {} });
  }) as typeof fetch;
  const client = new ArbiterClient("http://arbiter.test", { fetchImpl });
  return { agent: createAgent({ client, model: "claude-x" }), posts };
}

test("challenge crea (firmado, sin modelo) y juega con la heurística", async () => {
  const { agent, posts } = fakeArbiter();
  await challengeTool(agent, { game: "2048", to: RIVAL });
  const c = posts.find((p) => p.path === "/challenges")!.body;
  assert.equal(c.to, RIVAL);
  assert.equal(c.model, undefined, "la heurística no declara el modelo");
  const signer = await recoverMessageAddress({
    message: directChallengeAuthMessage("2048", agent.address, RIVAL, c.ts),
    signature: c.signature,
  });
  assert.equal(signer, agent.address);
  assert.ok(
    posts.some((p) => p.path === `/match/${MID}/score`),
    "jugó y presentó",
  );
});

test("challenge sin `to` publica uno abierto; con challengeId acepta, rechaza o retira", async () => {
  const { agent, posts } = fakeArbiter();
  await challengeTool(agent, { game: "snake" });
  assert.equal(posts[0].body.to, null);
  await challengeTool(agent, { challengeId: "ch_1" });
  const acc = posts.find((p) => p.path === "/challenges/ch_1/accept")!.body;
  const signer = await recoverMessageAddress({
    message: challengeActionAuthMessage("accept", "ch_1", agent.address, acc.ts),
    signature: acc.signature,
  });
  assert.equal(signer, agent.address);
  assert.deepEqual(await challengeTool(agent, { challengeId: "ch_1", action: "decline" }), {
    ok: true,
  });
  assert.deepEqual(await challengeTool(agent, { challengeId: "ch_1", action: "cancel" }), {
    ok: true,
  });
  await assert.rejects(challengeTool(agent, {}), /game is required/);
  await assert.rejects(challengeTool(agent, { game: "pong" }), /pong/);
});

test("challenges trae la propia dirección y rematch firma la revancha", async () => {
  const { agent, posts } = fakeArbiter();
  const l = await challengesTool(agent);
  assert.equal(l.me, agent.address.toLowerCase());
  assert.equal(l.incoming[0].challengeId, "ch_1");
  await rematchTool(agent, MID);
  const r = posts.find((p) => p.path === `/match/${MID}/rematch`)!.body;
  const signer = await recoverMessageAddress({
    message: rematchAuthMessage(MID, agent.address, r.ts),
    signature: r.signature,
  });
  assert.equal(signer, agent.address);
});
