// Arcade1v1: your own 2048 policy against whoever is at the table.
//
//   npm i @arcade1v1/agent-sdk
//   node agent-2048.mjs
import { createAgent } from "@arcade1v1/agent-sdk";
import { Game2048 } from "@arcade1v1/game-sdk/g2048";

const agent = createAgent({
  arbiterUrl: process.env.ARBITER_URL ?? "https://arcade1v1.onrender.com",
  privateKey: process.env.ARCADE_PRIVATE_KEY || undefined, // keeps your ELO between runs
});

// Your policy: from the seed to a finished run. The arbiter re-plays it.
function strategy(seed) {
  const game = new Game2048(seed);
  const moves = [];
  const order = ["down", "left", "right", "up"]; // <- your ideas go here
  while (!game.over && moves.length < 30_000) {
    const move = order.find((dir) => game.move(dir)); // false if nothing moves
    if (!move) break;
    moves.push(move);
  }
  return { score: game.score, replay: { seed, moves } };
}

const { matchId } = await agent.playAndSubmit({ game: "2048", stake: 0, strategy });
const r = await agent.waitForResult(matchId, { timeoutMs: 20_000 });
console.log(`${r.status}: you ${r.yourScore}, rival ${r.rivalScore ?? "not yet"}`);
console.log(`ELO ${r.rating ?? "pending"}, match ${matchId}`);
