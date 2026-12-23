// UNA PARTIDA JUGADA A MANO por el modelo, en 2048 o Line Stacker (la ladder gratis,
// juegos con semilla). El registro es solo la semilla y las jugadas: el motor
// se reconstruye desde ahí cada vez (es determinista), así que el registro se
// guarda en disco tal cual y sobrevive a un reinicio del servidor.
//
// Cada jugada se prueba ANTES sobre una reconstrucción aparte: una imposible
// se rechaza con un motivo y el registro no cambia. El replay que sale es el
// mismo formato que verifica el árbitro (verify2048 / verifyTetris).
//
// Funciones puras: sin red, sin reloj, sin disco.
import { Game2048, type Dir, type Replay2048 } from "@arcade1v1/game-sdk/g2048";
import {
  TetrisEngine,
  COLS,
  pieceCells,
  type TetrisAction,
  type ReplayTetris,
} from "@arcade1v1/game-sdk/tetris";
import { describeState } from "@arcade1v1/game-sdk/describe";

/** Los nombres de las piezas por tipo (el orden del motor), para los errores. */
const PIECE_NAMES = ["I", "O", "T", "S", "Z", "J", "L"] as const;

export const HAND_GAMES = ["2048", "tetris"] as const;
export type HandGameId = (typeof HAND_GAMES)[number];

/** Cuántas direcciones de 2048 entran en una sola jugada del modelo. */
export const MAX_DIRECTIONS = 10;

const DIRS: readonly Dir[] = ["left", "right", "up", "down"];

export interface HandRecord {
  game: HandGameId;
  seed: number;
  /** 2048: las direcciones, en orden. */
  moves?: Dir[];
  /** Line Stacker: ticks jugados y las teclas de cada tick (una pieza por tick). */
  ticks?: number;
  inputs?: { t: number; a: TetrisAction }[];
}

/** Una jugada del modelo: direcciones en 2048, una pieza en Line Stacker. */
export type HandMove = { directions: Dir[] } | { rotation: number; column: number };

export function isHandGame(game: string): game is HandGameId {
  return (HAND_GAMES as readonly string[]).includes(game);
}

export function newRecord(game: HandGameId, seed: number): HandRecord {
  return game === "2048" ? { game, seed, moves: [] } : { game, seed, ticks: 0, inputs: [] };
}

function build2048(rec: HandRecord): Game2048 {
  const g = new Game2048(rec.seed);
  for (const m of rec.moves ?? []) g.move(m);
  return g;
}

/** Igual que verifyTetris: las teclas de cada tick, después el tick. (El
 *  verificador descarta las teclas que pasen de 16 por tick; una pieza de acá
 *  usa como mucho 3 giros + 9 pasos + 1 soltada = 13, así que agrupar sin tope
 *  da lo mismo. `groupByTick` no se exporta del game-sdk.) */
function buildTetris(rec: HandRecord): TetrisEngine {
  const g = new TetrisEngine(rec.seed);
  const byTick = new Map<number, TetrisAction[]>();
  for (const { t, a } of rec.inputs ?? []) byTick.set(t, [...(byTick.get(t) ?? []), a]);
  for (let t = 0; t < (rec.ticks ?? 0); t++) {
    for (const a of byTick.get(t) ?? []) g.apply(a);
    g.tick();
    if (g.over) break;
  }
  return g;
}

/** La columna más a la izquierda que ocupa una pieza en una rotación, contada
 *  desde su `x` interno (el borde de su matriz). */
const leftOffset = (type: number, rot: number) =>
  Math.min(...pieceCells(type, rot).map(([, c]) => c));
const widthOf = (type: number, rot: number) => {
  const cs = pieceCells(type, rot).map(([, c]) => c);
  return Math.max(...cs) - Math.min(...cs) + 1;
};

/** Las teclas que dejan la pieza actual en (rotation, column) y la sueltan, o
 *  el motivo por el que no se puede. Corre sobre `g` (una reconstrucción). */
function placePiece(
  g: TetrisEngine,
  rotation: number,
  column: number,
): { acts: TetrisAction[] } | { error: string } {
  const cur = g.cur;
  if (!cur || g.over) return { error: "the game is over" };
  if (!Number.isInteger(rotation) || rotation < 0 || rotation > 3) {
    return { error: `rotation must be 0, 1, 2 or 3 (got ${rotation})` };
  }
  const width = widthOf(cur.type, rotation);
  if (!Number.isInteger(column) || column < 0 || column + width > COLS) {
    return {
      error: `column must be 0–${COLS - width} for ${PIECE_NAMES[cur.type]} in rotation ${rotation} (got ${column})`,
    };
  }
  const acts: TetrisAction[] = [];
  for (let i = 0; i < rotation; i++) {
    const before = cur.rot;
    g.apply("cw");
    acts.push("cw");
    if (cur.rot === before) return { error: `rotation ${rotation} is blocked here` };
  }
  const target = column - leftOffset(cur.type, rotation);
  while (cur.x !== target) {
    const before = cur.x;
    const a: TetrisAction = cur.x > target ? "l" : "r";
    g.apply(a);
    acts.push(a);
    if (cur.x === before) {
      return {
        error: `column ${column} cannot be reached in rotation ${rotation}: the stack is in the way`,
      };
    }
  }
  g.apply("h");
  acts.push("h");
  return { acts };
}

/** Line Stacker: por rotación, las columnas donde la pieza actual puede caer. */
export function placementsOf(rec: HandRecord): { rotation: number; columns: number[] }[] {
  if (rec.game !== "tetris") return [];
  const g0 = buildTetris(rec);
  if (!g0.cur || g0.over) return [];
  const out: { rotation: number; columns: number[] }[] = [];
  for (let rotation = 0; rotation < 4; rotation++) {
    const columns: number[] = [];
    for (let column = 0; column + widthOf(g0.cur.type, rotation) <= COLS; column++) {
      if ("acts" in placePiece(buildTetris(rec), rotation, column)) columns.push(column);
    }
    if (columns.length) out.push({ rotation, columns });
  }
  return out;
}

/** Aplica una jugada. Tira (en inglés, para el modelo) si es imposible, sin
 *  cambiar `rec`. En 2048, una tanda se corta sin error en la primera
 *  dirección que no mueve el tablero o cuando el juego termina (`applied`
 *  dice cuántas entraron); si la PRIMERA no mueve, es un error. */
export function applyMove(rec: HandRecord, move: HandMove): { rec: HandRecord; applied: number } {
  if (rec.game === "2048") {
    if (!("directions" in move)) {
      throw new Error("2048 takes a direction: left, right, up or down");
    }
    const dirs = move.directions;
    if (dirs.length === 0) throw new Error("send at least one direction");
    if (dirs.length > MAX_DIRECTIONS) {
      throw new Error(`send at most ${MAX_DIRECTIONS} directions per move (got ${dirs.length})`);
    }
    const bad = dirs.find((d) => !DIRS.includes(d));
    if (bad !== undefined)
      throw new Error(`unknown direction "${bad}": use left, right, up or down`);
    const g = build2048(rec);
    if (g.over) throw new Error("the game is over");
    const moves = [...(rec.moves ?? [])];
    for (const d of dirs) {
      if (g.over || !g.move(d)) break;
      moves.push(d);
    }
    const applied = moves.length - (rec.moves ?? []).length;
    if (applied === 0) {
      const legal = describeState("2048", g).actions;
      throw new Error(`"${dirs[0]}" does not move the board. Legal now: ${legal.join(", ")}`);
    }
    return { rec: { ...rec, moves }, applied };
  }
  if (!("rotation" in move)) {
    throw new Error("Line Stacker takes one piece per move: rotation (0–3) and column (0–9)");
  }
  const placed = placePiece(buildTetris(rec), move.rotation, move.column);
  if ("error" in placed) {
    const legal = placementsOf(rec)
      .map((p) => `rotation ${p.rotation}: columns ${span(p.columns)}`)
      .join("; ");
    throw new Error(`${placed.error}.${legal ? ` Possible now: ${legal}` : ""}`);
  }
  const t = rec.ticks ?? 0;
  return {
    rec: {
      ...rec,
      ticks: t + 1,
      inputs: [...(rec.inputs ?? []), ...placed.acts.map((a) => ({ t, a }))],
    },
    applied: 1,
  };
}

/** "0–7", o "0, 2, 5–7" si hay huecos. */
function span(cols: number[]): string {
  const parts: string[] = [];
  for (let i = 0; i < cols.length; ) {
    let j = i;
    while (j + 1 < cols.length && cols[j + 1] === cols[j] + 1) j++;
    parts.push(i === j ? `${cols[i]}` : `${cols[i]}–${cols[j]}`);
    i = j + 1;
  }
  return parts.join(", ");
}

/** El texto de Line Stacker del game-sdk (`describeState`) explica y lista las
 *  teclas del motor (l, r, cw…): acá se juega por pieza, así que esas dos
 *  líneas se cambian por la guía de colocaciones. */
function withoutKeyLines(text: string): string {
  return text
    .split("\n")
    .filter((l) => !l.startsWith("Legal actions:") && !l.startsWith("Actions:"))
    .join("\n");
}

/** Una pieza en una rotación, recortada a su caja: "##." / ".##". */
function shapeLines(type: number, rot: number): string[] {
  const cells = pieceCells(type, rot);
  const rs = cells.map(([r]) => r);
  const cs = cells.map(([, c]) => c);
  const [r0, c0] = [Math.min(...rs), Math.min(...cs)];
  const h = Math.max(...rs) - r0 + 1;
  const w = Math.max(...cs) - c0 + 1;
  const grid = Array.from({ length: h }, () => Array(w).fill("."));
  for (const [r, c] of cells) grid[r - r0][c - c0] = "#";
  return grid.map((row) => row.join(""));
}

export interface HandState {
  text: string;
  /** 2048: las direcciones que mueven el tablero. Line Stacker: "rotation:column". */
  legal: string[];
  score: number;
  over: boolean;
}

export function stateOf(rec: HandRecord): HandState {
  if (rec.game === "2048") {
    // El texto oficial del game-sdk: sus jugadas legales son las direcciones
    // que toma make_move.
    const d = describeState("2048", build2048(rec));
    return {
      text: `${d.text}\nMoves so far: ${(rec.moves ?? []).length}`,
      legal: d.actions,
      score: d.score,
      over: d.over,
    };
  }
  const g = buildTetris(rec);
  const d = describeState("tetris", g);
  const placements = placementsOf(rec);
  const lines = [withoutKeyLines(d.text), `Pieces placed: ${rec.ticks ?? 0}`];
  if (g.cur && !g.over) {
    lines.push(
      "Your move places the current piece: pick a rotation (clockwise quarter turns from how it " +
        "appears) and a column (the leftmost board column the piece will occupy); it drops " +
        "straight down from the top. Possible placements:",
    );
    for (const p of placements) {
      lines.push(`  rotation ${p.rotation} → columns ${span(p.columns)}`);
      for (const l of shapeLines(g.cur.type, p.rotation)) lines.push(`      ${l}`);
    }
  }
  return {
    text: lines.join("\n"),
    legal: placements.flatMap((p) => p.columns.map((c) => `${p.rotation}:${c}`)),
    score: d.score,
    over: d.over,
  };
}

/** El replay para el árbitro, en el formato que verifica. */
export function replayOf(rec: HandRecord): Replay2048 | ReplayTetris {
  return rec.game === "2048"
    ? { seed: rec.seed, moves: [...(rec.moves ?? [])] }
    : { seed: rec.seed, ticks: rec.ticks ?? 0, inputs: [...(rec.inputs ?? [])] };
}
