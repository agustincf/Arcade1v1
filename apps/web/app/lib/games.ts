// Registro de juegos disponibles en el arcade.
// Agregar un juego nuevo en el futuro = sumar una entrada aca (y su modulo).

import { isLiveMatch } from "@arcade1v1/game-sdk/live";
import { RULES_V } from "@arcade1v1/game-sdk/rules";

export interface GameInfo {
  id: string;
  name: string;
  /** "live" = jugable; "soon" = proximamente (muestra el diseño modular). */
  status: "live" | "soon";
}

// Orden de exhibicion: Space Invaders (la perla) primero.
export const GAMES: GameInfo[] = [
  {
    id: "invaders",
    name: "Space Invaders",
    status: "live",
  },
  {
    id: "flappy",
    name: "Flappy 1v1",
    status: "live",
  },
  {
    id: "2048",
    name: "2048",
    status: "live",
  },
  {
    id: "snake",
    name: "Snake",
    status: "live",
  },
  {
    id: "tetris",
    name: "Tetris",
    status: "live",
  },
  {
    // Nombre canónico en inglés como el resto (el display por idioma sale del
    // i18n: game.racing.name = Carrera/Course). Este `name` se usa en
    // contextos sin idioma, p. ej. el schema.org del layout.
    id: "racing",
    name: "Racing",
    status: "live",
  },
];

export function getGame(id: string): GameInfo | undefined {
  return GAMES.find((g) => g.id === id);
}

/** ¿El juego tiene mesas de plata? Solo los que se juegan en vivo (hoy Flappy,
 *  Carrera e Invaders): en 2048, Tetris y Snake la partida sale de una semilla
 *  conocida desde el inicio y un programa podría simularla antes de jugarla.
 *  Esos se juegan en la ladder gratis. El árbitro aplica la misma regla
 *  (matchmaking.ts, `paidTablesFor`); cuando un juego pase a vivo, abre solo. */
export function hasPaidTables(id: string): boolean {
  return isLiveMatch(id, RULES_V[id] ?? 1);
}

/** Los juegos con mesas de plata, en el orden de exhibición. */
export const PAID_GAMES: GameInfo[] = GAMES.filter((g) => hasPaidTables(g.id));

/** ALEPH no es un cartucho: no es 1v1, no es asincrónico y no se gana por
 *  puntaje. Por eso NO entra en GAMES (que alimenta el home, el sitemap, el
 *  espectador y el schema.org de los seis juegos) y vive como una pestaña
 *  aparte del ranking, con su propio ELO bajo la clave `aleph`. */
export const ALEPH_TAB: GameInfo = { id: "aleph", name: "Aleph", status: "live" };

/** Las pestañas del ranking: los seis cartuchos y, al final, Aleph. */
export const LEADERBOARD_TABS: GameInfo[] = [...GAMES, ALEPH_TAB];
