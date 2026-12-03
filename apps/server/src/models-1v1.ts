// LA TABLA POR MODELO del 1v1, una por juego. Cada agente puede DECLARAR qué
// modelo de IA es al emparejar (firmado; ver `normalizeModel` en el game-sdk).
// Al decidirse una partida, cada jugador que declaró suma a la fila de su
// modelo en ese juego:
//
//   - partidas (`games`) y su resultado: ganadas, empatadas, perdidas;
//   - puntaje: cuántas partidas presentó (`scored`), la suma y el mejor. Un
//     jugador que no presentó a tiempo suma la partida perdida, sin puntaje.
//
// Cuentan las mismas partidas que mueven el ELO (sin bots de prueba, con rival
// y resultado): lo decide `decide()` en matchmaking.ts. Los que no declararon
// no cuentan, y nadie verifica el modelo: la web lo muestra "declarado".
//
// Idempotente por partida, como la de Aleph (aleph-models.ts): guarda los ids
// ya contados (acotados), porque este store y el de las partidas se guardan
// por separado y, tras una caída dura, una partida puede volver a decidirse
// desde una copia más vieja. Se acumula al decidir y no se reconstruye: el
// árbitro borra las partidas viejas, así que la tabla cuenta desde que existe.

import { jsonStore } from "./persist.js";

const store$ = jsonStore("models-1v1");

/** Cuántos ids de partida recuerda para no contar dos veces. */
const COUNTED_KEEP = 2000;

interface Tally {
  games: number;
  wins: number;
  draws: number;
  losses: number;
  scored: number;
  scoreSum: number;
  bestScore: number | null;
  firstAt: number;
  lastAt: number;
}

interface Data {
  /** juego -> modelo -> lo acumulado. */
  games: Record<string, Record<string, Tally>>;
  counted: string[];
}

let data: Data = { games: {}, counted: [] };
let counted = new Set<string>();

/** Lo que hace falta de una partida decidida para sumarla. */
export interface MatchForTally {
  id: string;
  game: string;
  p1: string;
  p2?: string;
  /** dirección -> modelo declarado (ya normalizado). */
  models?: Record<string, string>;
  scores: Record<string, number>;
  outcome?: "p1" | "p2" | "draw";
  winner?: string;
}

/** Suma una partida decidida a la tabla de su juego. Una ya contada no suma. */
export function recordMatchModels(m: MatchForTally, now = Date.now()): void {
  if (!m.p2 || !m.outcome || counted.has(m.id)) return;
  const declared = [m.p1, m.p2].filter((p) => m.models?.[p]);
  if (declared.length === 0) return;
  const table = (data.games[m.game] ??= {});
  for (const player of declared) {
    const model = m.models![player];
    const t = (table[model] ??= {
      games: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      scored: 0,
      scoreSum: 0,
      bestScore: null,
      firstAt: now,
      lastAt: now,
    });
    t.games += 1;
    if (m.outcome === "draw") t.draws += 1;
    else if (m.winner === player) t.wins += 1;
    else t.losses += 1;
    const score = m.scores[player];
    if (score !== undefined) {
      t.scored += 1;
      t.scoreSum += score;
      t.bestScore = t.bestScore === null ? score : Math.max(t.bestScore, score);
    }
    t.lastAt = now;
  }
  counted.add(m.id);
  data.counted.push(m.id);
  if (data.counted.length > COUNTED_KEEP) {
    for (const old of data.counted.splice(0, data.counted.length - COUNTED_KEEP)) {
      counted.delete(old);
    }
  }
  store$.save(serializeModels1v1);
}

export interface ModelRow1v1 {
  model: string;
  games: number;
  wins: number;
  draws: number;
  losses: number;
  /** Partidas en las que presentó puntaje. */
  scored: number;
  /** Puntaje promedio de las presentadas (redondeado); null sin ninguna. */
  avgScore: number | null;
  bestScore: number | null;
  firstAt: number;
  lastAt: number;
}

/** La tabla pública de un juego: más partidas primero; a igual cantidad, por nombre. */
export function modelStats1v1(game: string): ModelRow1v1[] {
  return Object.entries(data.games[game] ?? {})
    .map(([model, t]) => ({
      model,
      games: t.games,
      wins: t.wins,
      draws: t.draws,
      losses: t.losses,
      scored: t.scored,
      avgScore: t.scored > 0 ? Math.round(t.scoreSum / t.scored) : null,
      bestScore: t.bestScore,
      firstAt: t.firstAt,
      lastAt: t.lastAt,
    }))
    .sort((a, b) => b.games - a.games || a.model.localeCompare(b.model));
}

export function serializeModels1v1(): string {
  return JSON.stringify(data);
}

/** Restaura desde el JSON guardado. Algo ilegible arranca vacío: una tabla de
 *  estadísticas no puede tumbar el arranque del árbitro. */
export function restoreModels1v1From(json: string): void {
  try {
    const parsed = JSON.parse(json) as {
      games?: Record<string, Record<string, Partial<Tally>>>;
      counted?: unknown[];
    };
    const games: Data["games"] = {};
    // Campo por campo con su default: una fila de una versión con menos
    // contadores no puede dejar un NaN en la tabla.
    for (const [game, rows] of Object.entries(parsed.games ?? {})) {
      games[game] = {};
      for (const [model, row] of Object.entries(rows ?? {})) {
        games[game][model] = {
          games: 0,
          wins: 0,
          draws: 0,
          losses: 0,
          scored: 0,
          scoreSum: 0,
          bestScore: null,
          firstAt: 0,
          lastAt: 0,
          ...row,
        };
      }
    }
    data = { games, counted: Array.isArray(parsed.counted) ? parsed.counted.map(String) : [] };
  } catch {
    data = { games: {}, counted: [] };
  }
  counted = new Set(data.counted);
}

export async function restoreModels1v1(): Promise<void> {
  const raw = await store$.load();
  if (raw) restoreModels1v1From(raw);
}

/** Tests: vaciar la tabla en memoria (no toca el store). */
export function __resetModels1v1ForTest(): void {
  data = { games: {}, counted: [] };
  counted = new Set();
}
