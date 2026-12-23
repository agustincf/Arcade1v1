<!-- generated-by: gsd-doc-writer -->

# Testing

Arcade1v1 is an npm workspaces monorepo. Test runners differ by area:

- **Node/TypeScript packages and apps** (`apps/mcp`, `apps/server`, `apps/web`,
  `packages/agent-sdk`, `packages/game-sdk`, `packages/strategies`) use Node's
  built-in **`node:test`** runner, executed via `tsx` (no Jest/Vitest/Mocha
  anywhere in this repo).
- **The smart contract** (`packages/contracts`) uses **Foundry** (`forge test`)
  for unit tests, plus a set of bash scripts that spin up a local `anvil`
  chain for on-chain integration/E2E checks.
- **`apps/server` selftest** is a standalone offline script
  (`src/selftest.ts`), separate from the `node:test` suite.

There is currently no Playwright (or any other browser-automation) E2E suite
in this repo. `@playwright/test` shows up only as a transitive line in
`package-lock.json`; there is no `playwright.config.*` file and no tests
importing it anywhere in the codebase.

## Running the full test suite

From the repo root:

```bash
npm test
```

This runs (`package.json` `scripts.test`):

```bash
node --import tsx --test "{packages,apps}/*/test/*.test.ts"
```

It picks up every `*.test.ts` file directly under a workspace's `test/`
directory (one level deep) across all `packages/*` and `apps/*`, and runs them
all with Node's built-in test runner.

For the full local verification pipeline (what CI also runs for the
Node/TypeScript side), use:

```bash
npm run check
```

Every code block in the docs, and every file in `apps/web/public/examples/`, also
runs, against a local arbiter it starts by itself (about a minute; the Python
example needs `pip install eth-account`, and `PYTHON` picks the interpreter):

```bash
npm run docs:examples
```

A block that is not classified in `scripts/docs-examples.mjs` makes it fail, so a
new example is either run or says why not. `-- --npm <folder>` runs them with the
packages installed there: what an outside developer gets.

This chains, in order: `typecheck` (all workspaces) → `lint` (ESLint) →
`format:check` (Prettier) → `test` (the command above) → `selftest` (the
arbiter's offline selftest, see below).

## Running tests for a single workspace

The root `test` script already covers every workspace in one pass, but you can
scope it to a single package/app by narrowing the glob:

```bash
# server only
node --import tsx --test "apps/server/test/*.test.ts"

# web only
node --import tsx --test "apps/web/test/*.test.ts"

# a single file
node --import tsx --test "apps/server/test/agents.test.ts"
```

None of the individual workspace `package.json` files (`apps/mcp`,
`apps/server`, `apps/web`, `packages/agent-sdk`, `packages/game-sdk`,
`packages/strategies`) define their own `test` script — testing is driven
entirely from the root.

## What each workspace actually has

| Workspace                 | Test files                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Runner                 |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `apps/mcp` (8)            | `config.test.ts`, `manifest.test.ts`, `play.test.ts`, `present.test.ts`, `server.test.ts`, `tools-aleph.test.ts`, `tools-paid.test.ts`, `tools.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `node:test`            |
| `apps/server` (70)        | Core 1v1: `deposit-errors-http`, `health-rules`, `seat-domain`, `agents-routes`, `agents`, `anti-espionage`, `cancel-onchain`, `challenge-routes`, `challenge`, `cola-onchain`, `config-guard`, `deposito-onchain`, `env`, `escrow-check`, `escrow-gate-matchmake`, `failed-attempts`, `firma-reintento`, `funnel-stats`, `gas-monitor`, `house-agents`, `no-presentar`, `paid-settle`, `plazos`, `profiles-routes`, `profiles`, `ratings-multi`, `reembolsos`, `rival-fantasma`, `rotar-llave`, `rules-version`, `stats`, `submit-race`, `tick-budget`. Aleph: `aleph-funding-no-escrow`, `aleph-funding`, `aleph-game`, `aleph-house`, `aleph-lobby`, `aleph-models`, `aleph-money-durability`, `aleph-playing`, `aleph-routes`, `aleph-rules-version`, `aleph-sdk-e2e`, `aleph-sign`. Live games: `live-deposit`, `live-durable`, `live-flappy`, `live-invaders`, `live-racing`, `live-routes`, `live-runner`, `live-sdk-e2e`, `live-store`, `live-views`, `live-webhook-routes`, `live-webhook-runner`. Deploy handoff and persistence: `handover-sim`, `handover`, `jobs`, `lease`, `persist-guard`, `readiness`, `redis`, `version`. BYO webhooks: `webhook-agents`, `webhook-fetch`, `webhook-model`, `webhook-routes` (all `*.test.ts`) | `node:test`            |
| `apps/web` (21)           | `agent-notice.test.ts`, `aleph-criatura.test.ts`, `aleph-escena.test.ts`, `aleph-marcado.test.ts`, `aleph-modelos.test.ts`, `aleph-secretos.test.ts`, `arbiter-timeout.test.ts`, `config-guard.test.ts`, `confirm-tx.test.ts`, `errors.test.ts`, `i18n.test.ts`, `lang-routing.test.ts`, `live.test.ts`, `result.test.ts`, `seo.test.ts`, `strict-mesa.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `node:test`            |
| `packages/agent-sdk` (16) | `agent-1v1-money.test.ts`, `agent-1v1-play.test.ts`, `agent-aleph.test.ts`, `agent.test.ts`, `aleph-client.test.ts`, `aleph-llm.test.ts`, `aleph-sign.test.ts`, `aleph-text.test.ts`, `client.test.ts`, `live-client.test.ts`, `paid1v1-config.test.ts`, `racing-llm.test.ts`, `rules-guard.test.ts`, `sign.test.ts`, `strategies.test.ts`, `tx-lock.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `node:test`            |
| `packages/game-sdk` (19)  | `aleph-azar.test.ts`, `aleph-invariants.test.ts`, `aleph-rules.test.ts`, `aleph-usdc.test.ts`, `aleph.test.ts`, `auth.test.ts`, `chain.test.ts`, `engines.test.ts`, `escrow1v1.test.ts`, `flappy-live-driver.test.ts`, `flappy-live-session.test.ts`, `flappy-live.test.ts`, `invaders-live-play.test.ts`, `invaders-live.test.ts`, `live.test.ts`, `racing-fairness.test.ts`, `racing-live-play.test.ts`, `racing-live.test.ts`, `sha256.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `node:test`            |
| `packages/strategies` (5) | `invaders-live-step.test.ts`, `live-step.test.ts`, `racing-live-step.test.ts`, `strategies-v2.test.ts`, `strategies.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `node:test`            |
| `packages/contracts`      | `Escrow1v1.t.sol` (50 tests), `Escrow1v1.preauditoria.t.sol` (29), `Escrow1v1.presupuesto.t.sol` (5), `EscrowAleph.t.sol` (63), `EscrowAleph.revision.t.sol` (26), `EscrowAleph.presupuesto.t.sol` (5), `invariant/Escrow1v1.invariant.t.sol` (4 invariants + 1 canary), `invariant/EscrowAleph.invariant.t.sol` (3 + 1 canary), `fork/Escrow1v1.fork.t.sol` (10) and `fork/EscrowAleph.fork.t.sol` (8), both need `BASE_RPC_URL`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Foundry (`forge test`) |

**No tests exist for:**

- `apps/web` beyond the ten files above — they cover pure modules (the Aleph
  creature and chat models, config, errors, i18n, routing, the live-game
  client); there are no component, hook, or page-level tests, and no
  browser/E2E automation.

There is no code coverage tool configured anywhere in the repo (no
`jest.config`, `vitest.config`, `.nycrc`, or `c8` setup), so there is no
coverage threshold to meet. (The contract is the exception: it uses Foundry's built-in
`forge coverage`, see `packages/contracts/AUDIT.md` §7.)

## Writing new tests

Test files live in each workspace's `test/` directory and follow the
`*.test.ts` naming convention. They import directly from `node:test` and
`node:assert/strict`, for example (`apps/web/test/errors.test.ts`):

```ts
import { test } from "node:test";
import assert from "node:assert/strict";

import { isSignCancelled } from "../app/lib/errors.js";

test("isSignCancelled: EIP-1193 code 4001 (user rejection)", () => {
  assert.equal(isSignCancelled({ code: 4001, message: "whatever" }), true);
});
```

Note the `.js` extension on relative imports (required because the project
compiles/runs as ESM via `tsx`) even though the source files are `.ts`.

There is no global setup file. A few workspaces keep small helpers next to
their tests, which the `*.test.ts` glob does not run on their own:
`apps/server/test/fake-upstash.ts` (an in-memory Upstash for the persistence
and handoff tests), `apps/web/test/aleph-ayuda.ts`,
`packages/agent-sdk/test/fake-rpc.ts`, and in `packages/game-sdk/test/`
`aleph-helpers.ts`, `live-fixtures.ts` and the `aleph-v1-golden.json` fixture
(rooms played under Aleph rules v1, which must keep verifying).

To add a new test to an existing workspace, drop a new `*.test.ts` file into
that workspace's `test/` directory; it will be picked up automatically by the
root `npm test` glob. No registration step is required.

## The arbiter selftest (`apps/server`)

Separate from the `node:test` suite, `apps/server` has an offline selftest
covering matchmaking, signing, scoring, ELO, and anti-cheat (replay
detection) across all six games — seeded replays for three of them (2048,
Line Stacker and Snake), and a live match of Pipe Pilot, one of Racing and one of Alien
Waves played through `liveStart`/`liveCommit` and re-verified with the
published secret:

```bash
npm run selftest --workspace apps/server
```

It runs fully offline (`src/offline-env.ts` forces this) and does not require
a database, RPC endpoint, or live network connection. This is included in
`npm run check` and run in CI.

## The contract's shell-based integration/E2E checks (`packages/contracts`)

`packages/contracts` has no `package.json` — it's a Foundry project. Unit
tests are Solidity files under `test/`: `Escrow1v1.t.sol` (50 tests) and
`EscrowAleph.t.sol` (63 tests). Both suites run against `BlacklistUSDC`
(a mock with Circle's blacklist and pause, identical to `MockUSDC` until a test
flips them) and also use `GasHungryUSDC` (an expensive-to-pay token, for the
gas behaviour of each pushed payment) and `ReentrantUSDC`.

Since the pre-audit of `Escrow1v1` (2026-10, see
`packages/contracts/AUDIT.md`) there are three more layers:

- **`Escrow1v1.preauditoria.t.sol`** (29 tests) — every pre-audit change,
  every finding it closes and every accepted risk that can be exercised, with `ProxyUSDC.sol`
  (a delegating proxy like Circle's `FiatTokenProxy`, and a token that rejects
  by burning all gas).
- **`Escrow1v1.presupuesto.t.sol`** (5 tests) — the per-payment gas budget
  is exact: with the token cold, the caller's gas is swept one unit at a time
  and the token must always receive the same gas, nearly all of `PAY_GAS`.
- **`test/invariant/`** — stateful fuzzing. A handler plays random sequences
  (players, arbiter, owner, a `ChaosUSDC` with blacklist, pause and expensive
  payees, and an attacker) and after every call the suite checks solvency,
  exact payouts, that nothing unauthorized succeeds and, at the end of each
  run, that every deposit can still get out. 256 runs × 100 calls in CI;
  `FOUNDRY_PROFILE=deep` runs 2000 × 300. A canary test fails if the handler
  stops exercising settlements, refunds, credits and tight-gas calls.
- **`test/fork/`** — against Circle's real USDC on a Base mainnet fork at a
  fixed block (skipped unless `BASE_RPC_URL` is set). Includes a canary for
  the cost of a real `transfer` against the per-payment gas budget.
- **Mutation testing** — `node packages/contracts/mutantes.mjs` plants 30
  realistic bugs one at a time and requires the suite (minus the fork tests)
  to catch every one.

`EscrowAleph` has the same layers since its review of 2026-12-21
([report](auditorias/2026-12-21-revision-escrow-aleph.md)):
`EscrowAleph.revision.t.sol` (26 tests: each fix, `test_AL0x_*`, and each attack it
withstands), `EscrowAleph.presupuesto.t.sol` (5, the exact per-payment gas budget),
`test/invariant/EscrowAleph.invariant.t.sol`, `test/fork/EscrowAleph.fork.t.sol` (8)
and `mutantes-aleph.mjs` (48 bugs; `--parte 1/3` runs one third, to split it across
processes).

```bash
cd packages/contracts
forge test -vv
FOUNDRY_PROFILE=deep forge test --match-path 'test/invariant/*'
BASE_RPC_URL=https://mainnet.base.org forge test --match-path 'test/fork/*'
node mutantes.mjs
```

Beyond the Foundry unit tests, five bash scripts in `packages/contracts/`
spin up a local `anvil` chain to exercise real cross-component paths.
All five require Foundry (`forge`, `anvil`, `cast`) installed and the
monorepo's Node dependencies installed (`npm install` at the repo root).

- **`check-deploy.sh`** — Runs the real deploy script (`script/Deploy.s.sol`)
  against a local `anvil` chain and verifies it deploys the escrow + a test
  USDC token, and that the four product stake tiers (1/2/5/10 USDC) end up
  enabled on the contract. Catches the "stake not allowed" failure mode where
  deposits would revert in production.
  ```bash
  bash packages/contracts/check-deploy.sh
  ```
- **`check-integration.sh`** — Verifies that the two EIP-712 digests the
  arbiter signs (via `viem`, in `apps/server/src/digestcheck.ts`) are
  byte-identical to the digests the deployed contract computes: the result
  (`resultDigest`, with its expiry) and the seat (`seatDigest`, with the stake
  and deadlines). If they match, the arbiter's signatures are valid for the
  contract to accept.
  ```bash
  bash packages/contracts/check-integration.sh
  ```
- **`check-payment-e2e.sh`** — Full payment path on a local `anvil` chain:
  deploys `BlacklistUSDC` + `Escrow1v1`, has both players deposit with the
  terms the arbiter signed into their seats, and confirms the arbiter decides,
  signs and **settles by itself** (`apps/server/src/onchain-e2e.ts`): the
  winner gets the prize and the platform the commission without anyone else
  sending a transaction. It also covers the winner presenting the same
  signature while the arbiter's is in flight (the arbiter's reverts mined and
  it records `"external"`, no double pay), a blacklisted winner (the prize is
  credited and delivered later with `withdrawFor`), a draw, a player who never
  deposited, and two mined-but-reverted `cancelMatch` races, which must not
  count as refunds. The arbiter signs with anvil's public account #9, fixed in
  the script; it reads no `.env`.
  ```bash
  bash packages/contracts/check-payment-e2e.sh
  ```
- **`check-payment-sdk-e2e.sh`** — An SDK agent plays a paid 1v1 table on its
  own, on a local `anvil` chain: deploys `BlacklistUSDC` + `Escrow1v1` and runs
  `apps/server/src/sdk-1v1-onchain-e2e.ts`, where each agent is a
  `createAgent({ privateKey, paid1v1 })` calling
  `playAndSubmit({ game: "racing", stake: 1 })` against the real arbiter routes
  (`matchRouter`, `liveRouter`, `/health`) over HTTP. Scenarios: one wins and is
  paid, a draw is refunded, and a blacklisted winner collects the credited
  prize with `withdraw1v1()` once it is off the list. It prints the gas of
  approve, open and join (the SDK's ETH margin comes from it).
  ```bash
  bash packages/contracts/check-payment-sdk-e2e.sh
  ```
- **`check-aleph-deploy.sh`** — Runs the real Aleph deploy script
  (`script/DeployAleph.s.sol`) against a local `anvil` chain and verifies the
  2 USDC table ends up enabled on the deployed `EscrowAleph`. Catches the same
  "stake not allowed" failure mode as `check-deploy.sh`, for the Aleph
  contract.
  ```bash
  bash packages/contracts/check-aleph-deploy.sh
  ```
- **`check-mainnet-deploy.sh [--aleph]`** — Rehearses the mainnet deploy of
  `Escrow1v1` (or `EscrowAleph`) on a Base mainnet fork with Circle's real USDC:
  the installer's checks, the deploy, the read-back, the Safe accepting
  ownership, and then real games on that contract with the arbiter on chain
  `8453`. Needs a Base RPC (`BASE_RPC_URL`, the public one by default); each one
  uses its own port, so both can run at once.
  ```bash
  bash packages/contracts/check-mainnet-deploy.sh --aleph
  ```
- **`check-aleph-e2e.sh`** — Full Aleph money-table path on a local `anvil`
  chain with the real arbiter: deploys `BlacklistUSDC` + `EscrowAleph`, has 4
  wallets deposit and play a room end to end, and confirms the signed payout
  table pays everyone in one transaction (commission plus rounding dust to the
  platform, escrow left at zero, and no seat left with a USDC allowance to the
  escrow: the SDK approves exactly one stake), with the fee raised while the room
  is funded, which must not change what that room pays; then repeats with an incomplete
  funding that the arbiter cancels and confirms only the depositors are
  refunded; a seat presents the table before the arbiter's `settle` (mined
  reverted, not taken as a payment); a seat is blacklisted before settlement,
  the other three are paid, its share stays credited, `alephWithdraw` fails
  while it is blacklisted and collects once it is not; and a deposit with
  another seat's `open` still pending.
  ```bash
  bash packages/contracts/check-aleph-e2e.sh
  ```

Each script manages its own `anvil` process (kills any stray instance first,
starts a fresh one, tears it down on exit) — they are not part of the
`node:test` suite and are not picked up by `npm test`.

## Testing the wallet QR flow (WalletConnect) without a phone

`scripts/wc-billetera-prueba.mjs` is a throwaway wallet that connects to the web
through the same WalletConnect QR that MetaMask Mobile scans, and logs every
request it gets (the matchmaking signature, network switches, transactions). It
signs messages with an ephemeral key and rejects transactions. When it accepts
a network switch to a network that was not in the session, it adds it (with its
account) and announces the change, like a real wallet. Open the web (local or
`arcade1v1.com`), pick WalletConnect → the official modal → "Copy link", and
pass that `wc:…` URI:

```bash
node scripts/wc-billetera-prueba.mjs "wc:…@2?relay-protocol=irn&symKey=…"
```

Environment flags simulate the failures a phone produces: `NO_RESPONDER=1`
(never answers the signature, like an expired phone session), `CADENA=eip155:1`
(connects only on that network), `RECHAZAR_RED=1` (refuses network switches)
`PASAR_A=eip155:1` (switches to that network 8 s after connecting),
`NO_RESPONDER_RED=1` (with `CADENA`: does not allow adding networks and fails
the network switch the web asks for while connecting, so the connection lands
on the other network; later switches are never answered, like a phone the
request never reaches; `NO_RESPONDER_RED=todos` does not answer even the first
one, which used to leave the connection hanging) and `NO_RESPONDER_TX=1` (never answers transactions,
like the approve or the deposit). It is a manual tool, not part of `npm test`.

By default it behaves like a wallet without batches: it rejects
`wallet_getCapabilities` and `wallet_sendCalls` (EIP-5792) with `4200`, so the
paid-table deposit falls back to two steps (approve, then deposit).
`LOTES_RPC=http://127.0.0.1:8545` makes it a smart account instead: it funds
its key on that **local** chain (1 ETH and 10 test USDC; it refuses any URL
that is not localhost), declares atomic batches and executes `wallet_sendCalls`
there, so the deposit goes out as one request. Point the web and a local
arbiter at an `anvil --fork-url https://sepolia.base.org --chain-id 84532` copy
with a local `Escrow1v1` whose arbiter is a key you hold.

Keep in mind that a WalletConnect wallet answers requests **one at a time**:
until it answers one, the next one does not reach it. A request the test
wallet leaves unanswered (`NO_RESPONDER`, `NO_RESPONDER_TX`) blocks the ones
after it, as it would on a phone.

## CI integration

Defined in `.github/workflows/ci.yml`, triggered on push to `main` and on
every pull request. Three jobs (the third is not required for merging):

- **`web-and-server`** — Node 24, `npm ci`, then `npm run check` (typecheck +
  lint + format check + `node:test` suite + arbiter selftest), then the
  production build of the web (`npm run build --workspace apps/web`).
- **`contracts`** — checks out pinned versions of `forge-std` (v1.16.1) and
  OpenZeppelin (v5.6.1), installs Foundry pinned to **v1.8.3** (the e2e
  scripts depend on anvil's gas estimation and mempool ordering, so a new
  release is adopted through a PR), runs `forge test -vv` in
  `packages/contracts`, then (with Node 24 + `npm ci`) runs
  `check-integration.sh`, `check-payment-e2e.sh`, `check-payment-sdk-e2e.sh`,
  `check-deploy.sh`,
  `check-aleph-deploy.sh`, and `check-aleph-e2e.sh` in sequence. No script
  reads a key from a `.env` or a GitHub secret: the arbiter signs with public
  `anvil` accounts fixed in each script (no real funds involved).
- **`contracts-fork`** — the `test/fork/` suite against the real USDC on a
  Base mainnet fork (`BASE_RPC_URL=https://mainnet.base.org`). A separate job,
  **not required** for merging: it depends on a public node.
