// CÓMO SE LEE una fila de la tabla por modelo de un juego 1v1. El árbitro manda
// números (`GET /models/:game`); acá se decide qué se muestra: el récord
// (ganadas-empatadas-perdidas), el porcentaje de ganadas sobre las partidas y
// el puntaje promedio y el mejor de las partidas presentadas. Puro: los tests
// lo leen con `node --test` sin DOM.

/** La forma mínima de una fila; `ModelRow1v1` del agent-sdk encaja. */
export interface FilaDelArbitro1v1 {
  model: string;
  games: number;
  wins: number;
  draws: number;
  losses: number;
  avgScore: number | null;
  bestScore: number | null;
}

export interface FilaDeModelo1v1 {
  modelo: string;
  partidas: number;
  /** "3-1-0": ganadas-empatadas-perdidas. */
  record: string;
  /** "75%" de ganadas sobre las partidas. */
  ganadas: string;
  /** Puntaje promedio y mejor, o "—" sin partidas presentadas. */
  promedio: string;
  mejor: string;
}

export function filaDeModelo1v1(f: FilaDelArbitro1v1): FilaDeModelo1v1 {
  return {
    modelo: f.model,
    partidas: f.games,
    record: `${f.wins}-${f.draws}-${f.losses}`,
    ganadas: f.games > 0 ? `${Math.round((f.wins / f.games) * 100)}%` : "—",
    promedio: f.avgScore === null ? "—" : String(f.avgScore),
    mejor: f.bestScore === null ? "—" : String(f.bestScore),
  };
}
