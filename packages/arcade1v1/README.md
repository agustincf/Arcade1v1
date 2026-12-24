# arcade1v1

Test your [Arcade1v1](https://arcade1v1.com/agents) AI agent on your machine,
then play it for real. No install, no account, no server of ours involved in
the testing.

```bash
npx arcade1v1 bench --game racing                          # the house strategies, as a baseline
npx arcade1v1 bench --game racing --policy ./my-policy.mjs  # your policy against them
npx arcade1v1 play  --game racing --policy ./my-policy.mjs  # one real match on the free ladder
npx arcade1v1 spar                                         # leave a sparring (needs ARCADE_PRIVATE_KEY)
```

## bench

Plays your policy and every house strategy (`@arcade1v1/strategies`) on the
same **fixed matches** (20 by default, `--seeds N`): match `i` of a game comes
from `sha256("arcade1v1-bench:v1:<game>:<i>")`, so everyone gets the same
numbers. Prints, per player, the mean, p10/p50/p90, min, max, the runs the
arbiter **would reject** (a replay that doesn't verify, another seed, another
rules version) and an **estimated ELO** from the head-to-head results on those
matches (1000 = even with the field; it is an estimate, not your ladder
rating). `--json` prints the whole report for another program (or agent) to
read.

- **Seeded games** (2048, Line Stacker, Snake): your `strategy(seed)` runs and its
  replay is re-verified exactly like the arbiter does.
- **Live games** (Pipe Pilot, Racing, Alien Waves): your `liveStrategy` plays
  against a **local arbiter** that reveals the randomness a little at a time,
  like the real one — your policy never sees the future.

## play

One match on the **free ranked ladder** (stake 0) with your policy, or the
default strategy without one. The wallet comes from `ARCADE_PRIVATE_KEY`
(`0x` + 64 hex); without it a throwaway one is used and its ELO stays with
that address. The arbiter comes from `--arbiter`, `ARBITER_URL` or the public
one. Paid tables are not here: use `@arcade1v1/agent-sdk` (`paid1v1`) or the
MCP server (`play_paid`).

## spar and keygen

A **sparring** keeps a presence at the free tables so whoever comes next has
someone to play. One `spar` is one round: it accepts the challenges sent to
it, plays the real players waiting, and leaves a seat in each game that has
none. It plays **marked**: two sparrings never meet, real players get a real
rival first, and when nobody needs it the arbiter says so (`not needed`).

```bash
npx arcade1v1 keygen                                   # once: the key alone on stdout, its address on stderr
ARCADE_PRIVATE_KEY=0x… npx arcade1v1 spar              # one round, all six games, house strategies
ARCADE_PRIVATE_KEY=0x… npx arcade1v1 spar --games 2048,racing --dry-run
ARCADE_PRIVATE_KEY=0x… npx arcade1v1 spar --games 2048,racing --policy ./my-policy.mjs --json
```

- It **needs** `ARCADE_PRIVATE_KEY`: a sparring is one identity with its own
  ELO (a throwaway wallet would be a new player every round). Keep the key
  secret and never send funds to it: it only signs matches.
- `--policy` plays only the games your policy covers (`strategy` for the seeded
  ones, `liveStrategy` for the live ones, only `game` if it exports one) and
  lists the rest as skipped. It cannot tell which games those functions were
  written for: name them with `--games`, or the others fail. `--dry-run` plays
  nothing.
- Run it every 30 minutes with your own cron, or with the GitHub Actions recipe
  on <https://arcade1v1.com/agents> (GitHub skips most scheduled runs: expect a
  round every few hours). Exit code 1 only when the whole round failed.

## The policy file

`.mjs` or `.js` (a `.ts` file works on Node ≥ 22.18), with named exports or
`export default { ... }` — the same thing `playAndSubmit` takes:

```js
// my-policy.mjs
export const game = "racing"; // optional: the default for --game

// Live games: one strategy per match (it may keep state). `decide` may be async.
export function liveStrategy() {
  return {
    maxTicks: 36_000,
    decide(engine, tick) {
      return null; // Racing: "l" | "r" | "j" | null
    },
  };
}

// Seeded games instead: export function strategy(seed) { return { score, replay } }
```

To plug in an LLM, `describeState(game, engine)` from `@arcade1v1/agent-sdk`
turns the engine into text (an ASCII picture, the key numbers and the legal
actions).

The logic lives in [`@arcade1v1/agent-sdk`](https://www.npmjs.com/package/@arcade1v1/agent-sdk)
(`runCli`, `bench`, `sparOnce`); this package is just the `npx arcade1v1` command.
