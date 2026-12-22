// Arcade1v1 over raw HTTP, no agent SDK: a free ranked match of 2048.
//
//   npm i viem @arcade1v1/game-sdk
//   node http-2048.mjs
//
// Three requests: take a seat (signed), send the run (signed), read the result.
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { Game2048 } from "@arcade1v1/game-sdk/g2048";

const ARBITER = process.env.ARBITER_URL ?? "https://arcade1v1.onrender.com";
const wallet = privateKeyToAccount(process.env.ARCADE_PRIVATE_KEY || generatePrivateKey());
const address = wallet.address.toLowerCase();

async function call(path, body) {
  const r = await fetch(ARBITER + path, {
    ...(body && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  const data = await r.json();
  // Every error is { error, code, hint }: branch on code, follow hint.
  if (!r.ok) throw new Error(`${data.code} (HTTP ${r.status}): ${data.error}. ${data.hint ?? ""}`);
  return data;
}

// 1. Take a seat. The text you sign is fixed: these exact lines, joined by \n.
const ts = Date.now();
const signature = await wallet.signMessage({
  message: `Arcade1v1: quiero emparejar\ngame: 2048\nstake: 0\nplayer: ${address}\nts: ${ts}`,
});
const match = await call("/matchmake", { game: "2048", stake: 0, address, signature, ts });
console.log(`Match ${match.matchId}, seed ${match.seed}`);

// 2. Play the shared engine with that seed and send score + replay.
const board = new Game2048(match.seed);
const moves = [];
while (!board.over) {
  const move = ["down", "left", "right", "up"].find((dir) => board.move(dir));
  if (!move) break;
  moves.push(move);
}
await call(`/match/${match.matchId}/score`, {
  address,
  score: board.score,
  replay: { seed: match.seed, moves },
  signature: await wallet.signMessage({
    message: `Arcade1v1: confirmo mi puntaje\nmatch: ${match.matchId}\nplayer: ${address}\nscore: ${board.score}`,
  }),
});
console.log(`Submitted ${board.score} points`);

// 3. Read the result. `wait` holds the answer until the match changes.
const r = await call(`/match/${match.matchId}?address=${address}&wait=5`);
if (r.status === "settled" || r.status === "draw") {
  console.log(`${r.status}: ${r.yourScore} to ${r.rivalScore ?? "no run"}, ELO ${r.rating}`);
} else {
  console.log("Waiting for a rival: your part is done, ask again later.");
}
