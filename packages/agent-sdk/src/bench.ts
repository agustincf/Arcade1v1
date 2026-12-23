// El BANCO DE PRUEBAS local: antes de gastar una partida real (y su ELO), jugá
// tu política en partidas fijas, en tu máquina, contra las estrategias de la
// casa (@arcade1v1/strategies), y mirá cuánto rinde.
//
// - Partidas fijas: la `i` de cada juego sale de sha256("arcade1v1-bench:v1:
//   <juego>:<i>"). Son las mismas para todos y para siempre, así dos devs
//   comparan números.
// - Con semilla (2048, Line Stacker, Snake): `strategy(seed)` y el replay se
//   re-verifica como lo hace el árbitro. Lo que el árbitro rechazaría (otra
//   semilla, otra versión de reglas, un puntaje que no coincide) es un RECHAZO:
//   cuenta 0 y se informa con el motivo.
// - En vivo (Pipe Pilot, Carrera, Alien Waves): la política juega con el driver real
//   (`playLive`) contra un árbitro local que revela el azar de a poco, como el
//   de verdad (`localLiveArbiter`).
// - ELO estimado: cada par de jugadores se enfrenta en cada partida (gana el
//   puntaje más alto, como en el árbitro) y se ajusta un modelo de
//   Bradley-Terry, la base del ELO, centrado en 1000 (el rating con el que
//   arranca todo jugador en la ladder). Es una estimación contra la casa, no un
//   rating real.

import { sha256, toBytes } from "viem";
import { verify2048, type Replay2048 } from "@arcade1v1/game-sdk/g2048";
import { verifyTetris, type ReplayTetris } from "@arcade1v1/game-sdk/tetris";
import { verifySnake, type ReplaySnake } from "@arcade1v1/game-sdk/snake";
import { isLiveMatch } from "@arcade1v1/game-sdk/live";
import { liveGameFor } from "@arcade1v1/game-sdk/live-games";
import { playLive } from "@arcade1v1/game-sdk/live-play";
import { localLiveArbiter } from "@arcade1v1/game-sdk/live-local";
import { RULES_V } from "@arcade1v1/game-sdk/rules";
import { strategiesFor, defaultParams } from "@arcade1v1/strategies";
import type { LiveStrategy, PlayResult, Strategy } from "./strategies";

/** Los 6 juegos del banco. */
export const BENCH_GAMES = ["2048", "tetris", "snake", "flappy", "racing", "invaders"] as const;

/** Cuántas partidas juega el banco si no se le dice. */
export const DEFAULT_BENCH_SEEDS = 20;

/** La política de un dev: lo mismo que recibe `playAndSubmit`. En los juegos
 *  con semilla, `strategy(seed)`; en vivo, `liveStrategy` (una fábrica que da
 *  una por partida, o el objeto directo). */
export interface BenchPolicy {
  strategy?: (seed: number) => PlayResult | Promise<PlayResult>;
  liveStrategy?: LiveStrategy | (() => LiveStrategy);
}

export interface BenchRow {
  /** El id de la estrategia de la casa, o el nombre de tu política. */
  name: string;
  house: boolean;
  /** Un puntaje por partida, en orden (un rechazo cuenta 0). */
  scores: number[];
  /** Las partidas que el árbitro real habría rechazado, con el motivo. */
  rejected: { index: number; reason: string }[];
  mean: number;
  p10: number;
  p50: number;
  p90: number;
  min: number;
  max: number;
  /** ELO estimado contra los demás jugadores del banco (1000 = parejo). */
  elo: number;
}

export interface BenchReport {
  game: string;
  /** La versión de reglas con la que se jugó (cambia el juego, cambian los números). */
  rulesV: number;
  live: boolean;
  seeds: number;
  /** Tu política primero (si hay), después las de la casa. */
  rows: BenchRow[];
}

/** El secreto de la partida `i` del banco para `game` (32 bytes en hex). */
export function benchSecret(game: string, i: number): string {
  return sha256(toBytes(`arcade1v1-bench:v1:${game}:${i}`)).slice(2);
}

/** La semilla de la partida `i` del banco para `game`: los primeros 4 bytes
 *  del secreto, como entero sin signo. */
export function benchSeed(game: string, i: number): number {
  return parseInt(benchSecret(game, i).slice(0, 8), 16);
}

/** Promedio y percentiles (rango más cercano) de una lista de puntajes. */
export function summarize(
  scores: number[],
): Pick<BenchRow, "mean" | "p10" | "p50" | "p90" | "min" | "max"> {
  const sorted = [...scores].sort((a, b) => a - b);
  const n = sorted.length;
  const pct = (p: number) => sorted[Math.max(0, Math.ceil((p / 100) * n) - 1)];
  return {
    mean: n === 0 ? 0 : sorted.reduce((s, v) => s + v, 0) / n,
    p10: pct(10),
    p50: pct(50),
    p90: pct(90),
    min: sorted[0],
    max: sorted[n - 1],
  };
}

/** ELO estimado de `players` jugadores a partir de enfrentamientos (`scoreA`:
 *  1 gana `a`, 0 gana `b`, 0,5 empate). Bradley-Terry por máxima verosimilitud
 *  (algoritmo MM), con un empate virtual de cada uno contra un rival fijo de
 *  1000: así nadie se va al infinito por ganarlo (o perderlo) todo y la escala
 *  queda centrada en el rating inicial de la ladder. */
export function estimateElo(
  players: number,
  results: { a: number; b: number; scoreA: 0 | 0.5 | 1 }[],
): number[] {
  const wins = Array(players).fill(0.5); // el medio punto del empate virtual
  const games = Array.from({ length: players }, () => Array(players).fill(0));
  for (const r of results) {
    wins[r.a] += r.scoreA;
    wins[r.b] += 1 - r.scoreA;
    games[r.a][r.b] += 1;
    games[r.b][r.a] += 1;
  }
  let gamma = Array(players).fill(1);
  for (let iter = 0; iter < 10_000; iter++) {
    const next = gamma.map((g, i) => {
      let denom = 1 / (g + 1); // el partido virtual contra el rival de 1000 (gamma 1)
      for (let j = 0; j < players; j++) {
        if (games[i][j] > 0) denom += games[i][j] / (g + gamma[j]);
      }
      return wins[i] / denom;
    });
    const delta = Math.max(...next.map((g, i) => Math.abs(Math.log(g / gamma[i]))));
    gamma = next;
    if (delta < 1e-10) break;
  }
  return gamma.map((g) => 1000 + 400 * Math.log10(g));
}

// Lo que comprueba el árbitro antes de aceptar un replay con semilla
// (apps/server/src/matchmaking.ts: VERIFIERS, replayTooLong, versión de reglas
// y semilla). Si cambia allá, cambia acá.
const MAX_REPLAY_TICKS = 200_000;
const MAX_REPLAY_EVENTS = 200_000;
const MAX_EVENTS_PER_TICK = 8;

const SEEDED: Record<string, { ticks: boolean; list: string; verify: (r: any) => number }> = {
  "2048": { ticks: false, list: "moves", verify: (r) => verify2048(r as Replay2048) },
  tetris: { ticks: true, list: "inputs", verify: (r) => verifyTetris(r as ReplayTetris) },
  snake: { ticks: true, list: "inputs", verify: (r) => verifySnake(r as ReplaySnake) },
};

/** El puntaje que aceptaría el árbitro para este replay, o el motivo del rechazo. */
function checkSeeded(game: string, seed: number, run: PlayResult): number {
  const def = SEEDED[game];
  const r = run?.replay as Record<string, unknown> | undefined;
  if (!r || typeof r !== "object") throw new Error("replay required");
  const claimed = Math.max(0, Math.floor(Number(run.score)));
  const currentV = RULES_V[game] ?? 1;
  const replayV = r.v ?? 1;
  if (replayV !== currentV) {
    throw new Error(`rules version mismatch (replay v${String(replayV)}, arbiter v${currentV})`);
  }
  const list = r[def.list];
  if (typeof r.seed !== "number" || !Array.isArray(list)) throw new Error("replay required");
  if (def.ticks && typeof r.ticks !== "number") throw new Error("replay required");
  const ticks = r.ticks as number | undefined;
  if (
    (ticks !== undefined && (!Number.isFinite(ticks) || ticks > MAX_REPLAY_TICKS)) ||
    list.length > MAX_REPLAY_EVENTS ||
    (ticks !== undefined && list.length > ticks * MAX_EVENTS_PER_TICK)
  ) {
    throw new Error("replay too long");
  }
  if (r.seed !== seed) throw new Error(`seed mismatch (expected ${seed}, got ${String(r.seed)})`);
  const verified = def.verify({ ...r, seed });
  if (verified !== claimed) {
    throw new Error(`score mismatch (claimed ${claimed}, verified ${verified})`);
  }
  return verified;
}

/** Un jugador del banco: cómo juega la partida `i`. */
type Runner = (i: number) => Promise<number>;

const isLive = (game: string) => isLiveMatch(game, RULES_V[game]) && !!liveGameFor(game);

function seededRunner(game: string, strategy: BenchPolicy["strategy"] & {}): Runner {
  return async (i) => {
    const seed = benchSeed(game, i);
    return checkSeeded(game, seed, await strategy(seed));
  };
}

function liveRunner(game: string, make: () => LiveStrategy): Runner {
  const def = liveGameFor(game)!;
  return async (i) => {
    const strat = make();
    const arb = localLiveArbiter(def, benchSecret(game, i));
    const res = await playLive(def, {
      start: arb.start,
      decide: (engine, tick) => strat.decide(engine, tick),
      commit: arb.commit,
      maxTicks: strat.maxTicks,
      retryDelaysMs: [],
    });
    return res.score;
  };
}

/** Juega tu política (si hay) y todas las estrategias de la casa de `game` en
 *  las mismas `seeds` partidas fijas. */
export async function bench(opts: {
  game: string;
  policy?: BenchPolicy;
  /** Cómo se llama tu política en el reporte (por defecto "your policy"). */
  name?: string;
  seeds?: number;
  /** Para mostrar avance: partidas jugadas sobre el total. */
  onProgress?: (done: number, total: number) => void;
}): Promise<BenchReport> {
  const { game } = opts;
  if (!(BENCH_GAMES as readonly string[]).includes(game)) {
    throw new Error(`unknown game "${game}" (use ${BENCH_GAMES.join(", ")})`);
  }
  const seeds = opts.seeds ?? DEFAULT_BENCH_SEEDS;
  if (!Number.isInteger(seeds) || seeds < 1 || seeds > 10_000) {
    throw new Error(`seeds must be a whole number from 1 to 10000 (got ${String(seeds)})`);
  }
  const live = isLive(game);

  const players: { name: string; house: boolean; run: Runner }[] = [];
  if (opts.policy) {
    const name = opts.name ?? "your policy";
    if (live) {
      const ls = opts.policy.liveStrategy;
      if (!ls) {
        throw new Error(
          `${game} is played live: your policy needs liveStrategy — a function returning ` +
            `{ decide(engine, tick), maxTicks } (one per match)`,
        );
      }
      players.push({
        name,
        house: false,
        run: liveRunner(game, typeof ls === "function" ? ls : () => ls),
      });
    } else {
      const s = opts.policy.strategy;
      if (!s) {
        throw new Error(
          `${game} is played with a seed: your policy needs strategy(seed) returning { score, replay }`,
        );
      }
      players.push({ name, house: false, run: seededRunner(game, s) });
    }
  }
  for (const def of strategiesFor(game)) {
    const params = defaultParams(def);
    const run =
      live && def.step
        ? liveRunner(game, () => def.step!(params) as LiveStrategy)
        : seededRunner(game, ((seed: number) => def.play(seed, params)) as Strategy);
    players.push({ name: def.id, house: true, run });
  }

  const total = players.length * seeds;
  let done = 0;
  const played = [];
  for (const p of players) {
    const scores: number[] = [];
    const rejected: BenchRow["rejected"] = [];
    for (let i = 0; i < seeds; i++) {
      try {
        scores.push(await p.run(i));
      } catch (e) {
        scores.push(0);
        rejected.push({ index: i, reason: (e as Error)?.message ?? String(e) });
      }
      opts.onProgress?.(++done, total);
    }
    played.push({ ...p, scores, rejected });
  }

  // Cada par, en cada partida: gana el puntaje más alto; un rechazo pierde
  // contra cualquiera que haya jugado (en el árbitro, el que no envía pierde) y
  // dos rechazos empatan.
  const results: { a: number; b: number; scoreA: 0 | 0.5 | 1 }[] = [];
  for (let a = 0; a < played.length; a++) {
    for (let b = a + 1; b < played.length; b++) {
      for (let i = 0; i < seeds; i++) {
        const ra = played[a].rejected.some((x) => x.index === i);
        const rb = played[b].rejected.some((x) => x.index === i);
        const sa = played[a].scores[i];
        const sb = played[b].scores[i];
        let scoreA: 0 | 0.5 | 1;
        if (ra || rb) scoreA = ra && rb ? 0.5 : ra ? 0 : 1;
        else scoreA = sa > sb ? 1 : sa < sb ? 0 : 0.5;
        results.push({ a, b, scoreA });
      }
    }
  }
  const elo = estimateElo(played.length, results);

  return {
    game,
    rulesV: RULES_V[game] ?? 1,
    live,
    seeds,
    rows: played.map((p, i) => ({
      name: p.name,
      house: p.house,
      scores: p.scores,
      rejected: p.rejected,
      ...summarize(p.scores),
      elo: Math.round(elo[i]),
    })),
  };
}

/** El reporte como tabla de texto, para la terminal. */
export function formatBench(report: BenchReport): string {
  const head = ["", "mean", "p10", "p50", "p90", "min", "max", "rejected", "ELO*"];
  const rows = report.rows.map((r) => [
    r.house ? `${r.name} (house)` : r.name,
    r.mean.toFixed(1),
    String(r.p10),
    String(r.p50),
    String(r.p90),
    String(r.min),
    String(r.max),
    String(r.rejected.length),
    String(r.elo),
  ]);
  const widths = head.map((h, c) => Math.max(h.length, ...rows.map((r) => r[c].length)));
  const line = (cells: string[]) =>
    cells
      .map((cell, c) => (c === 0 ? cell.padEnd(widths[c]) : cell.padStart(widths[c])))
      .join("  ");
  const out = [
    `${report.game} · rules v${report.rulesV} · ${report.seeds} fixed ${report.seeds === 1 ? "match" : "matches"}${report.live ? " · live (local arbiter)" : ""}`,
    "",
    line(head),
    ...rows.map(line),
    "",
    "* ELO is an estimate from head-to-head results on these matches (1000 = even with the field), not your ladder rating.",
  ];
  for (const r of report.rows) {
    if (r.rejected.length === 0) continue;
    const first = r.rejected[0];
    out.push(
      `${r.name}: ${r.rejected.length} of ${report.seeds} would be rejected by the arbiter (match ${first.index}: ${first.reason})`,
    );
  }
  return out.join("\n");
}
