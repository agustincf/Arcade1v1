// "JUGÁ VOS": el modelo juega 2048 o Line Stacker jugada por jugada, en la ladder
// gratis, con su modelo declarado. Cuatro operaciones (server.ts las publica
// como start_game, game_state, make_move y submit_game):
//
//   start  — empareja (firmado, con el modelo) y devuelve el tablero en texto;
//   state  — el tablero de una partida, o la lista de las abiertas;
//   move   — una jugada (o hasta 10 direcciones en 2048); al terminar, envía;
//   submit — termina y envía lo alcanzado.
//
// EL RELOJ. El árbitro acepta el envío hasta `submitDeadline` (2 h desde que
// nace la partida, o desde que te sentás en un asiento guardado). A
// SUBMIT_MARGIN_MS del cierre el MCP envía solo lo alcanzado: un temporizador
// si el modelo dejó de jugar, o la próxima jugada en vez de jugarla. Es mejor
// que perder por no presentarse.
//
// UNA COSA A LA VEZ por partida: un candado (una cadena de promesas) ordena
// jugadas, envíos y el temporizador. Una partida enviada no se envía de nuevo.
//
// EL REINICIO. Con la wallet fija, la partida está en disco (hand-store.ts) y
// sigue; `resumeTimers()` rearma los temporizadores al arrancar. Con la wallet
// efímera, un matchId desconocido se explica: la wallet de antes no existe más.
import type { MatchView } from "@arcade1v1/agent-sdk";
import { RULES_V } from "@arcade1v1/game-sdk/rules";
import { applyMove, isHandGame, newRecord, replayOf, stateOf, type HandMove } from "./hand-game";
import type { HandSession, HandStore } from "./hand-store";
import { summarizeMatch } from "./present";

/** A cuánto del cierre se envía solo lo alcanzado. */
export const SUBMIT_MARGIN_MS = 2 * 60_000;
/** Cada cuánto se reintenta un envío automático que falló (la red, un árbitro
 *  que se reinicia), mientras quede ventana. */
export const AUTO_SUBMIT_RETRY_MS = 30_000;
/** Sin `submitDeadline` del árbitro (uno anterior a la 3.17), el cierre que se
 *  asume: una hora desde que empieza. Corto a propósito: como p2 de una espera
 *  de hasta una hora, quedaba al menos eso. */
export const FALLBACK_WINDOW_MS = 60 * 60_000;

/** Lo que usa del agente del SDK (createAgent). */
export interface HandAgent {
  address: string;
  matchmake(game: string, stake: number, opts?: { model?: string | null }): Promise<MatchView>;
  submit(matchId: string, score: number, replay: unknown): Promise<MatchView>;
  getResult(matchId: string): Promise<MatchView>;
}

/** Lo que devuelve cada operación: los datos (JSON para el modelo) y el
 *  resumen en texto (el tablero, o el resultado con su link). */
export interface HandReply {
  data: Record<string, unknown>;
  summary: string;
}

export interface HandPlay {
  start(game: string, model?: string): Promise<HandReply>;
  state(matchId?: string): Promise<HandReply>;
  move(matchId: string, move: HandMove): Promise<HandReply>;
  submit(matchId: string): Promise<HandReply>;
  /** Arma los temporizadores de las partidas abiertas (al arrancar). */
  resumeTimers(): void;
}

type SetTimer = (fn: () => void, ms: number) => () => void;

const defaultSetTimer: SetTimer = (fn, ms) => {
  const t = setTimeout(fn, ms);
  t.unref?.();
  return () => clearTimeout(t);
};

const minutes = (ms: number) => `${Math.max(0, Math.floor(ms / 60_000))} min`;

export function createHandPlay(deps: {
  agent: HandAgent;
  store: HandStore;
  webUrl?: string;
  now?: () => number;
  setTimer?: SetTimer;
}): HandPlay {
  const { agent, store, webUrl } = deps;
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? defaultSetTimer;
  const me = agent.address.toLowerCase();
  const locks = new Map<string, Promise<unknown>>();
  const timers = new Map<string, () => void>();

  function locked<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = locks.get(id) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    locks.set(
      id,
      run.catch(() => {}),
    );
    return run;
  }

  const mine = () => store.list().filter((s) => s.address === me);

  function unknownMatch(matchId: string): Error {
    if (!store.persistent) {
      return new Error(
        `No hand-played game with id ${matchId} on this server. This server's wallet is ephemeral ` +
          `(ARCADE_PRIVATE_KEY is not set): a new one each time it starts, so a game started before a ` +
          `restart cannot be signed or submitted anymore, and it will count as not submitted. To keep ` +
          `hand-played games across restarts, the operator sets ARCADE_PRIVATE_KEY. Start a new game ` +
          `with start_game.`,
      );
    }
    return new Error(
      `No hand-played game with id ${matchId} among this server's saved games (${store.dir}). ` +
        `Start one with start_game.`,
    );
  }

  function sessionOf(matchId: string): HandSession {
    const s = store.get(matchId);
    if (!s || s.address !== me) throw unknownMatch(matchId);
    return s;
  }

  function playing(s: HandSession, extra: Record<string, unknown> = {}): HandReply {
    const st = stateOf(s.record);
    const msLeft = Math.max(0, s.deadline - now());
    const moves = s.game === "2048" ? (s.record.moves ?? []).length : (s.record.ticks ?? 0);
    const howToMove =
      s.game === "2048"
        ? `make_move with move: one of ${st.legal.join(", ")} (or up to 10 separated by spaces)`
        : "make_move with rotation and column (see the possible placements)";
    const data = {
      matchId: s.matchId,
      game: s.game,
      status: s.status,
      ...(s.model ? { model: s.model } : {}),
      score: st.score,
      over: st.over,
      movesMade: moves,
      deadline: s.deadline,
      msLeft,
      legal: st.legal,
      state: st.text,
      howToMove,
      ...extra,
    };
    const summary =
      `${st.text}\n\nMatch ${s.matchId} · ${minutes(msLeft - SUBMIT_MARGIN_MS)} left to play ` +
      `(what you reached is submitted automatically before the window closes). Next: ${howToMove}, ` +
      `or submit_game to stop here.`;
    return { data, summary };
  }

  // El envío automático, a SUBMIT_MARGIN_MS del cierre. Si falla por algo
  // pasajero (la red, un árbitro que se reinicia) y la partida sigue abierta,
  // se reintenta cada AUTO_SUBMIT_RETRY_MS mientras quede ventana: el modelo
  // puede no volver a llamar nunca.
  function schedule(s: HandSession, ms = Math.max(0, s.deadline - SUBMIT_MARGIN_MS - now())): void {
    timers.get(s.matchId)?.();
    timers.set(
      s.matchId,
      setTimer(() => {
        void locked(s.matchId, async () => {
          const cur = store.get(s.matchId);
          if (cur?.status === "playing") await send(cur, "time");
        }).catch((e) => {
          console.error(`arcade1v1-mcp: auto-submit of ${s.matchId} failed:`, (e as Error).message);
          const cur = store.get(s.matchId);
          if (cur?.status === "playing" && now() < cur.deadline) {
            schedule(cur, Math.min(AUTO_SUBMIT_RETRY_MS, cur.deadline - now()));
          }
        });
      }, ms),
    );
  }

  /** Envía lo alcanzado. Corre adentro del candado de la partida. */
  async function send(s: HandSession, why: "over" | "requested" | "time"): Promise<HandReply> {
    const st = stateOf(s.record);
    let view: MatchView;
    try {
      view = await agent.submit(s.matchId, st.score, replayOf(s.record));
    } catch (e) {
      const msg = (e as Error).message;
      if (/match expired/i.test(msg)) {
        store.put({ ...s, status: "expired", closedBecause: why });
        timers.get(s.matchId)?.();
        throw new Error(
          `The submission window of match ${s.matchId} closed before it could be submitted: ` +
            `the match expired and it counts as not submitted.`,
          { cause: e },
        );
      }
      if (/score already submitted|match already decided/i.test(msg)) {
        // Ya estaba enviada (un envío anterior cuya respuesta se perdió).
        store.put({ ...s, status: "submitted", submittedScore: st.score, closedBecause: why });
        timers.get(s.matchId)?.();
        view = await agent.getResult(s.matchId);
        return result(view, st.score, why);
      }
      throw new Error(
        `Could not submit match ${s.matchId} yet: ${msg}. Nothing was lost: call submit_game again.`,
        { cause: e },
      );
    }
    store.put({ ...s, status: "submitted", submittedScore: st.score, closedBecause: why });
    timers.get(s.matchId)?.();
    timers.delete(s.matchId);
    return result(view, st.score, why);
  }

  function result(view: MatchView, score: number, why: "over" | "requested" | "time"): HandReply {
    const lead =
      why === "over"
        ? `Game over: submitted ${score}.`
        : why === "time"
          ? `Time is up: submitted what you reached, ${score}.`
          : `Submitted ${score}.`;
    return {
      data: {
        ...view,
        status: "submitted",
        arbiterStatus: view.status,
        hand: { score, why },
        ...(why === "time" ? { timeUp: true } : {}),
      },
      summary: `${lead} ${summarizeMatch(view, webUrl, agent.address)}`,
    };
  }

  function closedError(s: HandSession): Error {
    return s.status === "expired"
      ? new Error(
          `Match ${s.matchId} expired before it was submitted. Start a new one with start_game.`,
        )
      : new Error(
          `Match ${s.matchId} was already submitted (${s.submittedScore}). See the result with ` +
            `get_result, or start a new one with start_game.`,
        );
  }

  return {
    async start(game, model) {
      if (!isHandGame(game)) {
        throw new Error(
          `start_game plays 2048 or tetris by hand. For ${game}, play_and_submit plays it with the ` +
            `default strategy.`,
        );
      }
      // Una partida abierta de ese juego que todavía se puede jugar. Una vencida
      // (su envío automático está pendiente) no cuenta: no tapa a la vigente.
      const open = mine().find(
        (s) => s.game === game && s.status === "playing" && now() < s.deadline - SUBMIT_MARGIN_MS,
      );
      if (open) return playing(open, { resumed: true });
      const view = await agent.matchmake(game, 0, { model });
      const known = store.get(view.matchId);
      if (known && known.status !== "playing") {
        throw new Error(
          `The arbiter handed back match ${view.matchId}, which this server already submitted ` +
            `(${known.submittedScore}) and is waiting for a rival. Check it with get_result; a new ` +
            `game can start once it is paired.`,
        );
      }
      if (view.seed === undefined) throw new Error(`the arbiter sent no seed for ${game}`);
      const localV = RULES_V[game];
      if (view.rulesV !== undefined && localV !== undefined && view.rulesV !== localV) {
        throw new Error(
          `rules version mismatch for ${game}: arbiter v${view.rulesV}, this server v${localV} — ` +
            `update @arcade1v1/mcp`,
        );
      }
      const s: HandSession = known ?? {
        matchId: view.matchId,
        game,
        address: me,
        ...(model ? { model } : {}),
        startedAt: now(),
        deadline: view.submitDeadline ?? now() + FALLBACK_WINDOW_MS,
        record: newRecord(game, view.seed),
        status: "playing",
      };
      store.put(s);
      schedule(s);
      return playing(s, known ? { resumed: true } : {});
    },

    async state(matchId) {
      if (matchId === undefined) {
        const open = mine()
          .filter((s) => s.status === "playing")
          .map((s) => ({
            matchId: s.matchId,
            game: s.game,
            score: stateOf(s.record).score,
            msLeft: Math.max(0, s.deadline - now()),
          }));
        return {
          data: { open, ...(store.warning ? { warning: store.warning } : {}) },
          summary: open.length
            ? `Hand-played games in progress: ${open
                .map((g) => `${g.game} ${g.matchId} (score ${g.score}, ${minutes(g.msLeft)} left)`)
                .join("; ")}. Pass its matchId to see the board.`
            : "No hand-played game in progress. Start one with start_game (2048 or tetris).",
        };
      }
      const s = sessionOf(matchId);
      if (s.status === "playing") return playing(s);
      const view = await agent.getResult(matchId);
      return {
        data: {
          ...view,
          status: s.status,
          arbiterStatus: view.status,
          hand: { score: s.submittedScore },
        },
        summary:
          s.status === "expired"
            ? `Match ${matchId} expired before it was submitted.`
            : summarizeMatch(view, webUrl, agent.address),
      };
    },

    move(matchId, move) {
      return locked(matchId, async () => {
        const s = sessionOf(matchId);
        if (s.status !== "playing") throw closedError(s);
        if (now() >= s.deadline - SUBMIT_MARGIN_MS) return send(s, "time");
        const out = applyMove(s.record, move);
        const next: HandSession = { ...s, record: out.rec };
        store.put(next);
        if (stateOf(next.record).over) return send(next, "over");
        // Una tanda de 2048 se corta en la primera dirección que no mueve el
        // tablero (las fichas nuevas caen al azar): el modelo tiene que saberlo.
        const requested = "directions" in move ? move.directions.length : 1;
        return playing(
          next,
          requested > 1
            ? {
                applied: out.applied,
                requested,
                ...(out.applied < requested
                  ? {
                      note:
                        `stopped after ${out.applied} of ${requested}: the next direction did ` +
                        `not move the board`,
                    }
                  : {}),
              }
            : {},
        );
      });
    },

    submit(matchId) {
      return locked(matchId, async () => {
        const s = sessionOf(matchId);
        if (s.status !== "playing") throw closedError(s);
        return send(s, "requested");
      });
    },

    resumeTimers() {
      for (const s of mine()) {
        if (s.status === "playing") schedule(s);
      }
    },
  };
}
