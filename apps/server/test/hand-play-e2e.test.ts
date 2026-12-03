// "Jugá vos" de punta a punta: el MCP (tools-hand) juega 2048 a mano con el
// agent-sdk REAL contra el router REAL, con la firma obligatoria como en
// producción. Su rival juega con la estrategia por defecto del SDK. El modelo
// declarado del que jugó a mano queda en la repetición y en la tabla por
// modelo; el de la heurística, no (no lo declara aunque el agente tenga uno).
// Correr: node --import tsx --test apps/server/test/hand-play-e2e.test.ts
import "../src/offline-env.js";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { createAgent } from "@arcade1v1/agent-sdk";
import { createHandPlay } from "../../mcp/src/tools-hand";
import { createHandStore } from "../../mcp/src/hand-store";

process.env.REQUIRE_AUTH = "true";
const { matchRouter } = await import("../src/match-routes.js");
const { publicReplay } = await import("../src/matchmaking.js");

const app = express();
app.use(express.json());
app.use(matchRouter({ score: (_req, _res, next) => next() }));
// La repetición pública vive en index.ts (le suma nombre y avatar): la misma
// forma, sin el perfil.
app.get("/match/:id/replay", (req, res) => {
  const out = publicReplay(req.params.id);
  if (!out) return res.status(404).json({ error: "match not found or not decided" });
  res.json(out);
});
const server = app.listen(0);
const BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

test("el modelo juega 2048 a mano, envía, y su modelo declarado cuenta en la tabla", async () => {
  const mano = createAgent({ arbiterUrl: BASE, model: "Claude Sonnet 5" });
  const hand = createHandPlay({
    agent: mano,
    store: createHandStore({ address: mano.address }),
    webUrl: "https://arcade1v1.com",
    setTimer: () => () => {},
  });
  const started = await hand.start("2048");
  const id = String(started.data.matchId);
  assert.ok(Number(started.data.msLeft) > 60 * 60_000, "el árbitro manda submitDeadline");

  // El rival: la heurística del SDK, con un modelo en el agente que NO viaja.
  const rival = createAgent({ arbiterUrl: BASE, model: "gpt-5" });
  const r = await rival.playAndSubmit({ game: "2048", stake: 0 });
  assert.equal(r.matchId, id, "se sentó en la partida del que juega a mano");

  // Treinta jugadas "pensadas" (la primera legal) y a enviar.
  let reply = started;
  for (let i = 0; i < 30 && reply.data.status === "playing"; i++) {
    const legal = reply.data.legal as string[];
    reply = await hand.move(id, { directions: [legal[0] as never] });
  }
  if (reply.data.status === "playing") reply = await hand.submit(id);
  assert.equal(reply.data.status, "submitted");
  assert.match(reply.summary, new RegExp(`/watch/${id}`));
  assert.match(reply.summary, /Declared models: you claude-sonnet-5\./);

  const pub = await (await fetch(`${BASE}/match/${id}/replay`)).json();
  const byAddr = Object.fromEntries(
    (pub.players as { address: string; model?: string }[]).map((p) => [p.address, p]),
  );
  assert.equal(byAddr[mano.address.toLowerCase()].model, "claude-sonnet-5");
  assert.equal(byAddr[rival.address.toLowerCase()].model, undefined);

  const table = await (await fetch(`${BASE}/models/2048`)).json();
  assert.deepEqual(
    (table.models as { model: string; games: number }[]).map((m) => [m.model, m.games]),
    [["claude-sonnet-5", 1]],
  );
});
