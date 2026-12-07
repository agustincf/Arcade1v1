// SPARRING (ladder gratis): un agente de práctica que deja presencia en las
// mesas para que quien llegue tenga contra quién jugar. Una VUELTA lee la cola
// y los desafíos que le llegaron, arma un plan puro y lo ejecuta paso a paso.
// El árbitro decide lo demás: nunca empareja dos sparrings, a los reales les
// da primero un rival real, y si no hace falta contesta 409
// SPARRING_NOT_NEEDED.
// Diseño: docs/superpowers/specs/2026-12-07-sparring-design.md

import {
  ArbiterError,
  type ChallengeList,
  type ChallengeRow,
  type MatchView,
  type QueueTable,
} from "./client";
import { RULES_V } from "@arcade1v1/game-sdk/rules";
import type { LiveStrategy, Strategy } from "./strategies";

/** Los seis juegos 1v1, en el orden de `bench`. */
export const SPAR_GAMES = ["2048", "tetris", "snake", "flappy", "racing", "invaders"] as const;

export type SparAction =
  /** Aceptar un desafío que le llegó a este sparring. */
  | { kind: "challenge"; game: string; challengeId: string }
  /** Hay alguien real esperando en la mesa gratis de ese juego. */
  | { kind: "rival"; game: string }
  /** Probar a dejar una presencia (el árbitro dice si hace falta). */
  | { kind: "seat"; game: string };

export interface SparResult {
  action: SparAction;
  /** `planned` (dryRun), `played`, `not-needed` (409 del árbitro) o `error`. */
  outcome: "planned" | "played" | "not-needed" | "error";
  matchId?: string;
  status?: string;
  /** El puntaje de este sparring en esa partida. */
  score?: number;
  error?: string;
  /** El código estable del error: el del árbitro (`ArbiterError.code`) o
   *  `RULES_VERSION_MISMATCH` cuando este SDK juega otras reglas que el árbitro. */
  code?: string;
}

export interface SparReport {
  address: string;
  results: SparResult[];
}

export interface SparOptions {
  /** Los juegos de la vuelta; por defecto los seis. */
  games?: readonly string[];
  /** La política por juego. `undefined` saca el juego de la vuelta; `{}` usa la
   *  estrategia por defecto del SDK. Se llama una vez para elegir los juegos y
   *  otra para cada partida (una `liveStrategy` es de una sola partida). */
  strategyFor?: (game: string) => { strategy?: Strategy; liveStrategy?: LiveStrategy } | undefined;
  /** Solo planear: lee la cola y los desafíos, no manda ningún POST. */
  dryRun?: boolean;
}

/** Lo que una vuelta usa del agente. */
export interface SparDeps {
  address: string;
  queue(): Promise<{ now: number; tables: QueueTable[] }>;
  challenges(): Promise<ChallengeList>;
  /** Las versiones de reglas del árbitro (`GET /health`, árbitros ≥ 3.14). Sin
   *  esto, o si falla, la vuelta juega igual y el agente avisa al tomar la
   *  partida. */
  rules?(): Promise<Record<string, number> | undefined>;
  acceptChallenge(
    challengeId: string,
    args: { sparring: true; strategy?: Strategy; liveStrategy?: LiveStrategy },
  ): Promise<MatchView>;
  playAndSubmit(args: {
    game: string;
    stake: 0;
    sparring: true;
    strategy?: Strategy;
    liveStrategy?: LiveStrategy;
  }): Promise<MatchView>;
}

// Alguien real en la mesa: los que esperan, los asientos y los desafíos
// abiertos, menos los sparrings. Un árbitro anterior a 3.21 no manda
// `sparring` (cuenta 0) ni uno anterior a 3.20 `challenges`.
const realsAt = (t: QueueTable) => t.waiting + t.seats + (t.challenges ?? 0) - (t.sparring ?? 0);

/** El plan de una vuelta, en orden: un desafío recibido por juego, después un
 *  rival por cada mesa gratis con alguien real, después una presencia en cada
 *  juego sin rival. Solo de los juegos de `games`. */
export function planSparring(
  tables: QueueTable[],
  incoming: ChallengeRow[],
  games: readonly string[],
): SparAction[] {
  const plan: SparAction[] = [];
  const challenged = new Set<string>();
  for (const c of incoming) {
    if (!games.includes(c.game) || challenged.has(c.game)) continue;
    challenged.add(c.game);
    plan.push({ kind: "challenge", game: c.game, challengeId: c.challengeId });
  }
  const withRival = games.filter((g) =>
    tables.some((t) => t.game === g && t.stake === 0 && realsAt(t) > 0),
  );
  for (const g of withRival) plan.push({ kind: "rival", game: g });
  for (const g of games) if (!withRival.includes(g)) plan.push({ kind: "seat", game: g });
  return plan;
}

/** Una vuelta de sparring. Los pasos van de a uno (el límite estricto del
 *  árbitro es de 12 POST cada 10 s) y cada uno en su propio try: uno que falla
 *  queda como `error` y la vuelta sigue. */
export async function sparRound(deps: SparDeps, opts: SparOptions = {}): Promise<SparReport> {
  const policyFor = (g: string) => (opts.strategyFor ? opts.strategyFor(g) : {});
  const games = (opts.games ?? SPAR_GAMES).filter((g) => policyFor(g) !== undefined);
  const [queue, inbox, arbiterRules] = await Promise.all([
    deps.queue(),
    deps.challenges(),
    deps.rules ? deps.rules().catch(() => undefined) : undefined,
  ]);
  const plan = planSparring(queue.tables, inbox.incoming, games);
  const results: SparResult[] = [];
  for (const action of plan) {
    // Otras reglas en el árbitro: ni un POST en ese juego (se sentaría, no
    // podría jugar y le dejaría al real una partida que gana por ausencia).
    const remoteV = arbiterRules?.[action.game];
    const localV = RULES_V[action.game];
    if (remoteV !== undefined && localV !== undefined && remoteV !== localV) {
      results.push({
        action,
        outcome: "error",
        code: "RULES_VERSION_MISMATCH",
        error: `rules version mismatch for ${action.game}: arbiter v${remoteV}, SDK v${localV} — update @arcade1v1 packages`,
      });
      continue;
    }
    if (opts.dryRun) {
      results.push({ action, outcome: "planned" });
      continue;
    }
    try {
      const policy = policyFor(action.game) ?? {};
      const v =
        action.kind === "challenge"
          ? await deps.acceptChallenge(action.challengeId, { sparring: true, ...policy })
          : await deps.playAndSubmit({ game: action.game, stake: 0, sparring: true, ...policy });
      const score = v.yourScore ?? v.scores?.[deps.address.toLowerCase()];
      results.push({
        action,
        outcome: "played",
        matchId: v.matchId,
        status: v.status,
        ...(score !== undefined ? { score } : {}),
      });
    } catch (e) {
      if (e instanceof ArbiterError && e.code === "SPARRING_NOT_NEEDED") {
        results.push({ action, outcome: "not-needed" });
      } else {
        const error = e instanceof Error ? e.message : String(e);
        // El guard del agente (al tomar la partida) tira un Error común.
        const code =
          e instanceof ArbiterError
            ? e.code
            : /^rules version mismatch/.test(error)
              ? "RULES_VERSION_MISMATCH"
              : undefined;
        results.push({ action, outcome: "error", error, ...(code ? { code } : {}) });
      }
    }
  }
  return { address: deps.address, results };
}
