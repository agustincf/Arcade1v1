// TEMPORAL — REEMPLAZAR por `describeState` de `@arcade1v1/game-sdk/describe`
// (la sesión del SDK "estado en texto + banco de pruebas" la suma en game-sdk
// 0.9.0 / agent-sdk 0.10.0). Copia su firma para que el cambio sea solo el
// import: `describeState(game, engine, { tick }) → { game, text, actions,
// score, over }`. Cubre solo lo que juega el MCP a mano: 2048 y Tetris.
//
// Al reemplazarla, ojo con Tetris: la del SDK termina el texto con una línea
// "Legal actions: l r cw …" (las teclas del motor). El MCP no juega tecla por
// tecla sino pieza por pieza (rotación + columna), así que `hand-game.ts` le
// saca esa línea y suma la suya (ver `withoutActionsLine`).
import { Game2048, SIZE, type Dir } from "@arcade1v1/game-sdk/g2048";
import { TetrisEngine, COLS, ROWS } from "@arcade1v1/game-sdk/tetris";

export interface StateDescription {
  game: string;
  /** Multilínea, en inglés: encabezado, dibujo ASCII, números clave y una
   *  última línea "Legal actions: …". */
  text: string;
  /** Las jugadas válidas AHORA, en los códigos del motor. */
  actions: string[];
  score: number;
  over: boolean;
}

/** Los nombres de las piezas de Tetris, por tipo (el orden de BASE_SHAPES). */
export const PIECE_NAMES = ["I", "O", "T", "S", "Z", "J", "L"] as const;

const DIRS: Dir[] = ["left", "right", "up", "down"];

/** ¿Mover en `dir` cambia el tablero? Puro: no toca el motor (ni su azar). */
export function movesBoard(board: number[][], dir: Dir): boolean {
  const lines: number[][] = [];
  for (let i = 0; i < SIZE; i++) {
    const row = board[i].slice();
    const col = board.map((r) => r[i]);
    if (dir === "left") lines.push(row);
    else if (dir === "right") lines.push(row.reverse());
    else if (dir === "up") lines.push(col);
    else lines.push(col.reverse());
  }
  // Una línea cambia si hay un hueco antes de una ficha o dos iguales juntas
  // (sin contar huecos), mirando en la dirección del movimiento.
  return lines.some((line) => {
    const tiles = line.filter((v) => v !== 0);
    if (tiles.some((_, i) => i + 1 < tiles.length && tiles[i] === tiles[i + 1])) return true;
    return line.some((v, i) => v !== 0 && line.slice(0, i).some((w) => w === 0));
  });
}

function describe2048(g: Game2048): StateDescription {
  const actions = g.over ? [] : DIRS.filter((d) => movesBoard(g.board, d));
  const width = Math.max(4, ...g.board.flat().map((v) => String(v).length));
  const sep =
    "+" +
    Array(SIZE)
      .fill("-".repeat(width + 2))
      .join("+") +
    "+";
  const rows = g.board.map(
    (r) => "|" + r.map((v) => ` ${(v === 0 ? "." : String(v)).padStart(width)} `).join("|") + "|",
  );
  const text = [
    `2048 — score ${g.score}${g.over ? " — GAME OVER" : ""}`,
    sep,
    ...rows.flatMap((r) => [r, sep]),
    `Legal actions: ${actions.length ? actions.join(", ") : "none"}`,
  ].join("\n");
  return { game: "2048", text, actions, score: g.score, over: g.over };
}

function describeTetris(g: TetrisEngine): StateDescription {
  const actions = g.over || !g.cur ? [] : ["l", "r", "cw", "ccw", "s", "h"];
  const shown = g.render();
  // La pieza que cae se dibuja con @; lo ya fijo con #.
  const falling = new Set<string>();
  if (g.cur) {
    const base = g.board;
    shown.forEach((row, r) =>
      row.forEach((v, c) => {
        if (v !== 0 && base[r][c] === 0) falling.add(`${r},${c}`);
      }),
    );
  }
  const header = "   " + Array.from({ length: COLS }, (_, c) => String(c % 10)).join("");
  const rows = shown.map(
    (row, r) =>
      String(r).padStart(2) +
      " " +
      row.map((v, c) => (v === 0 ? "." : falling.has(`${r},${c}`) ? "@" : "#")).join(""),
  );
  const text = [
    `Tetris — score ${g.score}, lines ${g.lines}, level ${g.level}${g.over ? " — GAME OVER" : ""}`,
    `Board: ${ROWS} rows × ${COLS} columns, row 0 is the top. # = filled, @ = the falling piece, . = empty.`,
    header,
    ...rows,
    ...(g.cur ? [`Current piece: ${PIECE_NAMES[g.cur.type]}`] : []),
    `Next piece: ${PIECE_NAMES[g.peekNextType()]}`,
    `Legal actions: ${actions.length ? actions.join(" ") : "none"}`,
  ].join("\n");
  return { game: "tetris", text, actions, score: g.score, over: g.over };
}

export function describeState(
  game: string,
  engine: unknown,
  _opts: { tick?: number } = {},
): StateDescription {
  if (game === "2048") return describe2048(engine as Game2048);
  if (game === "tetris") return describeTetris(engine as TetrisEngine);
  throw new Error(`describeState (MCP, temporary): ${game} is not supported`);
}
