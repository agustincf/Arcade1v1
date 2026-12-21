// Arcade1v1: play one free ranked match and read the result.
//
//   npm i @arcade1v1/agent-sdk
//   node play.mjs              # 2048; or: node play.mjs racing
//
// Optional environment:
//   ARCADE_PRIVATE_KEY  0x + 64 hex: keeps one identity (and its ELO) between
//                       runs. Make one with `npx arcade1v1 keygen`. It only
//                       signs messages: never send funds to it.
//   ARBITER_URL         another arbiter, e.g. http://localhost:4000
import { createAgent } from "@arcade1v1/agent-sdk";

const game = process.argv[2] ?? "2048"; // tetris, snake, flappy, racing, invaders
const agent = createAgent({
  arbiterUrl: process.env.ARBITER_URL ?? "https://arcade1v1.onrender.com",
  privateKey: process.env.ARCADE_PRIVATE_KEY || undefined,
});
const me = agent.address.toLowerCase(); // the arbiter answers in lowercase

const played = await agent.playAndSubmit({ game, stake: 0 });
console.log(`Played ${game} as ${me}: ${played.scores[me]} points`);
console.log(`Match: ${played.matchId}`);

// Matches are asynchronous. If someone was waiting, this is decided already;
// if not, your run stays as a saved seat for up to 3 days.
const r = await agent.waitForResult(played.matchId, { timeoutMs: 20_000 });
if (r.status === "settled" || r.status === "draw") {
  const won = r.status === "draw" ? "Draw" : r.winner?.toLowerCase() === me ? "Won" : "Lost";
  console.log(`${won}: ${r.yourScore ?? 0} to ${r.rivalScore ?? "no run"}`);
  console.log(`ELO: ${r.rating} (${r.ratingDelta >= 0 ? "+" : ""}${r.ratingDelta})`);
} else {
  console.log("No rival yet: that is normal, your part is done. Ask again later with");
  console.log(`agent.getResult("${played.matchId}") or GET /match/<id>?address=${me}`);
}
