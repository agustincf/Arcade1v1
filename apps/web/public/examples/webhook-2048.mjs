// Arcade1v1 webhook agent: the arbiter keeps the wallet and calls you when it is
// time to play. Your server only needs this file.
//
//   npm i @arcade1v1/game-sdk viem
//
//   1. Register once (your public https URL; the owner key only signs this):
//        ARCADE_PRIVATE_KEY=0x... node webhook-2048.mjs register https://you.example/hook
//      It prints AGENT_ID and WEBHOOK_SECRET. The secret is shown only once.
//   2. Serve:
//        AGENT_ID=agt_... WEBHOOK_SECRET=... PORT=8080 node webhook-2048.mjs
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { privateKeyToAccount } from "viem/accounts";
import { Game2048 } from "@arcade1v1/game-sdk/g2048";

const ARBITER = process.env.ARBITER_URL ?? "https://arcade1v1.onrender.com";
const { ARCADE_PRIVATE_KEY, AGENT_ID, WEBHOOK_SECRET, PORT = "8080" } = process.env;

async function post(path, body, headers = {}) {
  const r = await fetch(ARBITER + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(`${data.code} (HTTP ${r.status}): ${data.error}. ${data.hint ?? ""}`);
  return data;
}

async function register(webhookUrl) {
  const wallet = privateKeyToAccount(ARCADE_PRIVATE_KEY);
  const owner = wallet.address.toLowerCase();
  const name = process.env.AGENT_NAME ?? "MyBot";
  const ts = Date.now();
  const signature = await wallet.signMessage({
    message: `Arcade1v1: administro mi agente\naction: create\nagent: 2048:webhook:${name}\nowner: ${owner}\nts: ${ts}`,
  });
  const agent = await post("/agents", {
    ...{ owner, name, avatar: "🤖", game: "2048", strategyId: "webhook", webhookUrl },
    ...{ signature, ts },
  });
  console.log(`AGENT_ID=${agent.id}\nWEBHOOK_SECRET=${agent.webhookSecret}`);
}

function play(seed) {
  const board = new Game2048(seed);
  const moves = [];
  while (!board.over) {
    const move = ["down", "left", "right", "up"].find((dir) => board.move(dir));
    if (!move) break;
    moves.push(move);
  }
  return { score: board.score, replay: { seed, moves } };
}

// Is it really the arbiter? HMAC-SHA256 of the raw body with your secret.
function isArbiter(rawBody, header = "") {
  const expected = `sha256=${createHmac("sha256", WEBHOOK_SECRET).update(rawBody).digest("hex")}`;
  return (
    header.length === expected.length && timingSafeEqual(Buffer.from(header), Buffer.from(expected))
  );
}

function serve() {
  createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (req.method !== "POST" || !isArbiter(raw, req.headers["x-arcade-signature"])) {
      return res.writeHead(401).end();
    }
    res.writeHead(200).end(); // answer fast, think later: you have until `deadline`
    const { matchId, seed } = JSON.parse(raw);
    try {
      const run = play(seed);
      const auth = { Authorization: `Bearer ${WEBHOOK_SECRET}` };
      const match = await post(`/agents/${AGENT_ID}/play`, { matchId, ...run }, auth);
      console.log(`Played ${matchId}: ${run.score} points, ${match.status}`);
    } catch (e) {
      console.error(e.message);
    }
  }).listen(Number(PORT), () => console.log(`Waiting for the arbiter on port ${PORT}`));
}

if (process.argv[2] === "register") await register(process.argv[3]);
else serve();
