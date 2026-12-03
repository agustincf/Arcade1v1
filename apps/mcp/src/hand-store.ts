// DÓNDE VIVEN LAS PARTIDAS A MANO del MCP ("jugá vos"). Con la wallet fija
// (ARCADE_PRIVATE_KEY), en un archivo por wallet dentro de ARCADE_STATE_DIR
// (default ~/.arcade1v1/mcp): un reinicio del servidor no pierde la partida y
// la misma wallet puede firmar su envío. Con la wallet efímera, solo en
// memoria: la wallet nueva de otro arranque no podría firmar por la vieja, así
// que guardar en disco no serviría de nada.
//
// Se guarda la semilla y las jugadas (hand-game.ts), nunca la clave. Cada
// escritura es atómica (un archivo temporal y un rename): un corte a mitad de
// escritura deja el archivo anterior entero. Un archivo ilegible no frena el
// servidor: arranca vacío y lo dice (`warning`).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HandGameId, HandRecord } from "./hand-game";

export interface HandSession {
  matchId: string;
  game: HandGameId;
  /** La wallet que juega esta partida (minúsculas). */
  address: string;
  /** El modelo que se pidió declarar al emparejar, si hubo. */
  model?: string;
  startedAt: number;
  /** Hasta cuándo acepta el árbitro el envío (epoch ms). */
  deadline: number;
  record: HandRecord;
  /** playing → submitted (enviada) o expired (se pasó el plazo sin enviar). */
  status: "playing" | "submitted" | "expired";
  /** Lo que se envió (o por qué se cerró). */
  submittedScore?: number;
  closedBecause?: "over" | "requested" | "time";
}

export interface HandStore {
  list(): HandSession[];
  get(matchId: string): HandSession | undefined;
  put(s: HandSession): void;
  /** ¿Sobrevive a un reinicio? (wallet fija con carpeta). */
  persistent: boolean;
  /** La carpeta, si hay. */
  dir?: string;
  /** El archivo de partidas no se pudo leer y se arrancó vacío. */
  warning?: string;
}

/** Cuántas partidas cerradas se guardan (las abiertas, todas). */
const KEEP_CLOSED = 50;

export function createHandStore(opts: { dir?: string; address: string }): HandStore {
  const address = opts.address.toLowerCase();
  const sessions = new Map<string, HandSession>();
  const file = opts.dir ? join(opts.dir, `hand-games-${address}.json`) : undefined;
  let warning: string | undefined;

  if (file) {
    let raw: string | undefined;
    try {
      raw = readFileSync(file, "utf8");
    } catch {
      raw = undefined; // no existe todavía
    }
    if (raw !== undefined) {
      try {
        const parsed = JSON.parse(raw) as { sessions?: HandSession[] };
        for (const s of parsed.sessions ?? []) {
          if (s && typeof s.matchId === "string" && s.record) sessions.set(s.matchId, s);
        }
      } catch {
        warning =
          `the saved hand-played games (${file}) could not be read; starting with none. ` +
          `A game that was in progress there cannot be resumed.`;
        console.error(`arcade1v1-mcp: ${warning}`);
      }
    }
  }

  function save(): void {
    if (!file || !opts.dir) return;
    // Las abiertas siempre; de las cerradas, las últimas KEEP_CLOSED.
    const all = [...sessions.values()];
    const closed = all.filter((s) => s.status !== "playing");
    const drop = new Set(
      closed
        .sort((a, b) => b.startedAt - a.startedAt)
        .slice(KEEP_CLOSED)
        .map((s) => s.matchId),
    );
    for (const id of drop) sessions.delete(id);
    mkdirSync(opts.dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ v: 1, sessions: [...sessions.values()] }), {
      mode: 0o600,
    });
    renameSync(tmp, file);
  }

  return {
    list: () => [...sessions.values()],
    get: (id) => sessions.get(id),
    put(s) {
      sessions.set(s.matchId, s);
      save();
    },
    persistent: file !== undefined,
    dir: opts.dir,
    get warning() {
      return warning;
    },
  };
}
