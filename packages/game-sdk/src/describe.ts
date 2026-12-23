// El estado de cada juego EN TEXTO, para un modelo de lenguaje: lo que hay en
// pantalla dibujado con caracteres, los números que importan para decidir y las
// jugadas válidas en ese momento. Es la pieza para "enchufar un cerebro" a
// cualquiera de los 6 juegos: el cerebro lee `text` y elige entre `actions`.
//
// - Determinista: es una función del estado público del motor, sin reloj ni
//   azar. El mismo estado da siempre el mismo texto.
// - No cambia la partida: solo lee. (Line Stacker consulta la próxima pieza con
//   `peekNextType()`, que con semilla no cambia la secuencia.)
// - En vivo (Pipe Pilot, Carrera, Alien Waves) muestra solo lo que ya está en
//   pantalla: tubos, filas y bombas que ya nacieron. Nunca toca la fuente de
//   azar, ni siquiera lo revelado que el motor todavía no usó.
//
// El texto va en inglés: lo leen modelos y devs de cualquier lado, como el
// resto de la API pública. Las acciones van en los códigos que toman el motor
// y el SDK (`liveStrategy.decide`, los replays).

import { Game2048, SIZE, type Dir } from "./g2048";
import { TetrisEngine, COLS as TETRIS_COLS, ROWS as TETRIS_ROWS, pieceCells } from "./tetris";
import { SnakeEngine, GRID, COIN_VALUE, type SnakeAction } from "./snake";
import { FlappyEngine, FLAPPY_CONST } from "./flappy";
import { RacingEngine, RACING_CONST, LANES } from "./racing";
import { InvadersEngine, INVADERS_CONST, type InvaderAction } from "./invaders";

/** Lo que ve un modelo de lenguaje en un momento de la partida. */
export interface StateDescription {
  game: string;
  /** Multilínea: encabezado, dibujo, números clave y, al final,
   *  `Legal actions: …`. */
  text: string;
  /** Las jugadas válidas AHORA, en los códigos del motor y del SDK. Vacío con
   *  la partida terminada. No hacer nada siempre vale en los juegos por tick. */
  actions: string[];
  score: number;
  over: boolean;
}

export interface DescribeOptions {
  /** El tick de la partida, solo para el encabezado (el motor no siempre lo sabe). */
  tick?: number;
}

/** Arma el texto con la misma forma en los 6 juegos. */
function build(
  game: string,
  head: { title: string; score: number; over: boolean; extras?: string[] },
  body: string[],
  legend: string,
  actions: string[],
  opts: DescribeOptions,
): StateDescription {
  const header = [
    head.title,
    `score ${head.score}`,
    ...(head.extras ?? []),
    ...(opts.tick !== undefined ? [`tick ${opts.tick}`] : []),
    ...(head.over ? ["GAME OVER"] : []),
  ].join(" · ");
  const text = [
    header,
    ...body,
    legend,
    `Legal actions: ${actions.length > 0 ? actions.join(" ") : "none"}`,
  ].join("\n");
  return { game, text, actions, score: head.score, over: head.over };
}

const grid = (rows: number, cols: number, fill = "."): string[][] =>
  Array.from({ length: rows }, () => Array(cols).fill(fill));

const plot = (g: string[][], row: number, col: number, ch: string): void => {
  if (row >= 0 && row < g.length && col >= 0 && col < g[0].length) g[row][col] = ch;
};

// ---- 2048 ----------------------------------------------------------------------

const DIRS_2048: Dir[] = ["left", "right", "up", "down"];

/** La fila o columna `i` del tablero, ordenada desde la pared hacia la que se desliza. */
function line2048(board: number[][], dir: Dir, i: number): number[] {
  if (dir === "left") return board[i].slice();
  if (dir === "right") return board[i].slice().reverse();
  const col = board.map((row) => row[i]);
  return dir === "up" ? col : col.reverse();
}

/** ¿Deslizar hacia la pared mueve algo? Sí si una ficha tiene un hueco o una
 *  igual justo antes (con un hueco antes, ya se mueve; sin huecos, las fichas
 *  quedan juntas y la fusión es con la vecina). */
function lineMoves(line: number[]): boolean {
  for (let j = 1; j < line.length; j++) {
    if (line[j] !== 0 && (line[j - 1] === 0 || line[j - 1] === line[j])) return true;
  }
  return false;
}

export function describe2048(g: Game2048, opts: DescribeOptions = {}): StateDescription {
  const actions = g.over
    ? []
    : DIRS_2048.filter((d) =>
        Array.from({ length: SIZE }, (_, i) => line2048(g.board, d, i)).some(lineMoves),
      );
  const max = Math.max(...g.board.flat());
  const rows = g.board.map((row) =>
    row.map((v) => (v === 0 ? "." : String(v)).padStart(6)).join(""),
  );
  return build(
    "2048",
    { title: "2048", score: g.score, over: g.over, extras: [`max tile ${max}`] },
    [
      `Board (${SIZE}x${SIZE}, . = empty; a move slides every tile and merges equal neighbours):`,
      ...rows,
    ],
    "Actions: left right up down (only moves that change the board are legal; a new 2 or 4 appears after each one)",
    actions,
    opts,
  );
}

// ---- Line Stacker --------------------------------------------------------------------

const PIECE_NAMES = ["I", "O", "T", "S", "Z", "J", "L"];
const KICKS = [0, -1, 1, -2, 2]; // los mismos corrimientos que prueba el motor al rotar

function tetrisCollides(board: number[][], type: number, rot: number, x: number, y: number) {
  for (const [r, c] of pieceCells(type, rot)) {
    const br = y + r;
    const bc = x + c;
    if (bc < 0 || bc >= TETRIS_COLS || br >= TETRIS_ROWS) return true;
    if (br >= 0 && board[br][bc] !== 0) return true;
  }
  return false;
}

export function describeTetris(g: TetrisEngine, opts: DescribeOptions = {}): StateDescription {
  const cur = g.cur;
  const actions: TetrisActionCode[] = [];
  if (!g.over && cur) {
    const free = (rot: number, dx: number) =>
      !tetrisCollides(g.board, cur.type, rot, cur.x + dx, cur.y);
    if (free(cur.rot, -1)) actions.push("l");
    if (free(cur.rot, 1)) actions.push("r");
    if (KICKS.some((k) => free((cur.rot + 1) % 4, k))) actions.push("cw");
    if (KICKS.some((k) => free((cur.rot + 3) % 4, k))) actions.push("ccw");
    actions.push("s", "h");
  }

  const pic = g.board.map((row) => row.map((v) => (v === 0 ? "." : "#")));
  const ghost = g.ghost();
  if (ghost) for (const [r, c] of ghost.cells) if (pic[r]?.[c] === ".") plot(pic, r, c, "+");
  if (cur) {
    for (const [r, c] of pieceCells(cur.type, cur.rot)) plot(pic, cur.y + r, cur.x + c, "@");
  }
  const cols = Array.from({ length: TETRIS_COLS }, (_, c) => String(c % 10)).join("");
  const body = [
    `Board (${TETRIS_ROWS} rows x ${TETRIS_COLS} columns; # = settled, @ = falling piece, + = where it lands):`,
    `    ${cols}`,
    ...pic.map((row, r) => `${String(r).padStart(3)} |${row.join("")}|`),
    `    +${"-".repeat(TETRIS_COLS)}+`,
  ];
  const next = PIECE_NAMES[g.peekNextType()];
  if (cur) {
    body.push(
      `Falling piece: ${PIECE_NAMES[cur.type]} (rotation ${cur.rot}) at column ${cur.x}, row ${cur.y}. Next piece: ${next}.`,
    );
  } else {
    body.push(`No falling piece. Next piece: ${next}.`);
  }
  body.push(`Gravity: one row every ${g.framesPerDrop()} ticks.`);
  return build(
    "tetris",
    {
      title: "Line Stacker",
      score: g.score,
      over: g.over,
      extras: [`lines ${g.lines}`, `level ${g.level}`],
    },
    body,
    "Actions: l / r = shift, cw / ccw = rotate, s = soft drop (+1), h = hard drop (+2 per row); several per tick are allowed; full rows clear (40/100/300/1200 x (level+1))",
    actions,
    opts,
  );
}

type TetrisActionCode = "l" | "r" | "cw" | "ccw" | "s" | "h";

// ---- Snake ---------------------------------------------------------------------

const SNAKE_DIRS: { a: SnakeAction; x: number; y: number; name: string }[] = [
  { a: "u", x: 0, y: -1, name: "up" },
  { a: "d", x: 0, y: 1, name: "down" },
  { a: "l", x: -1, y: 0, name: "left" },
  { a: "r", x: 1, y: 0, name: "right" },
];

export function describeSnake(g: SnakeEngine, opts: DescribeOptions = {}): StateDescription {
  const heading = SNAKE_DIRS.find((d) => d.x === g.dir.x && d.y === g.dir.y) ?? SNAKE_DIRS[3];
  const legal = g.over ? [] : SNAKE_DIRS.filter((d) => d.x !== -g.dir.x || d.y !== -g.dir.y);
  const head = g.body[0];
  const isBody = (x: number, y: number) => g.body.some((s) => s.x === x && s.y === y);

  const pic = grid(GRID, GRID);
  plot(pic, g.food.y, g.food.x, "*");
  if (g.coin) plot(pic, g.coin.y, g.coin.x, "$");
  for (const s of g.body.slice(1)) plot(pic, s.y, s.x, "o");
  plot(pic, head.y, head.x, "H");

  const nextCells = legal.map((d) => {
    const x = (head.x + d.x + GRID) % GRID;
    const y = (head.y + d.y + GRID) % GRID;
    let what = "empty";
    if (isBody(x, y)) what = "body: deadly";
    else if (x === g.food.x && y === g.food.y) what = "fruit (+1)";
    else if (g.coin && x === g.coin.x && y === g.coin.y) what = `coin (+${COIN_VALUE})`;
    return `${d.a} → (${x},${y}) ${what}`;
  });

  const cols = Array.from({ length: GRID }, (_, c) => String(c % 10)).join("");
  const body = [
    `Grid ${GRID}x${GRID}, (x,y) with (0,0) top-left; the edges wrap around. H = head, o = body, * = fruit, $ = coin:`,
    `    ${cols}`,
    ...pic.map((row, r) => `${String(r).padStart(3)} ${row.join("")}`),
    `Head at (${head.x},${head.y}), length ${g.body.length}. Fruit at (${g.food.x},${g.food.y}): +1.`,
  ];
  if (g.coin) {
    body.push(
      `Coin at (${g.coin.x},${g.coin.y}): +${COIN_VALUE}, vanishes in ${g.coinSteps} moves.`,
    );
  }
  body.push(
    `Heading ${heading.name}; next move in ${g.ticksUntilMove} ticks (one cell every ${g.moveEvery()} ticks).`,
  );
  if (nextCells.length > 0) body.push(`Next cell: ${nextCells.join("; ")}.`);
  return build(
    "snake",
    { title: "Snake", score: g.score, over: g.over, extras: [`length ${g.body.length}`] },
    body,
    "Actions: u d l r = turn (reversing is ignored; doing nothing keeps the heading; eating makes you longer)",
    legal.map((d) => d.a),
    opts,
  );
}

// ---- Pipe Pilot --------------------------------------------------------------------

const FLAPPY_CELL = 20;

export function describeFlappy(g: FlappyEngine, opts: DescribeOptions = {}): StateDescription {
  const { WIDTH, HEIGHT, BIRD_X, BIRD_R, PIPE_W, GAP, GROUND_H, GRAVITY, FLAP_VY } = FLAPPY_CONST;
  const rows = HEIGHT / FLAPPY_CELL;
  const cols = WIDTH / FLAPPY_CELL;
  const pic = grid(rows, cols);
  for (let r = 0; r < rows; r++) {
    const cy = r * FLAPPY_CELL + FLAPPY_CELL / 2;
    for (let c = 0; c < cols; c++) {
      const cx = c * FLAPPY_CELL + FLAPPY_CELL / 2;
      if (cy >= HEIGHT - GROUND_H) pic[r][c] = "=";
      else if (
        g.pipes.some(
          (p) => cx >= p.x && cx < p.x + PIPE_W && (cy < p.gapY - GAP / 2 || cy > p.gapY + GAP / 2),
        )
      ) {
        pic[r][c] = "#";
      }
    }
  }
  plot(
    pic,
    Math.min(rows - 1, Math.max(0, Math.floor(g.birdY / FLAPPY_CELL))),
    Math.floor(BIRD_X / FLAPPY_CELL),
    "B",
  );

  const vy = Math.round(g.birdVy);
  const body = [
    `Screen ${WIDTH}x${HEIGHT} px in ${FLAPPY_CELL} px cells (B = bird, # = pipe, = = ground):`,
    ...pic.map((row) => `  ${row.join("")}`),
    `Bird: x ${BIRD_X}, y ${Math.round(g.birdY)} (0 = top; you crash above y ${BIRD_R} or below y ${HEIGHT - GROUND_H - BIRD_R}), vertical speed ${vy > 0 ? "+" : ""}${vy} px/s (positive = falling).`,
  ];
  const next = g.pipes.find((p) => p.x + PIPE_W > BIRD_X - BIRD_R);
  if (next) {
    const top = Math.round(next.gapY - GAP / 2);
    const bottom = Math.round(next.gapY + GAP / 2);
    const ahead = Math.round(next.x - BIRD_X);
    body.push(
      ahead > 0
        ? `Next pipe: ${ahead} px ahead, gap from y ${top} to ${bottom} (center ${Math.round(next.gapY)}).`
        : `Inside a pipe: gap from y ${top} to ${bottom} (center ${Math.round(next.gapY)}).`,
    );
  }
  body.push(`Pipes move left at ${g.pipeSpeed()} px/s.`);
  if (!g.started && !g.over) body.push("Waiting for the first flap: nothing moves until you flap.");
  return build(
    "flappy",
    { title: "Pipe Pilot", score: g.score, over: g.over },
    body,
    `Actions: f = flap (vertical speed becomes ${FLAP_VY} px/s; gravity adds ${GRAVITY} px/s per second); doing nothing is always allowed`,
    g.over ? [] : ["f"],
    opts,
  );
}

// ---- Racing --------------------------------------------------------------------

const RACING_CELL = 40;

/** Obstáculo más cercano por delante en `lane` (distancia + si es saltable). Un
 *  obstáculo a la altura del auto o recién pasando TODAVÍA choca (la ventana de
 *  choque es simétrica): cuenta como peligro a 0 px hasta que sale de ella. */
function nearestObstacle(g: RacingEngine, lane: number) {
  let best: { dist: number; jumpable: boolean } | null = null;
  for (const o of g.obstacles) {
    if (o.lane !== lane) continue;
    const d = g.carY - o.y;
    if (d <= -RACING_CONST.CAR_H) continue;
    const dist = Math.max(0, d);
    if (best === null || dist < best.dist) best = { dist, jumpable: o.jumpable };
  }
  return best;
}

/** Moneda sin tomar más cercana por delante en `lane` (px), o null. */
function nearestCoin(g: RacingEngine, lane: number): number | null {
  let best: number | null = null;
  for (const c of g.coins) {
    if (c.taken || c.lane !== lane) continue;
    const d = g.carY - c.y;
    if (d <= 0) continue;
    if (best === null || d < best) best = d;
  }
  return best;
}

export function describeRacing(g: RacingEngine, opts: DescribeOptions = {}): StateDescription {
  const rows = RACING_CONST.HEIGHT / RACING_CELL;
  const pic = grid(rows, LANES);
  const rowOf = (y: number) => Math.min(rows - 1, Math.max(0, Math.floor(y / RACING_CELL)));
  for (const c of g.coins)
    if (!c.taken && c.y < RACING_CONST.HEIGHT) plot(pic, rowOf(c.y), c.lane, "$");
  for (const o of g.obstacles) {
    if (o.y < RACING_CONST.HEIGHT) plot(pic, rowOf(o.y), o.lane, o.jumpable ? "^" : "X");
  }
  plot(pic, rowOf(g.carY), g.carLane, "A");

  const lanes: string[] = [];
  const coins: string[] = [];
  for (let l = 0; l < LANES; l++) {
    const o = nearestObstacle(g, l);
    if (o === null) lanes.push(`lane ${l}: clear`);
    else
      lanes.push(
        `lane ${l}: ${o.jumpable ? "hurdle" : "solid obstacle"} in ${Math.round(o.dist)} px`,
      );
    const c = nearestCoin(g, l);
    if (c !== null) coins.push(`lane ${l} in ${Math.round(c)} px`);
  }

  const state = g.over
    ? "crashed"
    : g.airborne
      ? "in the air (no lane changes or jumps until you land)"
      : g.jumpReady
        ? "on the ground, jump ready"
        : "on the ground, jump recharging";
  const actions: string[] = [];
  if (!g.over && !g.airborne) {
    if (g.carLane > 0) actions.push("l");
    if (g.carLane < LANES - 1) actions.push("r");
    if (g.jumpReady) actions.push("j");
  }
  const body = [
    `Road: ${LANES} lanes, rows of ${RACING_CELL} px, top = far ahead (X = solid obstacle, ^ = hurdle you can jump, $ = coin, A = your car):`,
    `  ${Array.from({ length: LANES }, (_, l) => l).join(" ")}`,
    ...pic.map((row) => `  ${row.join(" ")}`),
    `Car: lane ${g.carLane} of ${LANES} (0 = left), ${state}.`,
    `Ahead: ${lanes.join("; ")}.`,
  ];
  if (coins.length > 0) body.push(`Coins: ${coins.join(", ")}.`);
  return build(
    "racing",
    { title: "Racing", score: g.score, over: g.over, extras: [`speed ${g.speed()} px/s`] },
    body,
    "Actions: l / r = change lane, j = jump (0.5 s in the air: clears hurdles, not solid obstacles; no lane changes in the air); doing nothing keeps the lane",
    actions,
    opts,
  );
}

// ---- Alien Waves ------------------------------------------------------------

const INV_CELL_W = 10;
const INV_CELL_H = 20;

export function describeInvaders(g: InvadersEngine, opts: DescribeOptions = {}): StateDescription {
  const C = INVADERS_CONST;
  const rows = Math.ceil(C.HEIGHT / INV_CELL_H);
  const cols = Math.ceil(C.WIDTH / INV_CELL_W);
  const pic = grid(rows, cols);
  const cell = (x: number, y: number, ch: string) =>
    plot(pic, Math.floor(y / INV_CELL_H), Math.floor(x / INV_CELL_W), ch);
  const span = (x0: number, w: number, y: number, ch: string) => {
    for (let c = Math.floor(x0 / INV_CELL_W); c <= Math.floor((x0 + w - 1) / INV_CELL_W); c++) {
      plot(pic, Math.floor(y / INV_CELL_H), c, ch);
    }
  };
  for (const s of g.shields) cell(s.x, s.y, "#");
  const aliens = g.aliveAliens();
  for (const a of aliens) span(a.x, C.ALIEN_W, a.y, "W");
  if (g.ufo) span(g.ufo.x, C.UFO_W, C.UFO_Y, "U");
  for (const b of g.bombs) cell(b.x, b.y, "!");
  for (const b of g.bullets) cell(b.x, b.y, "|");
  span(g.playerX - C.PLAYER_W / 2, C.PLAYER_W, C.PLAYER_Y, "A");

  const held = g.held;
  const heldNames = [held.left && "left", held.right && "right", held.fire && "fire"].filter(
    Boolean,
  );
  const lowest = aliens.length > 0 ? Math.max(...aliens.map((a) => a.y + C.ALIEN_H)) : null;
  const threats = g.bombs
    .filter((b) => Math.abs(b.x - g.playerX) <= C.PLAYER_W / 2 + 4 && b.y < C.PLAYER_Y)
    .map((b) => ({ x: b.x, up: Math.round(C.PLAYER_Y - (b.y + C.BOMB_H)) }))
    .sort((a, b) => a.up - b.up);

  const body = [
    `Screen ${C.WIDTH}x${C.HEIGHT} px in ${INV_CELL_W}x${INV_CELL_H} px cells (W = alien, U = UFO, # = shield, ! = bomb, | = your bullet, A = your ship):`,
    ...pic.map((row) => `  ${row.join("")}`),
    `Ship: x ${Math.round(g.playerX)} (from ${C.PLAYER_W / 2} to ${C.WIDTH - C.PLAYER_W / 2}), held: ${heldNames.length > 0 ? heldNames.join(", ") : "nothing"}; bullets in flight: ${g.bullets.length}.`,
    lowest === null
      ? "Aliens: none left (a new wave is coming)."
      : `Aliens: ${aliens.length} left, formation moving ${g.dir > 0 ? "right" : "left"}, lowest at y ${Math.round(lowest)} (they land at y ${C.PLAYER_Y - 4}).`,
    threats.length > 0
      ? `Bombs: ${g.bombs.length} falling; nearest above your ship at x ${Math.round(threats[0].x)}, ${threats[0].up} px up.`
      : `Bombs: ${g.bombs.length} falling, none above your ship.`,
  ];
  if (g.ufo) {
    body.push(
      `UFO crossing at x ${Math.round(g.ufo.x)}, moving ${g.ufo.dir > 0 ? "right" : "left"} (bonus if hit).`,
    );
  }
  const actions: InvaderAction[] = g.over
    ? []
    : [held.left ? "l0" : "l1", held.right ? "r0" : "r1", held.fire ? "f0" : "f1"];
  return build(
    "invaders",
    {
      title: "Alien Waves",
      score: g.score,
      over: g.over,
      extras: [`lives ${g.lives}`, `wave ${g.wave}`],
    },
    body,
    "Actions: l1 / l0 = press / release left, r1 / r0 = press / release right, f1 / f0 = press / release fire (fires automatically while held); keys stay as they are until you change them",
    actions,
    opts,
  );
}

// ---- Cualquier juego -------------------------------------------------------------

/** El estado de `game` en texto. `engine` es el motor de ese juego (el mismo
 *  que recibe `liveStrategy.decide(engine, tick)`). Tira con un juego que no es
 *  de los 6. */
export function describeState(
  game: string,
  engine: unknown,
  opts: DescribeOptions = {},
): StateDescription {
  switch (game) {
    case "2048":
      return describe2048(engine as Game2048, opts);
    case "tetris":
      return describeTetris(engine as TetrisEngine, opts);
    case "snake":
      return describeSnake(engine as SnakeEngine, opts);
    case "flappy":
      return describeFlappy(engine as FlappyEngine, opts);
    case "racing":
      return describeRacing(engine as RacingEngine, opts);
    case "invaders":
      return describeInvaders(engine as InvadersEngine, opts);
    default:
      throw new Error(
        `describeState: unknown game "${game}" (use 2048, tetris, snake, flappy, racing, invaders)`,
      );
  }
}
