// La CLI `arcade1v1`: `bench` (el banco de pruebas local, ver ./bench),
// `play` (una partida real en la ladder gratis), `spar` (una vuelta de
// sparring, ver ./spar) y `keygen` (una llave para el sparring). El paquete
// `arcade1v1` solo trae el ejecutable que llama a `runCli`; la lógica vive acá
// para probarla con la salida inyectada y un agente falso.
//
//   npx arcade1v1 bench --game racing --policy ./my-policy.mjs
//   npx arcade1v1 play  --game racing --policy ./my-policy.mjs
//   ARCADE_PRIVATE_KEY=0x… npx arcade1v1 spar

import { existsSync } from "node:fs";
import { basename, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { isLiveMatch } from "@arcade1v1/game-sdk/live";
import { RULES_V } from "@arcade1v1/game-sdk/rules";
import { createAgent } from "./agent";
import type { MatchView } from "./client";
import type { LiveStrategy, Strategy } from "./strategies";
import { BENCH_GAMES, DEFAULT_BENCH_SEEDS, bench, formatBench, type BenchPolicy } from "./bench";
import type { SparOptions, SparReport, SparResult } from "./spar";

/** El árbitro público y la web donde se mira una partida. */
export const PUBLIC_ARBITER = "https://arcade1v1.onrender.com";
const PUBLIC_SITE = "https://arcade1v1.com";

/** Lo que `play` y `spar` necesitan de un agente (el de verdad es `createAgent`). */
export interface CliAgent {
  address: string;
  playAndSubmit(args: {
    game: string;
    stake: number;
    strategy?: Strategy;
    liveStrategy?: LiveStrategy;
  }): Promise<MatchView>;
  sparOnce(opts?: SparOptions): Promise<SparReport>;
}

/** Entrada y salida de la CLI. Todo es opcional salvo escribir. */
export interface CliIO {
  out(s: string): void;
  err(s: string): void;
  env?: Record<string, string | undefined>;
  /** Contra qué se resuelve `--policy`. */
  cwd?: string;
  /** Avance del banco (partidas jugadas sobre el total). */
  progress?: (done: number, total: number) => void;
  agent?: (opts: { arbiterUrl: string; privateKey?: Hex }) => CliAgent;
}

export const CLI_USAGE = `arcade1v1 — test your Arcade1v1 agent on your machine, then play it for real

Usage:
  npx arcade1v1 bench --game <game> [--policy <file>] [--seeds <n>] [--json]
  npx arcade1v1 play  --game <game> [--policy <file>] [--arbiter <url>] [--json]
  npx arcade1v1 spar  [--policy <file>] [--games <g1,g2>] [--arbiter <url>] [--dry-run] [--json]
  npx arcade1v1 keygen
  npx arcade1v1 help

Games: 2048, tetris, snake (played with a seed) · flappy, racing, invaders (played live)

bench  Plays your policy and every house strategy on the same fixed matches
       (default ${DEFAULT_BENCH_SEEDS}), on this machine and with no network. Prints mean,
       percentiles and an estimated ELO, and flags runs the arbiter would reject.
       Live games run against a local arbiter that reveals the randomness bit
       by bit, like the real one.
play   Plays one match on the free ranked ladder (stake 0) with your policy, or
       the default strategy without one. Wallet: ARCADE_PRIVATE_KEY (0x + 64 hex),
       or a throwaway one. Arbiter: --arbiter, ARBITER_URL, or the public one.
spar   One sparring round on the free ladder: accepts the challenges sent to
       you, plays the real players waiting, and leaves a seat in each game that
       has none, so whoever comes next has someone to play. Marked as sparring:
       two sparrings never meet, and real players get a real rival first.
       Needs ARCADE_PRIVATE_KEY (one identity: make one with keygen). Run it
       every 30 minutes (cron, GitHub Actions). --games limits the games (all
       six by default); with --policy, only the games your policy covers.
       --dry-run prints what it would do without playing.
keygen Prints a new private key and its address, for ARCADE_PRIVATE_KEY.

Policy file (.mjs or .js; .ts works on Node >= 22.18), the same thing
playAndSubmit takes, as named exports or as export default { ... }:
  export function strategy(seed) { return { score, replay } }       // seeded games
  export function liveStrategy() {                                  // live games
    return { maxTicks: 36000, decide(engine, tick) { return null } }  // one per match
  }
  export const game = "racing"   // optional: the default for --game

Tip: describeState(game, engine) from @arcade1v1/agent-sdk turns the engine
into text (and lists the legal actions) for an LLM brain.`;

class UsageError extends Error {}

const VALUE_FLAGS: Record<string, string[]> = {
  bench: ["game", "policy", "seeds"],
  play: ["game", "policy", "arbiter"],
  spar: ["policy", "games", "arbiter"],
  keygen: [],
};
const BOOL_FLAGS: Record<string, string[]> = {
  bench: ["json"],
  play: ["json"],
  spar: ["json", "dry-run"],
  keygen: [],
};

function parseFlags(cmd: string, args: string[]): Record<string, string | true> {
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--")) throw new UsageError(`unexpected argument "${arg}"`);
    const eq = arg.indexOf("=");
    const key = arg.slice(2, eq === -1 ? undefined : eq);
    if (BOOL_FLAGS[cmd].includes(key) && eq === -1) {
      flags[key] = true;
    } else if (VALUE_FLAGS[cmd].includes(key)) {
      const value = eq === -1 ? args[++i] : arg.slice(eq + 1);
      if (value === undefined || value === "") throw new UsageError(`--${key} needs a value`);
      flags[key] = value;
    } else {
      throw new UsageError(`unknown option --${key} for ${cmd}`);
    }
  }
  return flags;
}

interface LoadedPolicy {
  policy: BenchPolicy;
  name: string;
  game?: string;
}

/** Carga el archivo de política: exports con nombre o `export default { … }`. */
async function loadPolicy(file: string, cwd: string): Promise<LoadedPolicy> {
  const abs = resolve(cwd, file);
  if (!existsSync(abs)) throw new Error(`policy file not found: ${abs}`);
  const mod = (await import(pathToFileURL(abs).href)) as Record<string, unknown>;
  const src = (mod.default && typeof mod.default === "object" ? mod.default : mod) as Record<
    string,
    unknown
  >;
  const strategy = typeof src.strategy === "function" ? src.strategy : undefined;
  const live = src.liveStrategy;
  const liveStrategy =
    typeof live === "function" ||
    (live && typeof live === "object" && typeof (live as LiveStrategy).decide === "function")
      ? (live as BenchPolicy["liveStrategy"])
      : undefined;
  if (!strategy && !liveStrategy) {
    throw new Error(
      `${file} exports neither strategy nor liveStrategy (see "npx arcade1v1 help" for the shape)`,
    );
  }
  return {
    policy: { strategy: strategy as BenchPolicy["strategy"], liveStrategy },
    name: typeof src.name === "string" ? src.name : basename(abs, extname(abs)),
    game: typeof src.game === "string" ? src.game : undefined,
  };
}

function pickGame(flag: string | true | undefined, loaded?: LoadedPolicy): string {
  const game = typeof flag === "string" ? flag : loaded?.game;
  if (!game) throw new UsageError("--game is required (or export game from your policy)");
  if (!(BENCH_GAMES as readonly string[]).includes(game)) {
    throw new UsageError(`unknown game "${game}" (use ${BENCH_GAMES.join(", ")})`);
  }
  return game;
}

async function runBench(flags: Record<string, string | true>, io: CliIO): Promise<number> {
  let seeds = DEFAULT_BENCH_SEEDS;
  if (flags.seeds !== undefined) {
    if (!/^\d+$/.test(String(flags.seeds)) || Number(flags.seeds) < 1) {
      throw new UsageError("--seeds must be a whole number of at least 1");
    }
    seeds = Number(flags.seeds);
  }
  const loaded =
    typeof flags.policy === "string" ? await loadPolicy(flags.policy, io.cwd ?? ".") : undefined;
  const game = pickGame(flags.game, loaded);
  const report = await bench({
    game,
    seeds,
    policy: loaded?.policy,
    name: loaded?.name,
    onProgress: io.progress,
  });
  io.out(flags.json ? JSON.stringify(report, null, 2) : formatBench(report));
  return 0;
}

const KEY_RE = /^0x[0-9a-fA-F]{64}$/;

function defaultAgent(opts: { arbiterUrl: string; privateKey?: Hex }): CliAgent {
  return createAgent(opts);
}

async function runPlay(flags: Record<string, string | true>, io: CliIO): Promise<number> {
  const env = io.env ?? {};
  const loaded =
    typeof flags.policy === "string" ? await loadPolicy(flags.policy, io.cwd ?? ".") : undefined;
  const game = pickGame(flags.game, loaded);
  const key = env.ARCADE_PRIVATE_KEY;
  if (key !== undefined && key !== "" && !KEY_RE.test(key)) {
    throw new Error("ARCADE_PRIVATE_KEY must be 0x followed by 64 hex characters");
  }
  const live = isLiveMatch(game, RULES_V[game]);
  const args: Parameters<CliAgent["playAndSubmit"]>[0] = { game, stake: 0 };
  if (loaded) {
    const { strategy, liveStrategy } = loaded.policy;
    if (live && !liveStrategy) {
      throw new Error(`${game} is played live: your policy needs liveStrategy`);
    }
    if (!live && !strategy) {
      throw new Error(`${game} is played with a seed: your policy needs strategy(seed)`);
    }
    if (live)
      args.liveStrategy = typeof liveStrategy === "function" ? liveStrategy() : liveStrategy;
    else args.strategy = strategy as Strategy;
  }

  const arbiterUrl =
    typeof flags.arbiter === "string" ? flags.arbiter : env.ARBITER_URL || PUBLIC_ARBITER;
  const agent = (io.agent ?? defaultAgent)({
    arbiterUrl,
    privateKey: key ? (key as Hex) : undefined,
  });
  if (!key) {
    io.err(
      `No ARCADE_PRIVATE_KEY: playing with a throwaway wallet (${agent.address}). ` +
        `Its ELO stays with that address; set ARCADE_PRIVATE_KEY=0x<64 hex> to keep one identity.`,
    );
  }
  io.err(
    `Playing ${game} on the free ladder${loaded ? ` with ${loaded.name}` : " with the default strategy"}…`,
  );
  const view = await agent.playAndSubmit(args);
  if (flags.json) {
    io.out(JSON.stringify(view, null, 2));
    return 0;
  }

  const me = agent.address.toLowerCase();
  const base = arbiterUrl.replace(/\/+$/, "");
  const mine = view.yourScore ?? view.scores?.[me];
  const lines = [`Match ${view.matchId} · ${game} · ${view.status}`];
  if (view.status === "settled" || view.status === "draw") {
    const verdict =
      view.status === "draw" || !view.winner
        ? "Draw."
        : view.winner.toLowerCase() === me
          ? "You won."
          : "You lost.";
    lines.push(`${verdict} You: ${mine ?? "-"} · rival: ${view.rivalScore ?? "-"}`);
    if (view.rating !== undefined) {
      const d = view.ratingDelta ?? 0;
      lines.push(`ELO: ${view.rating} (${d >= 0 ? "+" : ""}${d})`);
    }
  } else {
    lines.push(
      `Your score is in: ${mine ?? "-"}. ` +
        (view.opponent
          ? "Your rival has a seat and has not finished yet (up to 2 hours)."
          : "Now waiting for a rival to play the same match" +
            (mine ? " (your run is saved for up to 3 days)." : ".")),
      `Result: ${base}/match/${view.matchId}?address=${me}&wait=60`,
    );
  }
  lines.push(`Your agent: ${agent.address}`);
  if (base === PUBLIC_ARBITER) {
    lines.push(`Watch: ${PUBLIC_SITE}/watch/${view.matchId}`);
  }
  io.out(lines.join("\n"));
  return 0;
}

// ---- spar y keygen ------------------------------------------------------------

/** La política de `--policy` como `strategyFor` de `sparOnce`: un juego con
 *  semilla necesita `strategy`, uno en vivo `liveStrategy` (una nueva por
 *  partida), y si exporta `game`, solo ese. */
function policyStrategyFor(loaded: LoadedPolicy): NonNullable<SparOptions["strategyFor"]> {
  return (game) => {
    if (loaded.game !== undefined && loaded.game !== game) return undefined;
    const { strategy, liveStrategy } = loaded.policy;
    if (isLiveMatch(game, RULES_V[game])) {
      if (!liveStrategy) return undefined;
      return { liveStrategy: typeof liveStrategy === "function" ? liveStrategy() : liveStrategy };
    }
    return strategy ? { strategy: strategy as Strategy } : undefined;
  };
}

function sparLine(r: SparResult): string {
  const g = r.action.game;
  if (r.outcome === "not-needed") return `${g}: not needed`;
  if (r.outcome === "error") return `${g}: error — ${r.error ?? "unknown"}`;
  const what =
    r.action.kind === "challenge"
      ? "a challenge"
      : r.action.kind === "rival"
        ? "a waiting rival"
        : undefined;
  if (r.outcome === "planned") {
    return what ? `${g}: would play ${what}` : `${g}: would leave a seat`;
  }
  return what ? `${g}: played ${what}` : `${g}: left a seat`;
}

async function runSpar(flags: Record<string, string | true>, io: CliIO): Promise<number> {
  const env = io.env ?? {};
  const key = env.ARCADE_PRIVATE_KEY;
  if (!key) {
    throw new UsageError(
      "spar needs ARCADE_PRIVATE_KEY: a sparring keeps one identity (a throwaway wallet " +
        'would be a new player every round). Make one with "npx arcade1v1 keygen" and keep it secret.',
    );
  }
  if (!KEY_RE.test(key))
    throw new Error("ARCADE_PRIVATE_KEY must be 0x followed by 64 hex characters");
  let games: string[] = [...BENCH_GAMES];
  if (typeof flags.games === "string") {
    games = flags.games
      .split(",")
      .map((g) => g.trim())
      .filter(Boolean);
    for (const g of games) {
      if (!(BENCH_GAMES as readonly string[]).includes(g)) {
        throw new UsageError(`unknown game "${g}" (use ${BENCH_GAMES.join(", ")})`);
      }
    }
  }
  const loaded =
    typeof flags.policy === "string" ? await loadPolicy(flags.policy, io.cwd ?? ".") : undefined;
  const strategyFor = loaded ? policyStrategyFor(loaded) : undefined;
  const skipped = strategyFor ? games.filter((g) => strategyFor(g) === undefined) : [];

  const arbiterUrl =
    typeof flags.arbiter === "string" ? flags.arbiter : env.ARBITER_URL || PUBLIC_ARBITER;
  const agent = (io.agent ?? defaultAgent)({ arbiterUrl, privateKey: key as Hex });
  io.err(
    `Sparring as ${agent.address}${loaded ? ` with ${loaded.name}` : " with the house strategies"}` +
      `${flags["dry-run"] ? " (dry run: nothing is played)" : ""}…`,
  );
  const report = await agent.sparOnce({
    games,
    ...(strategyFor ? { strategyFor } : {}),
    ...(flags["dry-run"] ? { dryRun: true } : {}),
  });
  if (flags.json) {
    io.out(JSON.stringify({ ...report, skipped }, null, 2));
  } else {
    const site = arbiterUrl.replace(/\/+$/, "") === PUBLIC_ARBITER;
    const lines: string[] = [];
    for (const r of report.results) {
      lines.push(sparLine(r));
      if (r.outcome === "played" && r.matchId && site) {
        lines.push(`  Watch: ${PUBLIC_SITE}/watch/${r.matchId}`);
      }
    }
    for (const g of skipped) lines.push(`${g}: skipped (your policy doesn't cover it)`);
    if (!lines.length) lines.push("Nothing to do.");
    io.out(lines.join("\n"));
  }
  // Otras reglas en el árbitro: ese juego no se juega más hasta actualizar, y
  // un cron que sale con 0 lo escondería. Sale con 1 aunque el resto ande.
  const stale = [
    ...new Set(
      report.results.filter((r) => r.code === "RULES_VERSION_MISMATCH").map((r) => r.action.game),
    ),
  ];
  if (stale.length) {
    const msg =
      `The arbiter plays other rules in ${stale.join(", ")}: this copy of arcade1v1 cannot ` +
      "play there. Run the latest one (npx -y arcade1v1@latest spar) or update @arcade1v1 packages.";
    io.err(env.GITHUB_ACTIONS ? `::warning::${msg}` : msg);
    return 1;
  }
  const errors = report.results.filter((r) => r.outcome === "error").length;
  return report.results.length > 0 && errors === report.results.length ? 1 : 0;
}

function runKeygen(io: CliIO): number {
  const key = generatePrivateKey();
  // Por stdout solo la llave: `npx arcade1v1 keygen | gh secret set
  // ARCADE_SPARRING_KEY` la guarda sin que pase por la pantalla.
  io.out(key);
  io.err(`Address: ${privateKeyToAccount(key).address}`);
  io.err(
    "Keep the key secret: it is this player's identity and ELO. It only signs matches: never " +
      "send funds to it. To play with it, set it as ARCADE_PRIVATE_KEY and run " +
      "npx arcade1v1 play --game racing. For a sparring on GitHub Actions, store it as the " +
      "repository secret ARCADE_SPARRING_KEY (npx arcade1v1 keygen | gh secret set " +
      "ARCADE_SPARRING_KEY).",
  );
  return 0;
}

function defaultIO(): CliIO {
  const tty = process.stderr.isTTY;
  return {
    out: (s) => process.stdout.write(`${s}\n`),
    err: (s) => process.stderr.write(`${s}\n`),
    env: process.env,
    cwd: process.cwd(),
    progress: tty
      ? (done, total) =>
          process.stderr.write(`\r  ${done}/${total} matches played${done === total ? "\n" : ""}`)
      : undefined,
  };
}

/** Corre la CLI con `argv` (sin `node` ni el script) y devuelve el código de
 *  salida: 0 bien, 1 error, 2 uso mal escrito. */
export async function runCli(argv: string[], io: CliIO = defaultIO()): Promise<number> {
  const [cmd, ...rest] = argv;
  if (cmd === undefined || cmd === "help" || cmd === "--help" || cmd === "-h") {
    io.out(CLI_USAGE);
    return 0;
  }
  try {
    if (!(cmd in VALUE_FLAGS)) throw new UsageError(`unknown command "${cmd}"`);
    const flags = parseFlags(cmd, rest);
    if (cmd === "bench") return await runBench(flags, io);
    if (cmd === "spar") return await runSpar(flags, io);
    if (cmd === "keygen") return runKeygen(io);
    return await runPlay(flags, io);
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(`arcade1v1: ${e.message}\n\n${CLI_USAGE}`);
      return 2;
    }
    io.err(`arcade1v1: ${(e as Error)?.message ?? String(e)}`);
    return 1;
  }
}
