// Un árbitro EN VIVO local: las reglas de apps/server/src/live.ts en memoria,
// sin HTTP, firmas ni base de datos. Revela lo que el motor va a consumir en
// los próximos LIVE_LEAD_TICKS, contesta conflicto si el jugador está en otro
// tick y rechaza (error con `status: 400`, como el árbitro real) lo que el real
// rechazaría. Se juega contra él con `playLive` igual que contra el de verdad:
//
//   const arb = localLiveArbiter(racingLive, secret);
//   await playLive(racingLive, { start: arb.start, commit: arb.commit, decide, maxTicks });
//
// Para probar una política en tu máquina (el banco de pruebas del agent-sdk lo
// usa). No reemplaza al árbitro: no guarda nada y confía en quien lo llama.

import {
  LIVE_LEAD_TICKS,
  MAX_COMMIT_TICKS,
  SecretSource,
  decodeLiveInputs,
  encodeLiveInputs,
  liveInputsByTick,
  type LiveGame,
  type LiveInput,
} from "./live";
import type { LiveCommitFn, LiveReply, LiveStart } from "./live-play";

/** El tope de ticks de un intento en el árbitro real (MAX_REPLAY_TICKS): al
 *  llegar, el intento se cierra con lo alcanzado. */
export const LOCAL_LIVE_MAX_TICKS = 200_000;

export interface LocalLiveArbiter {
  /** Lo que devolvería abrir el intento: tick 0 y lo primero revelado. */
  start: LiveStart;
  commit: LiveCommitFn;
  /** Las jugadas aplicadas hasta ahora, en orden. */
  inputs(): LiveInput[];
}

/** Un rechazo como los del árbitro real (un 400: no se reintenta). */
function rejected(message: string): Error {
  return Object.assign(new Error(message), { status: 400 });
}

/** Un árbitro en vivo en memoria para `game`, con el azar de `secret` (32
 *  bytes en hex, como el del árbitro). */
export function localLiveArbiter<E>(game: LiveGame<E>, secret: string): LocalLiveArbiter {
  const src = new SecretSource(secret);
  const engine = game.create(src);
  const inputs: LiveInput[] = [];
  let tick = 0;
  let revealed = 0;
  let over = false;

  const reveal = (have: number) => {
    revealed = Math.max(revealed, src.consumed + game.drawsWithin(engine, LIVE_LEAD_TICKS));
    return { reveal: src.slice(Math.min(Math.max(0, have), revealed), revealed), revealed };
  };

  const start: LiveStart = { tick: 0, ...encodeLiveInputs(game, []), ...reveal(0) };

  const commit: LiveCommitFn = async (c): Promise<LiveReply> => {
    if (over) return { tick, over: true, score: game.score(engine), reveal: [], revealed };
    const { from, to, have } = c;
    const final = c.final === true;
    if (![from, to, have].every(Number.isInteger)) {
      throw rejected("invalid commit range: from, to and have must be integers");
    }
    if (from !== tick) return { conflict: true, tick, ...reveal(have) };
    if (
      to < from ||
      (to === from && !final) ||
      to - from > MAX_COMMIT_TICKS ||
      to > LOCAL_LIVE_MAX_TICKS
    ) {
      throw rejected(`invalid commit range [${from}, ${to})`);
    }
    const tranche = decodeLiveInputs(game, c);
    let prev = -1;
    let sameTick = 0;
    for (const i of tranche) {
      if (!Number.isInteger(i.t) || i.t < from || i.t >= to || i.t < prev) {
        throw rejected(`invalid inputs: tick ${i.t} outside [${from}, ${to}) or out of order`);
      }
      if (!game.actions.includes(i.a)) throw rejected(`invalid inputs: unknown action "${i.a}"`);
      sameTick = i.t === prev ? sameTick + 1 : 1;
      if (sameTick > game.maxActionsPerTick) {
        throw rejected(`invalid inputs: more than ${game.maxActionsPerTick} at tick ${i.t}`);
      }
      prev = i.t;
    }
    const budget = game.inputBudget(to);
    if (inputs.length + tranche.length > budget) {
      throw rejected(`too many inputs: at most ${budget} by tick ${to}`);
    }

    const byTick = liveInputsByTick(tranche);
    let t = from;
    for (; t < to && !game.over(engine); t++) game.step(engine, byTick.get(t) ?? []);
    // Lo jugado después de terminar no se aplicó: no entra al registro.
    for (const i of tranche) if (i.t < t) inputs.push(i);
    tick = t;

    const r = reveal(have);
    if (game.over(engine) || final || tick >= LOCAL_LIVE_MAX_TICKS) {
      over = true;
      return { tick, over: true, score: game.score(engine), ...r };
    }
    return { tick, over: false, ...r };
  };

  return { start, commit, inputs: () => inputs.slice() };
}
