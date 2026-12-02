// La CLI `arcade1v1`: `bench` (el banco de pruebas local, ver ./bench) y
// `play` (una partida real en la ladder gratis). El paquete `arcade1v1` solo
// trae el ejecutable que llama a `runCli`; la lógica vive acá para probarla con
// la salida inyectada y un agente falso.
//
//   npx arcade1v1 bench --game racing --policy ./my-policy.mjs
//   npx arcade1v1 play  --game racing --policy ./my-policy.mjs

import { existsSync } from "node:fs";
import { basename, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Hex } from "viem";
import { isLiveMatch } from "@arcade1v1/game-sdk/live";
import { RULES_V } from "@arcade1v1/game-sdk/rules";
import { createAgent } from "./agent";
import type { MatchView } from "./client";
import type { LiveStrategy, Strategy } from "./strategies";
import { BENCH_GAMES, DEFAULT_BENCH_SEEDS, bench, formatBench, type BenchPolicy } from "./bench";

/** El árbitro público y la web donde se mira una partida. */
export const PUBLIC_ARBITER = "https://arcade1v1.onrender.com";
const PUBLIC_SITE = "https://arcade1v1.com";

/** Lo que `play` necesita de un agente (el de verdad es `createAgent`). */
export interface CliAgent {
  address: string;
  playAndSubmit(args: {
    game: string;
    stake: number;
    strategy?: Strategy;
    liveStrategy?: LiveStrategy;
  }): Promise<MatchView>;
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
};
const BOOL_FLAGS = ["json"];

function parseFlags(cmd: string, args: string[]): Record<string, string | true> {
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--")) throw new UsageError(`unexpected argument "${arg}"`);
    const eq = arg.indexOf("=");
    const key = arg.slice(2, eq === -1 ? undefined : eq);
    if (BOOL_FLAGS.includes(key) && eq === -1) {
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
      `Your score is in: ${mine ?? "-"}. Now waiting for a rival to play the same match — check back later.`,
    );
  }
  if (arbiterUrl.replace(/\/+$/, "") === PUBLIC_ARBITER) {
    lines.push(`Watch: ${PUBLIC_SITE}/watch/${view.matchId}`);
  }
  io.out(lines.join("\n"));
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
    return cmd === "bench" ? await runBench(flags, io) : await runPlay(flags, io);
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(`arcade1v1: ${e.message}\n\n${CLI_USAGE}`);
      return 2;
    }
    io.err(`arcade1v1: ${(e as Error)?.message ?? String(e)}`);
    return 1;
  }
}
