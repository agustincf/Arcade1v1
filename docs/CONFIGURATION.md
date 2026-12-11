<!-- generated-by: gsd-doc-writer -->

# Configuration

Arcade1v1 is an npm workspaces monorepo with three pieces that are configured
independently, each via its own env file:

| Piece                                 | Env file (copy to)                                         | Loaded by                                                                 |
| ------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------- |
| `apps/web` (Next.js frontend)         | `apps/web/.env.local.example` → `.env.local`               | Next.js (build-time inline for `NEXT_PUBLIC_*`, server-only for the rest) |
| `apps/server` (the "arbiter" backend) | `apps/server/.env.example` → `.env`                        | `dotenv/config`, loaded at the top of `src/index.ts`                      |
| `packages/contracts` (testnet deploy) | `packages/contracts/.env.example` → `.env`                 | `deploy-base-sepolia.sh` (Foundry)                                        |
| `packages/contracts` (mainnet deploy) | `packages/contracts/.env.mainnet.example` → `.env.mainnet` | `deploy-base-mainnet.sh` → `deploy-mainnet.ts` (MetaMask signing)         |

None of these `.env*` files are committed — only the `.example` templates are.

---

## apps/server (the arbiter)

Source: `apps/server/.env.example`, cross-checked against `process.env.*` reads
in `apps/server/src/*.ts`.

### Core / required in production

| Variable              | Required                                                                                                         | Default                                                                                                                            | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ARBITER_PRIVATE_KEY` | **Required in production if either escrow is active** (see fail-fast guard below)                                | none                                                                                                                               | Private key of the arbiter wallet that signs seats and match results (EIP-712) and pays gas for on-chain settlements (the arbiter settles decided paid 1v1 matches itself since `Escrow1v1` v2) and refunds/cancellations. Generate with `cast wallet new`. To rotate it, follow [ROTAR-LLAVE-ARBITRO.md](ROTAR-LLAVE-ARBITRO.md). Read in `src/sign.ts`, `src/onchain.ts`, `src/demo-live.ts`.                                                                                                     |
| `CHAIN_ID`            | **Required in production if either escrow is active**                                                            | `84532` (Base Sepolia)                                                                                                             | Chain ID used in the EIP-712 signing domain (`src/sign.ts`) and by `src/onchain.ts`. Local anvil = `31337`. Must match the deployed contract's chain or signatures become invalid for payouts.                                                                                                                                                                                                                                                                                                      |
| `ESCROW_ADDRESS`      | Optional, but its presence/non-zero value determines whether the server is considered "on-chain" (escrow active) | `0x0000...0000` (unset)                                                                                                            | Address of the deployed escrow contract. Read in `src/sign.ts`, `src/onchain.ts`, `src/demo-live.ts`, and used by `config-guard.ts` / `gas-monitor.ts` to decide whether production-only checks apply.                                                                                                                                                                                                                                                                                              |
| `REQUIRE_AUTH`        | Optional                                                                                                         | Effectively `true` in production, `false` in dev                                                                                   | Whether score submissions and matchmaking require the player's wallet signature. `true` forces it in any environment; `false` disables it explicitly (not recommended with real money); unset means "required when `NODE_ENV=production`". With an escrow configured (`ESCROW_ADDRESS` or `ALEPH_ESCROW_ADDRESS`) the arbiter refuses to start unless it is required, in any environment. Policy in `src/config-guard.ts` (`authRequiredFor`), exported by `src/matchmaking.ts` as `AUTH_REQUIRED`. |
| `ALLOWED_ORIGIN`      | **Required in production if either escrow is active**                                                            | `*` (open CORS)                                                                                                                    | Comma-separated list of allowed CORS origins (e.g. your domain + the Vercel preview domain during a transition). Read in `src/index.ts`.                                                                                                                                                                                                                                                                                                                                                            |
| `RPC_URL`             | **Required in production if either escrow is active**                                                            | none (`onchain.ts`/`onchain-e2e.ts` fall back to `http://localhost:8545`; `demo-live.ts` falls back to `https://sepolia.base.org`) | RPC endpoint used by the arbiter to settle decided paid matches on-chain and to cancel/refund draws and expired matches, and by the gas monitor to check its own balance. Should be a dedicated provider (Alchemy/QuickNode), not a public endpoint, once real money is involved.                                                                                                                                                                                                                   |
| `NODE_ENV`            | Optional (set by the hosting platform, e.g. Render)                                                              | none                                                                                                                               | Standard Node environment flag. `production` gates: enabling `REQUIRE_AUTH` by default, disabling the `/match/:id/bot` test endpoint, defaulting `TRUST_PROXY` to `1`, and enabling the fail-fast config guard and gas monitor default. Read across `src/index.ts`, `src/matchmaking.ts`, `src/config-guard.ts`, `src/gas-monitor.ts`.                                                                                                                                                              |
| `PORT`                | Optional                                                                                                         | `4000`                                                                                                                             | HTTP port the arbiter listens on. Read in `src/index.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                           |

### Fail-fast production config guard

`apps/server/src/config-guard.ts` exports `productionConfigErrors()`, called at
the top of `src/index.ts` before the Express app is created. It only acts when
`NODE_ENV=production`, and treats the 1v1 escrow (`ESCROW_ADDRESS`) and
Aleph's escrow (`ALEPH_ESCROW_ADDRESS`) as two independent contracts that can
each put real money in play.

Four checks are Aleph-specific and fire regardless of the 1v1 escrow:

- `ALEPH_STAKES` lists a stake `> 0` (a money table) but `ALEPH_ESCROW_ADDRESS`
  is unset/zero — without it every money table would be rejected one seat at a
  time (`joinAleph`) instead of the server refusing to start.
- `ALEPH_ESCROW_ADDRESS` is set but is not a well-formed `0x` + 40 hex address
  — passes and the payout table would not verify against the real contract.
- `ALEPH_STAKES` lists a stake `> 0` and Aleph's network (`ALEPH_CHAIN_ID`, or
  `CHAIN_ID` if unset) is Base mainnet (`8453`) — `EscrowAleph` is not audited
  and mainnet launches with the 1v1 only; or Aleph runs on a different network
  than the 1v1 without its own `ALEPH_RPC_URL`.
- `ALEPH_STAKES` lists a stake `> 0` but persistence is not on the Redis
  backend (see [Persistence](#persistence-redis-vs-local-file)) — on an
  ephemeral-disk host the local file is wiped on every deploy, and with it the
  rooms still in `funding` (their deposits stay locked in the contract until
  each seat calls `refundUnfunded` itself) and the settled rooms whose signed
  payout table has not reached the chain yet (a paid-for game voided, refundable
  only by `refundExpired` hours later).

If **either** escrow is active (a non-zero `ESCROW_ADDRESS` or
`ALEPH_ESCROW_ADDRESS` — they share the arbiter's wallet, chain and CORS
config), the server also refuses to start (`process.exit(1)`) unless all of
the following are set:

- `ESCROW_ADDRESS` itself well-formed, when the 1v1 escrow is the active one.
- `CHAIN_ID` — otherwise the EIP-712 domain silently falls back to testnet
  (`84532`) and signatures would not validate on mainnet.
- `ARBITER_PRIVATE_KEY` — otherwise the arbiter cannot sign results at all.
- `ALLOWED_ORIGIN` — otherwise CORS would default to `*` (wide open).
- `RPC_URL` — otherwise the arbiter cannot cancel/refund draws or expired
  matches (1v1), or funding rooms (Aleph), on-chain.

With neither escrow active (both unset/zero — e.g. a pure off-chain demo),
none of the shared checks apply and the server starts normally regardless of
`NODE_ENV`; only the two `ALEPH_STAKES`-driven checks above (no Aleph escrow,
no Redis) can still fire.

### Reverse proxy / CORS / rate limiting

| Variable           | Required | Default                                    | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------ | -------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TRUST_PROXY`      | Optional | `1` in production, unset (disabled) in dev | Controls Express's `trust proxy` setting so `req.ip` reflects the real client IP behind a reverse proxy (Render, etc.) instead of the proxy's IP — otherwise rate limiting would group every client under one IP. Parsed by `parseTrustProxy()` in `config-guard.ts`: a bare integer = number of hops, `"true"`/`"false"` = always/never trust, a string containing `.`/`:` = a literal IP or CIDR subnet. An unrecognized value is ignored (safe default kept). |
| `RL_MAX`           | Optional | `120`                                      | Global rate limit: max requests per IP per 10-second window, any route. Read in `src/index.ts`.                                                                                                                                                                                                                                                                                                                                                                  |
| `RL_MAX_EXPENSIVE` | Optional | `12`                                       | Stricter rate limit (same 10s window) applied only to CPU-expensive endpoints (score verification re-simulates the whole replay; agent create/manage recovers a signature). Read in `src/index.ts`.                                                                                                                                                                                                                                                              |
| `RL_MAX_LIVE`      | Optional | `60`                                       | Rate limit (same 10s window) for live-game commits: `POST /match/:id/live/commit` and `POST /agents/:id/live/commit`. A live match commits about once per pipe, so the strict limit is too tight with several players behind one IP. `live/start` stays on `RL_MAX_EXPENSIVE`. Read in `src/index.ts`.                                                                                                                                                           |
| `ENABLE_TEST_BOT`  | Optional | `false`                                    | When `NODE_ENV=production`, the `/match/:id/bot` test endpoint (completes a match against a practice bot) is disabled unless this is explicitly set to `"true"`. Read in `src/index.ts`.                                                                                                                                                                                                                                                                         |

Not configurable: request bodies are JSON up to 256 kB (`TOPE_DEL_CUERPO` in
`src/cuerpo-json.ts`) and are **never decompressed** — a request with
`Content-Encoding` gets `415`. No client compresses what it sends, and
decompressing a stranger's input was twice the way to crash the process with a
single request (a Brotli bug in Node, then one in `body-parser`).

### Matchmaking / economics

| Variable                 | Required | Default                | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------ | -------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FEE_BPS`                | Optional | `1500` (15%)           | Platform fee in basis points, used only to compute the net P&L reported to players (`GET /match/:id`). Must match the fee configured on the deployed contract: the arbiter checks it against `feeBps()` on start and every minute, and closes the paid 1v1 tables while they differ (`src/escrow-check.ts`). Read in `src/matchmaking.ts`.                                                                                                                                                           |
| `STAKES_ALLOWED`         | Optional | `1,2,5,10`             | Comma-separated list of stake amounts (in USDC) the arbiter accepts for matchmaking. Must match the contract's `allowedStake` table: the arbiter checks each one and keeps closed any stake the contract does not allow (`src/escrow-check.ts`). Set it **empty** (`STAKES_ALLOWED=`) to close every paid 1v1 table and keep only the free ladder: the quick brake, no transaction needed (used by `docs/REDEPLOY-contratos-v2.md`). Read in `src/matchmaking.ts`.                                   |
| `PAID_MAX_AT_STAKE_USDC` | Optional | `200`                  | Cap on the USDC at stake at once in paid 1v1 tables. Each paid match not yet closed on chain counts for its whole pot (2 × stake); while the total plus a new table's pot would pass the cap, that table is not opened (`PAID_TABLES_FULL`), but sitting where someone is already waiting is never blocked. `0` = no cap, refused on Base mainnet (8453); a cap below the biggest table's pot is refused too (`src/config-guard.ts`). Shown in `/health` as `paidCap`. Read in `src/matchmaking.ts`. |
| `SUBMIT_WINDOW_MS`       | Optional | `7200000` (2 hours)    | Submission window for a score after a match starts, aligned with the on-chain `playDeadline`. Past this window, submissions are rejected (also stops unlimited offline practice against a known seed). Must not exceed 2 days (`Escrow1v1.MAX_MATCH_DURATION`): with an escrow on, the production config guard refuses to start above it, because every deposit would revert. Read in `src/matchmaking.ts`.                                                                                          |
| `CHALLENGE_TTL_MS`       | Optional | `1800000` (30 minutes) | How long a direct challenge to a hosted agent stays open before it expires unaccepted. Read in `src/matchmaking.ts` (exported as `CHALLENGE_TTL`).                                                                                                                                                                                                                                                                                                                                                   |
| `SEAT_TTL_MS`            | Optional | `259200000` (3 days)   | Free ladder: how long a saved seat lives, counted from when its match was created. A stake-0 wait that ran out (`WAIT_TTL`, 1 hour) after its player scored above 0 stays in the queue until then, for the next arrival to play. Read on every sweep in `src/matchmaking.ts`.                                                                                                                                                                                                                        |
| `SEATS_PER_PLAYER`       | Optional | `2`                    | Free ladder: most saved seats one player can hold per game. A run past the cap is discarded as before; a saved seat is never overwritten. Read in `src/matchmaking.ts`.                                                                                                                                                                                                                                                                                                                              |
| `SEATS_PER_GAME`         | Optional | `10`                   | Free ladder: most saved seats per game. Read in `src/matchmaking.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `SEATS_TOTAL`            | Optional | `30`                   | Free ladder: most saved seats across all games (bounds what they add to the store: each one keeps its player's replay). `0` turns saved seats off. Read in `src/matchmaking.ts`.                                                                                                                                                                                                                                                                                                                     |
| `SPARRING_PER_GAME`      | Optional | `2`                    | Free ladder: most sparring presences (a practice agent's fresh wait or saved seat) per game, across all sparrings; one per address. They never count toward the saved-seat caps above. With nobody real waiting and no room, `/matchmake` with `sparring: true` answers 409 `SPARRING_NOT_NEEDED`. Read in `src/matchmaking.ts`.                                                                                                                                                                     |

### Hosted agents

| Variable                    | Required       | Default           | Description                                                                                                                                                                      |
| --------------------------- | -------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MAX_AGENTS_PER_OWNER`      | Optional       | `3`               | Max hosted agents a single wallet can create. Read in `src/agents.ts`.                                                                                                           |
| `MAX_AGENTS_TOTAL`          | Optional       | `200`             | Global cap on hosted agents across all owners. Read in `src/agents.ts`.                                                                                                          |
| `HOUSE_WALLETS`             | Optional       | none (empty)      | Comma-separated list of wallet addresses treated as "house" agent owners — exempt from `MAX_AGENTS_PER_OWNER` (not from the global cap). Read in `src/agents.ts`.                |
| `AGENTS_ENABLED`            | Optional       | `true`            | Kill switch for the hosted-agent runner (the background loop that makes hosted agents play automatically). Set to `"false"` to disable. Read in `src/agent-runner.ts`.           |
| `AGENT_RUNNER_TICK_MS`      | Optional       | `30000` (30s)     | How often the agent runner checks for agents whose play cooldown has elapsed. Read in `src/agent-runner.ts`.                                                                     |
| `AGENT_PLAY_INTERVAL_MS`    | Optional       | `600000` (10 min) | Cooldown between plays for a single hosted agent. Read in `src/agent-runner.ts`.                                                                                                 |
| `AGENT_MAX_PLAYS_PER_TICK`  | Optional       | `4`               | Max number of agent plays processed per runner tick. Read in `src/agent-runner.ts`.                                                                                              |
| `CHALLENGE_ABANDON_MS`      | Optional       | `300000` (5 min)  | How long a hosted agent waits for a challenger to play before abandoning a direct-challenge match (anti game-denial). Read in `src/agent-runner.ts`.                             |
| `WEBHOOK_AGENTS_ENABLED`    | Optional       | `true`            | Kill switch for BYO webhook agents: `"false"` disables them. Read per call in `src/webhook-fetch.ts`.                                                                            |
| `WEBHOOK_PLAY_DEADLINE_MS`  | Optional       | `600000` (10 min) | Deadline a BYO webhook agent gets to submit (or finish its live attempt) after being notified; past it the arbiter forfeits for it. Read in `src/agent-runner.ts`.               |
| `WEBHOOK_MAX_FAILURES`      | Optional       | `3`               | Consecutive failures (unreachable webhook or forfeits) that auto-pause a BYO agent. Read in `src/agents.ts`.                                                                     |
| `WEBHOOK_NOTIFY_TIMEOUT_MS` | Optional       | `10000` (10 s)    | Timeout of the outgoing POST to a BYO agent's webhook. Read in `src/webhook-fetch.ts`.                                                                                           |
| `WEBHOOK_ALLOW_PRIVATE`     | Dev/tests only | `false`           | `"true"` allows `http` and private hosts as webhook URLs (local E2E against `127.0.0.1`). Never in production: it turns off the anti-SSRF guard. Read in `src/webhook-fetch.ts`. |

### Aleph (multi-agent rooms)

> **These knobs were called `VAULT_*` until the 2026-09-07 rename.** A
> deployment that still has the old names set gets the defaults instead, with
> no error in the log — and `ALEPH_ENABLED` defaults to **on**, so a format
> that was deliberately switched off would come back up on its own. The
> pre-deploy checklist lives in [`MIGRACION-aleph.md`](MIGRACION-aleph.md).

**None of the `ALEPH_*` knobs are present in `apps/server/.env.example`** — the
whole format runs on its defaults, so nothing has to be set to get the free
table. The money ones (`ALEPH_STAKES`, `ALEPH_ESCROW_ADDRESS`,
`ALEPH_FUNDING_MS`, `ALEPH_FUNDING_GRACE_MS`, `ALEPH_PLAY_WINDOW_MS`,
`ALEPH_PAYOUT_TTL_MS`) must be set manually when enabling a money table,
together with the two Upstash variables the fail-fast guard then requires.
`ALEPH_ESCROW_ADDRESS` must point at an `EscrowAleph` **v2** (payout table with
an expiry, EIP-712 domain version `"2"`): against a v1 contract every deposit
and every settle reverts (see `docs/REDEPLOY-contratos-v2.md`).

| Variable                   | Required                                                               | Default             | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------- | ---------------------------------------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ALEPH_ENABLED`            | Optional                                                               | `true`              | Kill switch for the multi-agent rooms: `"false"` rejects new seats and dissolves lobbies when their time runs out (no new room ever starts), while rooms already in progress keep closing phases until they settle. Read per call in `src/aleph.ts`.                                                                                                                                                                                                                                                                                                                                                  |
| `ALEPH_MIN_SEATS`          | Optional                                                               | `4`                 | Minimum seats for a lobby to start when its time runs out. Clamped to `[4, 8]` (the engine's rules). Read in `src/aleph.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `ALEPH_MAX_SEATS`          | Optional                                                               | `8`                 | Seats that start a room immediately. Clamped to `[ALEPH_MIN_SEATS, 8]`. Read in `src/aleph.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `ALEPH_LOBBY_MS`           | Optional                                                               | `600000` (10 min)   | How long a lobby waits before starting (≥ min seats) or dissolving. Read in `src/aleph.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `ALEPH_PHASE_MS`           | Optional                                                               | `120000` (2 min)    | Deadline of every phase (talk / decide). A phase also closes early when every alive seat acted. Read in `src/aleph.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `ALEPH_TICK_MS`            | Optional                                                               | `5000` (5 s)        | Ticker cadence that expires lobbies and phases even when nobody polls the room. Read in `src/aleph.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `ALEPH_MAX_ROOMS`          | Optional                                                               | `50`                | Cap on live rooms (lobby + playing) at once; beyond it, `POST /aleph/join` answers `400 room limit`. Read in `src/aleph.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `ALEPH_FINISHED_TTL_MS`    | Optional                                                               | `7776000000` (90 d) | How long settled/dissolved rooms (and their public logs) are kept before purge (the count is capped separately by `ALEPH_MAX_SETTLED_KEPT`). Read in `src/aleph.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `ALEPH_MAX_SETTLED_KEPT`   | Optional                                                               | `50`                | Cap on settled/dissolved rooms kept at once; past it the oldest (by `settledAt`) are purged even before their TTL. The store is one blob, so unbounded logs would eventually break every write. Read in `src/aleph.ts`.                                                                                                                                                                                                                                                                                                                                                                               |
| `ALEPH_HOUSE_ENABLED`      | Optional                                                               | `true`              | Kill switch for the house fill: `"false"` stops the house from taking seats, without turning Aleph off. On by default, because with 4 seats needed inside one lobby window a table almost never forms on its own. Read in `src/aleph-house.ts`.                                                                                                                                                                                                                                                                                                                                                       |
| `ALEPH_HOUSE_SEATS`        | Optional                                                               | `6`                 | How many seats the house owns (capped by the roster). A seat can only be in one live room at a time, so this decides how many tables the house can hold up at once: 6 seats and a minimum of 4 means two. Read in `src/aleph-house-seats.ts`.                                                                                                                                                                                                                                                                                                                                                         |
| `ALEPH_HOUSE_FILL_LEAD_MS` | Optional                                                               | `120000` (2 min)    | How long before a lobby closes the house steps in. It stays out while there is still real time for real agents to arrive. Read in `src/aleph-house.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `ALEPH_HOUSE_TICK_MS`      | Optional                                                               | `5000` (5 s)        | Cadence of the house sweep that fills lobbies and plays its seats. Read in `src/aleph-house.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `ALEPH_STAKES`             | Optional                                                               | `0`                 | Tables allowed, in whole USDC, comma-separated. The free table (`0`) is always allowed even if left out of the list. Any stake `> 0` needs `ALEPH_ESCROW_ADDRESS`: `POST /aleph/join` rejects that stake per call without one, and the fail-fast guard above refuses a production start outright. It also needs the Redis persistence backend, for the same fail-fast reason. The public testnet arbiter runs `0,2` (`GET /aleph/lobbies` returns `stakes: [0, 2]`). Read in `src/aleph.ts`.                                                                                                          |
| `ALEPH_ESCROW_ADDRESS`     | **Required in production if `ALEPH_STAKES` lists a stake > 0**         | none                | Address of `EscrowAleph` (the N-seat escrow; a separate contract from the 1v1 `ESCROW_ADDRESS`). Enables money tables: seat passes and the payout table are signed against it (`src/sign.ts`), deposits are read from it, and the payout table is settled on it — its fee is read from the contract at settlement, not from an env var. Reuses `RPC_URL`, `CHAIN_ID` and `ARBITER_PRIVATE_KEY` (same wallet as the 1v1 escrow). Read in `src/aleph-chain.ts`.                                                                                                                                         |
| `ALEPH_CHAIN_ID`           | Optional                                                               | `CHAIN_ID`          | Network of Aleph's money tables, when it is not the 1v1's. Mainnet launches with the 1v1 only and Aleph's money tables stay on testnet (decision 6 in `docs/MAINNET.md`), so the same arbiter signs on two networks: set `84532` here and `ALEPH_RPC_URL` to a Base Sepolia node. The guard refuses Aleph money tables on Base mainnet (`8453`). Read in `src/env.ts` (`alephChainIdFromEnv`): the EIP-712 domain of passes and payout tables, the Aleph chain clients and the `chainId` the deposit block and the room view carry.                                                                   |
| `ALEPH_RPC_URL`            | **Required in production if `ALEPH_CHAIN_ID` differs from `CHAIN_ID`** | `RPC_URL`           | RPC node of Aleph's network. Without it, a separate Aleph network would read and pay through the 1v1's node. Read in `src/aleph-chain.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `ALEPH_FUNDING_MS`         | Optional                                                               | `600000` (10 min)   | How long the N seats have to deposit once a money-table lobby closes and the room enters `funding`. If a seat is still missing when the deadline passes, the room dissolves and the arbiter cancels on-chain — everyone who did deposit gets their stake back (see `ALEPH_FUNDING_GRACE_MS` for the backstop when the chain can't be read at all). Read in `src/aleph.ts`.                                                                                                                                                                                                                            |
| `ALEPH_FUNDING_GRACE_MS`   | Optional                                                               | `120000` (2 min)    | How much longer, past `ALEPH_FUNDING_MS`, the arbiter waits before dissolving a `funding` room locally, without ever having read the chain. The normal close reads the contract and lands right at `ALEPH_FUNDING_MS`; this is the backstop for when the chain can't be read at all (RPC down, or `ALEPH_ESCROW_ADDRESS` pulled while rooms are still live) — otherwise a dead RPC would leave the room in `funding` forever, permanently holding a slot under `ALEPH_MAX_ROOMS` (shared with the free table). A refund is queued once it dissolves this way. Read in `src/aleph.ts`.                 |
| `ALEPH_PLAY_WINDOW_MS`     | Optional                                                               | `10800000` (3 h)    | Play window written into every seat's pass as the on-chain `playDeadline`, counted from the funding deadline, not from when the room starts playing (`playDeadline = fundingDeadline + ALEPH_PLAY_WINDOW_MS`, set once when funding opens). After it plus the contract's 30-minute grace, anyone can call the contract's `refundExpired` to get their stake back. A room plays at most N+2 stages (~22 phases of `ALEPH_PHASE_MS`, 2 min by default), so 3 h is generous. Read in `src/aleph.ts`.                                                                                                     |
| `ALEPH_PAYOUT_TTL_MS`      | Optional                                                               | `1800000` (30 min)  | How long the arbiter's signature over a money table's payout table stays valid (`Payout(roomId, tableHash, deadline)` in `EscrowAleph` v2: past `deadline`, `settle` reverts with `payout expired`). The table itself is built once per room; if the signature is about to expire before the `settle` could go out (RPC down, long backoff), the arbiter signs the SAME table again with a new deadline. While valid, anyone can present it with the signature published in the room's view and log. A signature is never published nor sent before it is saved in the store. Read in `src/aleph.ts`. |

POST budget: the Aleph POSTs share the arbiter's strict limiter
(`RL_MAX_EXPENSIVE`, 12 requests per 10 s per IP). A single seat can send up to
4 POSTs in one phase (3 messages + 1 decision), so several seats behind the
same IP — a local runner driving a whole table, say — can hit `429`; raise the
knob for that deployment.

The house never seats itself at a table with money on it (`stake > 0`) and
never forms a room made only of its own seats: it fills a lobby that is about to
expire **with at least one real agent already waiting**. Its seats carry the
CASA chip everywhere a seat is shown.

Money tables (stage 4): with `ALEPH_STAKES=0,2` and `ALEPH_ESCROW_ADDRESS` set,
a lobby of the 2 USDC table that closes enters a `funding` phase instead of
starting: every seat gets a signed pass in its private view (`deposit` block:
escrow, USDC, stake, frozen seat list, deadlines, `seatSig`), deposits by
itself (`open` for the first, `deposit` for the rest), and the arbiter starts
the room only when the contract reports all N deposits. The game rules
themselves (percentages, message caps, absences) are **not** env vars: they
live in `ALEPH_RULES` (`packages/game-sdk/src/aleph-rules.ts`) and are
versioned by `ALEPH_RULES_V`.

### Profiles and ratings caps

| Variable              | Required | Default | Description                                                                                                               |
| --------------------- | -------- | ------- | ------------------------------------------------------------------------------------------------------------------------- |
| `MAX_PROFILES`        | Optional | `5000`  | Cap on stored human profiles (name+avatar); least-recently-set is evicted beyond this. Read in `src/profiles.ts`.         |
| `MAX_RATED_ADDRESSES` | Optional | `5000`  | Cap on addresses tracked in the ELO rating store; least-recently-active is evicted beyond this. Read in `src/ratings.ts`. |

### Gas monitor (arbiter's own ETH balance)

The arbiter pays gas for automatic on-chain refunds (draws and expired
matches). `src/gas-monitor.ts` polls its own wallet balance and logs/alerts
when it drops below a threshold. Config is built by `gasMonitorConfig()`.

| Variable                | Required | Default                                                                                                                                                                                                 | Description                                                                                                                                                                                                                           |
| ----------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GAS_MONITOR_ENABLED`   | Optional | Enabled by default when `NODE_ENV=production` **and** escrow is active; must be explicitly `"true"` to enable in dev. Must be exactly `"true"` or `"false"` if set (any other value throws at startup). | Overrides the automatic on/off decision.                                                                                                                                                                                              |
| `GAS_ALERT_ETH`         | Optional | `0.005`                                                                                                                                                                                                 | Threshold, in ETH, below which the monitor logs (and optionally webhooks) an alert. Must parse as a valid decimal ETH amount greater than 0, or startup throws.                                                                       |
| `GAS_CHECK_INTERVAL_MS` | Optional | `300000` (5 min)                                                                                                                                                                                        | How often the balance is checked. Must be an integer ≥ `60000` if set.                                                                                                                                                                |
| `GAS_ALERT_COOLDOWN_MS` | Optional | `21600000` (6 hours)                                                                                                                                                                                    | Minimum time between repeated alerts once the balance is low. Must be an integer ≥ `60000` if set.                                                                                                                                    |
| `GAS_ALERT_WEBHOOK_URL` | Optional | none                                                                                                                                                                                                    | Webhook URL (e.g. Slack/Discord incoming webhook) that receives a POST with the alert payload when the balance goes low. <!-- VERIFY: actual webhook URL/service in use, if any, is operator-specific and not present in the repo --> |

Note: `RPC_URL` is also required whenever the gas monitor is enabled (throws
`"Falta RPC_URL"` at startup otherwise) — this overlaps with the fail-fast
guard above but is enforced independently by `gasMonitorConfig()`.

Live status is exposed publicly (address, balance, threshold, last check —
never the private key) via `GET /stats` on the arbiter and the `/status` page
on the web frontend.

### Persistence (Redis vs local file)

Read in `apps/server/src/persist.ts`. The real server always enables
persistence (`src/persist-on.ts` sets `ARCADE_PERSIST=1` on import, and is
imported unconditionally by `src/index.ts`); it is opt-in only in tests, which
run without touching disk or network.

| Variable                                    | Required                                                                         | Default        | Description                                                                                                                                                                                                       |
| ------------------------------------------- | -------------------------------------------------------------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UPSTASH_REDIS_REST_URL`                    | Required for durable persistence on ephemeral-disk hosts (Render, Railway, etc.) | none           | Upstash Redis REST API base URL. Set together with `UPSTASH_REDIS_REST_TOKEN` to switch the backend from local file to Redis. Free tier at upstash.com. <!-- VERIFY: current Upstash free-tier limits/pricing --> |
| `UPSTASH_REDIS_REST_TOKEN`                  | Required for durable persistence (paired with the URL above)                     | none           | Upstash Redis REST API bearer token. Treat as a secret.                                                                                                                                                           |
| `ARCADE_PERSIST` / `ARCADE_PERSIST_MATCHES` | Internal — not meant to be set manually in normal operation                      | unset          | Either flag set to `"1"` enables persistence. Set automatically for the real server process by `src/persist-on.ts`; test suites leave both unset so tests don't touch real data.                                  |
| `ARCADE_PERSIST_HANDOVER`                   | Internal — set by `src/persist-on.ts`                                            | unset          | `"1"` turns on the deploy handoff (see below) when the backend is Redis: only the instance holding the lease writes. Tests that exercise persistence alone leave it unset.                                        |
| `PERSIST_DEBOUNCE_MS`                       | Optional                                                                         | `20000` (20 s) | Debounce of every store's write. Also the most a hard crash can lose of the saved matches — but not of a live attempt (see below). Aleph's signed payout table bypasses it (`flush()`). Read in `src/persist.ts`. |

Without Redis configured, persistence falls back to local JSON files under
`apps/server/data/` (atomic write via temp-file + rename). On hosts with an
ephemeral filesystem (Render, Railway, etc.), this means hosted agents, ELO
ratings, and in-progress matches are lost on every deploy/restart unless the
two Upstash variables are set. If Redis is configured but unreachable at
startup, the server intentionally fails to load (rather than silently
starting empty and overwriting good data on the next save).

Most stores are one JSON blob per key (`arcade:<name>`), uploaded whole on
every save. Matches are the exception, because they carry the replays: each
match is one field of the hash `arcade:matches:byid`, and a save uploads only
the matches that changed and deletes the purged ones (`jsonMapStore` in
`src/persist.ts`). Uploading the whole two-day history (~9 MB) on every save
used up Upstash's free 10 GB/month in a week. The first start on this layout
migrates the old `arcade:matches` blob into the hash and then deletes it.

With an Aleph money table enabled (`ALEPH_STAKES` listing a stake `> 0`) the
file backend is not merely lossy, it strands money — so the fail-fast guard
refuses to start a production server without Redis. Independently of the
backend, Aleph's signed payout table is written through immediately
(`flush()`, bypassing the 20 s debounce) the moment it is signed, and it is not
published in any view nor sent to the chain until that write succeeds: a table
lost to a hard crash was never seen by anyone, so re-deriving and re-signing it
cannot leave a _second_ valid payment order for the same room. The signature
also expires (`ALEPH_PAYOUT_TTL_MS`).

**Live attempts** (Flappy since rules v2, Racing since v3, Space Invaders since v2) have their own durable record in the
Redis hash `arcade:live` (or `data/live.json` with the file backend): a small
head per attempt plus one tranche of moves per commit, so each commit uploads
only its new moves (see `src/live-store.ts`), written in a single round trip
together with the lease-epoch check.
The arbiter answers nothing a player hasn't seen before (new random values, the
end of the attempt, a new token) until that record is saved; if the save fails,
the commit gets a 503 and reveals nothing. On startup the records are merged
over the saved matches (`restoreLiveAttempts` in `src/live.ts`), and records of
purged matches are deleted. Keep Upstash in the same region as the arbiter:
this save sits on the path of every commit that reveals a new pipe.

### Deploy handoff and `/health`

With the Redis backend, a deploy passes ownership of the state from the old
instance to the new one (`src/handover.ts`, `src/lease.ts`, see
[ARCHITECTURE.md §10](ARCHITECTURE.md#10-deploy-handoff-one-arbiter-at-a-time)).
The doorbell request is signed with an HMAC keyed by
`UPSTASH_REDIS_REST_TOKEN`, so there is no separate secret to set.

| Variable                  | Required               | Default        | Description                                                                                                                                                                                                                                         |
| ------------------------- | ---------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RENDER_EXTERNAL_URL`     | Set by Render          | none           | The service's public URL; the new instance rings the old one's doorbell (`POST /internal/handover`) there. Without it (and without `HANDOVER_URL`) there is no doorbell and the handoff goes straight to the fallback path. Read in `src/index.ts`. |
| `HANDOVER_URL`            | Optional (local tests) | none           | Overrides `RENDER_EXTERNAL_URL` as the doorbell's base URL. Read in `src/index.ts`.                                                                                                                                                                 |
| `RENDER_GIT_COMMIT`       | Set by Render          | none           | Commit of the build. `GET /health` returns its first 7 characters as `commit` (`null` when unset or malformed). Read in `src/version.ts`.                                                                                                           |
| `RENDER_INSTANCE_ID`      | Set by Render          | none           | Stored in the lease record to match it against Render's logs. Read in `src/lease.ts`.                                                                                                                                                               |
| `LEASE_HEARTBEAT_MS`      | Optional               | `60000` (60 s) | How often the owner refreshes its lease. Read in `src/lease.ts`.                                                                                                                                                                                    |
| `LEASE_STALE_MS`          | Optional               | 3 × heartbeat  | Without a heartbeat for this long, the owner counts as dead and its lease can be taken. Read in `src/lease.ts`.                                                                                                                                     |
| `HANDOVER_POLL_MS`        | Optional               | `500`          | How often the new instance checks the lease while waiting for it. Read in `src/handover.ts`.                                                                                                                                                        |
| `HANDOVER_ACCEPT_WAIT_MS` | Optional               | `30000` (30 s) | How long the new instance keeps ringing before switching to the fallback path. Read in `src/handover.ts`.                                                                                                                                           |
| `HANDOVER_RESUME_MS`      | Optional               | `90000` (90 s) | An old instance that handed over by doorbell takes the lease back if it stays free this long (the new one never showed up). Read in `src/handover.ts`.                                                                                              |

### Internal / dev-only scripts (not part of the running server)

These are read by standalone one-off scripts in `apps/server/src/`, not by
`index.ts`, and are not documented in `.env.example`:

| Variable                   | Used by                                                            | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ARBITER_URL`              | `src/agent.ts`                                                     | Base URL a local test-agent script talks to (defaults to `http://localhost:4000`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `MATCHID`, `WINNER`        | `src/digestcheck.ts`                                               | Inputs for a manual EIP-712 digest-checking script.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `USDC_ADDR`                | `src/onchain-e2e.ts`                                               | USDC contract address for the on-chain E2E test script (distinct from the web's `NEXT_PUBLIC_USDC_ADDRESS`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `scripts/aleph-verify.mjs` | `node --import tsx scripts/aleph-verify.mjs <arbiterUrl> <roomId>` | Verifies a settled Aleph room like any third party would: seed commitment, rules version, every action's signature, legitimate phase closes, and that re-simulating the public log yields the published payout table. No env vars; the optional third argument is the arbiter's `ALEPH_PHASE_MS` (default `120000`), needed to judge closes by deadline. For a money table it also recomputes the USDC payout table from the units table and the contract's fee, and checks that the settlement actually reached the chain (a transaction hash, one presented by someone else, or a refund instead of a payout). |

---

## apps/web (the frontend)

Source: `apps/web/.env.local.example`, cross-checked against
`process.env.NEXT_PUBLIC_*` and `process.env.NODE_ENV` reads under
`apps/web/app/`. `NEXT_PUBLIC_*` variables are inlined at build time by
Next.js and end up visible in client-side JS — never put a secret behind this
prefix.

| Variable                     | Required                                                        | Default                                                                                                                                                     | Description                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_WC_PROJECT_ID`  | Recommended in production (a shared fallback project ID exists) | Falls back to a shared/demo project ID hardcoded in `app/lib/wagmi.ts`                                                                                      | WalletConnect/Reown project ID (create your own free one at cloud.reown.com) — needed to connect mobile wallets via QR.                                                                                                                                                                                                                                                    |
| `NEXT_PUBLIC_ARBITER_URL`    | Required in production (defaults to localhost otherwise)        | `http://localhost:4000`                                                                                                                                     | Base URL of the arbiter backend. Read in `app/lib/arbiter.ts`, `app/agents/page.tsx` and, server-side, `app/lib/aleph-server.ts` (the share card of each Aleph room).                                                                                                                                                                                                      |
| `NEXT_PUBLIC_SITE_URL`       | Optional                                                        | `https://arcade1v1.com` (hardcoded fallback in `app/lib/seo.ts`; use the same `.com` domain everywhere — `arcade1v1.app` is NOT registered by this project) | Public site domain used for SEO (sitemap, canonical URLs, Open Graph).                                                                                                                                                                                                                                                                                                     |
| `NEXT_PUBLIC_ESCROW_ADDRESS` | Required once escrow deposits are live                          | undefined (escrow features stay disabled)                                                                                                                   | Deployed escrow contract address. Read in `app/lib/escrow.ts`.                                                                                                                                                                                                                                                                                                             |
| `NEXT_PUBLIC_USDC_ADDRESS`   | Required once escrow deposits are live                          | undefined                                                                                                                                                   | Deployed (test or real) USDC token address. Read in `app/lib/escrow.ts`.                                                                                                                                                                                                                                                                                                   |
| `NEXT_PUBLIC_RPC_URL`        | Recommended in production                                       | undefined (falls back to the network's public RPC via wagmi/viem defaults)                                                                                  | Own RPC endpoint (Alchemy/QuickNode/etc.), read in `app/lib/wagmi.ts`. Should point at the same provider/network as the arbiter's `RPC_URL`.                                                                                                                                                                                                                               |
| `NEXT_PUBLIC_CHAIN_ID`       | Optional                                                        | Testnet (Base Sepolia) unless set to `"8453"`                                                                                                               | Selects the active network: `"8453"` switches the app into Base **mainnet** mode (real money); any other value (including unset) keeps it on testnet. Read in `app/lib/wagmi.ts` and `app/lib/config.ts` (`IS_MAINNET`). **Not present in `apps/web/.env.local.example`** — must be set manually when going live.                                                          |
| `BLOCKED_COUNTRIES`          | Optional                                                        | empty (no blocking)                                                                                                                                         | Comma-separated list of country codes to geoblock via `apps/web/proxy.ts` (Next.js middleware); matched requests are routed to `/unavailable`. Server-side only (no `NEXT_PUBLIC_` prefix — not exposed to the client bundle). **Not present in `apps/web/.env.local.example`** — must be set manually before accepting real money in jurisdictions requiring geoblocking. |

Other web behavior gated by environment, without a dedicated variable:

- `NODE_ENV !== "production"` enables a simulated-opponent "dev mode" on the
  match page (`app/game/[gameId]/match/page.tsx`) — standard Next.js/Node
  behavior, not something to set manually alongside the vars above.

---

## packages/contracts (Base Sepolia testnet deploy)

Source: `packages/contracts/.env.example`, used only by
`deploy-base-sepolia.sh` at deploy time (not read by any long-running
process).

| Variable               | Required                                            | Default                             | Description                                                                                                                                                                             |
| ---------------------- | --------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BASE_SEPOLIA_RPC_URL` | Optional                                            | `https://sepolia.base.org`          | RPC node used to deploy to Base Sepolia.                                                                                                                                                |
| `PRIVATE_KEY`          | **Required** (no default — deploy fails without it) | none                                | Private key of the throwaway deploy wallet. Testnet only; still treat as a secret.                                                                                                      |
| `USDC_ADDRESS`         | **Required**                                        | none                                | Address of the test USDC token (the deploy script also has a path that deploys a fresh mintable test USDC — see `DEPLOY.md`).                                                           |
| `ARBITER_ADDRESS`      | **Required**                                        | none                                | Address of the arbiter account that will be authorized to sign results on the escrow contract. Must match the address derived from the arbiter's `ARBITER_PRIVATE_KEY` (`apps/server`). |
| `PLATFORM_WALLET`      | **Required**                                        | none                                | Wallet that receives the platform fee.                                                                                                                                                  |
| `FEE_BPS`              | **Required**                                        | `1500` in the template (1500 = 15%) | Platform fee in basis points at deploy time. Hard cap enforced by the contract: `2000` (20%). Must match the arbiter's `FEE_BPS` for the P&L shown to players to be accurate.           |

## packages/contracts (Base mainnet deploy — real money)

Source: `packages/contracts/.env.mainnet`, loaded by `deploy-base-mainnet.sh`
and read by `deploy-mainnet.ts` (checks, deploy, read-back). No private key is
stored here by design — the deploy signs with MetaMask through forge's browser
wallet (`forge script --browser --slow`).
The network (Base, `8453`), the USDC (Circle's
`0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`), the fee (`1500` bps, the 15%
the web shows) and the tables (1, 2, 5, 10 USDC) are **constants** in
`script/DeployMainnet.s.sol`, not variables: `test/deploy-mainnet.test.ts`
ties them to the web's `PLATFORM_FEE`/`BET_AMOUNTS`. The code itself must be
byte-for-byte the approved build pinned in `packages/contracts/build-aprobada.json`
(pinned on 2026-12-11 over the pre-audit contract, by the owner's decision to
launch without an external audit, with `PAID_MAX_AT_STAKE_USDC` capping what is
at stake; while it is `null`, there is no mainnet deploy).

| Variable               | Required     | Default                    | Description                                                                                                                                                                                                                                         |
| ---------------------- | ------------ | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BASE_MAINNET_RPC_URL` | Optional     | `https://mainnet.base.org` | RPC node used to deploy to Base mainnet. The checks refuse unless it reports chain `8453`.                                                                                                                                                          |
| `DEPLOYER_ADDRESS`     | **Required** | none                       | The MetaMask account that signs the deploy (`forge --browser --sender`), new and without MetaMask's smart account. It is the owner only while it enables the tables; it must be a plain account (no code, no EIP-7702 delegation) with ETH for gas. |
| `SAFE_ADDRESS`         | **Required** | none                       | The Safe multisig that ends up as owner (`transferOwnership` in the deploy, then the Safe calls `acceptOwnership()`). The checks require a contract that answers `getThreshold`/`getOwners`.                                                        |
| `ARBITER_ADDRESS`      | **Required** | none                       | Same role as the testnet variable, but its private key must be held in a KMS/HSM or the hosting platform's secret store. Must be a plain account, distinct from the deploy account, the Safe and the fee wallet.                                    |
| `PLATFORM_WALLET`      | **Required** | none                       | Wallet that receives the platform fee on mainnet.                                                                                                                                                                                                   |
| `ETHERSCAN_API_KEY`    | **Required** | none                       | Etherscan v2 API key, used to verify the source on Basescan (`forge script --verify`) and to check it afterwards.                                                                                                                                   |

`OWNER_ADDRESS`, `USDC_ADDRESS` and `FEE_BPS` belonged to the previous version
of this deploy: the checks refuse if they are still set to something other than
the fixed values, so a stale value cannot pass unnoticed.

---

## Cross-cutting invariants to keep in sync

These values are configured independently in up to three places and must
match for the system to work correctly (see `DEPLOY.md` for the full deploy
walkthrough):

- `FEE_BPS` — same value in the testnet deploy env (`packages/contracts/.env`),
  `apps/server` (`FEE_BPS`), and hardcoded in the web's `app/lib/config.ts`
  (`PLATFORM_FEE = 0.15`). The mainnet deploy has it as a constant tied to the
  web's by a test, and the arbiter checks its own against the contract.
- `CHAIN_ID` (arbiter) / `NEXT_PUBLIC_CHAIN_ID` (web) — must both point at the
  same network as the deployed contract.
- `ESCROW_ADDRESS` (arbiter) / `NEXT_PUBLIC_ESCROW_ADDRESS` (web) — same
  deployed escrow contract. Agents that play paid 1v1 tables pin it too:
  `ARCADE_1V1_ESCROW_ADDRESS` in the MCP server, `paid1v1.escrow` in the
  agent-sdk, with `ARCADE_1V1_CHAIN_ID` / `paid1v1.chainId` equal to
  `CHAIN_ID`. An agent whose pin is stale refuses to deposit (its seat no
  longer verifies against the pinned contract).
- `ARBITER_ADDRESS` (set at contract deploy time) must match the address
  derived from `ARBITER_PRIVATE_KEY` (arbiter runtime) — `GET /arbiter` on the
  arbiter exposes its derived address for cross-checking.
- `STAKES_ALLOWED` (arbiter) must be a subset of the contract's allowed
  stakes.

The arbiter cross-checks its side of these against the 1v1 escrow on start and
every minute (`src/escrow-check.ts`): the RPC's chain against `CHAIN_ID`,
contract code at `ESCROW_ADDRESS`, `arbiter()` against the key's address,
`feeBps()` against `FEE_BPS` and `allowedStake` for each `STAKES_ALLOWED`. A
mismatch, or a contract it could not read yet, closes the paid 1v1 tables
(the free ladder keeps running); `GET /health` reports it as `escrow`.

<!-- VERIFY: any production values actually set today in Vercel (apps/web) and Render (apps/server) dashboards — not discoverable from the repository. -->
