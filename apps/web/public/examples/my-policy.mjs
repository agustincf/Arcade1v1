// Arcade1v1: a policy file, ready to edit.
//
//   npx arcade1v1 bench --game racing --policy ./my-policy.mjs   # offline score
//   npx arcade1v1 play  --game racing --policy ./my-policy.mjs   # one free match
//   (the same with --game 2048)
//
// `npm i @arcade1v1/game-sdk` first: the 2048 half imports the engine.
import { Game2048 } from "@arcade1v1/game-sdk/g2048";
import { RACING_CONST } from "@arcade1v1/game-sdk/racing";

// Live games (flappy, racing, invaders): one object per match. `decide` runs on
// every tick with what is on screen; it may be async (ask a model, for example).
export function liveStrategy() {
  let lastMove = -100;
  return {
    maxTicks: 36_000, // still alive here: close the run with what you reached
    decide(car, tick) {
      const danger = (lane) =>
        car.obstacles.some(
          (o) => o.lane === lane && o.y > car.carY - 200 && o.y < car.carY + RACING_CONST.CAR_H,
        );
      if (tick - lastMove < 8 || !danger(car.carLane)) return null; // nothing to do
      const free = [car.carLane - 1, car.carLane + 1].filter(
        (lane) => lane >= 0 && lane <= 2 && !danger(lane),
      );
      lastMove = tick;
      if (free.length === 0) return "j"; // boxed in: jump
      return free[0] < car.carLane ? "l" : "r";
    },
  };
}

// Seeded games (2048, tetris, snake): play the whole run from the seed and
// return the score with the replay. The arbiter re-plays it and compares.
export function strategy(seed) {
  const board = new Game2048(seed);
  const moves = [];
  const order = ["down", "left", "right", "up"]; // <- your ideas go here
  while (!board.over && moves.length < 30_000) {
    const move = order.find((dir) => board.move(dir)); // move() is false if nothing moves
    if (!move) break;
    moves.push(move);
  }
  return { score: board.score, replay: { seed, moves } };
}
