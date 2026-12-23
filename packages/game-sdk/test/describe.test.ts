// El estado de cada juego en texto, para un modelo de lenguaje: el dibujo, los
// números clave y las jugadas válidas en ese momento. Determinista, no cambia
// la partida y, en vivo, no mira azar que todavía no está en pantalla.
//
// Correr: node --import tsx --test packages/game-sdk/test/describe.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { Game2048, type Dir } from "@arcade1v1/game-sdk/g2048";
import { TetrisEngine, type TetrisAction } from "@arcade1v1/game-sdk/tetris";
import { SnakeEngine, type SnakeAction } from "@arcade1v1/game-sdk/snake";
import { FlappyEngine, FLAPPY_DT } from "@arcade1v1/game-sdk/flappy";
import { RacingEngine, RACING_CONST, RACING_DT } from "@arcade1v1/game-sdk/racing";
import { InvadersEngine, type InvaderAction } from "@arcade1v1/game-sdk/invaders";
import { BufferedRandom } from "@arcade1v1/game-sdk/live";
import {
  describeState,
  describe2048,
  describeTetris,
  describeSnake,
  describeFlappy,
  describeRacing,
  describeInvaders,
} from "@arcade1v1/game-sdk/describe";

const CAR_Y = RACING_CONST.HEIGHT - 80; // el motor mantiene CAR_Y privado; misma fórmula

// ---- 2048 ----------------------------------------------------------------------

test("2048: dibuja la grilla y solo ofrece las direcciones que cambian el tablero", () => {
  const g = new Game2048(1);
  g.board = [
    [2, 4, 8, 16],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  const d = describe2048(g);
  assert.match(d.text, /2\s+4\s+8\s+16/);
  assert.deepEqual(d.actions, ["down"]);
  assert.match(d.text, /Legal actions: down$/m);
});

test("2048: una fusión posible habilita la dirección aunque no haya huecos", () => {
  const g = new Game2048(1);
  g.board = [
    [2, 2, 4, 8],
    [4, 8, 16, 32],
    [8, 16, 32, 64],
    [16, 32, 64, 128],
  ];
  assert.deepEqual(describe2048(g).actions, ["left", "right"]);
});

test("2048: con la partida terminada no hay jugadas", () => {
  const g = new Game2048(1);
  g.over = true;
  const d = describe2048(g);
  assert.deepEqual(d.actions, []);
  assert.equal(d.over, true);
  assert.match(d.text, /Legal actions: none/);
});

// ---- Line Stacker --------------------------------------------------------------------

test("Line Stacker: pieza contra la pared izquierda no ofrece l; dibuja la pieza y la próxima", () => {
  const g = new TetrisEngine(3);
  g.cur = { type: 1, rot: 0, x: 0, y: 5 }; // la O, pegada a la izquierda
  const d = describeTetris(g);
  assert.deepEqual(d.actions, ["r", "cw", "ccw", "s", "h"]);
  assert.match(d.text, /\|@@\.{8}\|/, "la O ocupa las dos primeras columnas");
  assert.match(d.text, /Falling piece: O/);
  assert.match(d.text, /Next piece: [IOTSZJL]\b/);
  assert.match(d.text, /\+\+/, "marca dónde cae la pieza");
});

test("Line Stacker: sin pieza (terminada) no hay jugadas", () => {
  const g = new TetrisEngine(3);
  g.over = true;
  g.cur = null;
  assert.deepEqual(describeTetris(g).actions, []);
});

// ---- Snake ---------------------------------------------------------------------

test("Snake: ofrece las tres direcciones que no son reversa y dice hacia dónde va", () => {
  const g = new SnakeEngine(1);
  const d = describeSnake(g);
  assert.deepEqual(d.actions, ["u", "d", "r"]);
  assert.match(d.text, /Heading right/);
  assert.match(d.text, /H/);
  assert.match(d.text, /\*/, "dibuja la fruta");
});

test("Snake: avisa qué dirección choca contra el cuerpo", () => {
  const g = new SnakeEngine(1);
  g.body = [
    { x: 5, y: 5 },
    { x: 4, y: 5 },
    { x: 4, y: 4 },
    { x: 5, y: 4 },
    { x: 6, y: 4 },
  ];
  const d = describeSnake(g);
  assert.match(d.text, /u → \(5,4\) body: deadly/);
  assert.doesNotMatch(d.text, /d → \(5,6\) body/);
});

// ---- Pipe Pilot --------------------------------------------------------------------

test("Pipe Pilot: antes del primer aleteo lo dice, y aletear siempre vale", () => {
  const g = new FlappyEngine(1);
  const d = describeFlappy(g);
  assert.deepEqual(d.actions, ["f"]);
  assert.match(d.text, /Waiting for the first flap/);
  assert.match(d.text, /B/);
});

test("Pipe Pilot: describe el próximo tubo con su distancia y su hueco", () => {
  const g = new FlappyEngine(1);
  g.pipes = [{ x: 205, gapY: 200, passed: false }];
  const d = describeFlappy(g);
  assert.match(d.text, /Next pipe: 135 px ahead/);
  assert.match(d.text, /gap from y 121 to 279/);
});

test("Pipe Pilot: terminada, sin jugadas", () => {
  const g = new FlappyEngine(1);
  g.over = true;
  assert.deepEqual(describeFlappy(g).actions, []);
});

// ---- Racing (lo que describía el ejemplo con LLM, ahora oficial) ---------------

test("Racing: carril actual, distancia por carril, y un obstáculo a la altura no es 'despejado'", () => {
  const g = new RacingEngine(1);
  g.carLane = 1;
  g.obstacles.length = 0;
  g.obstacles.push({ lane: 0, y: CAR_Y - 120, kind: 0, jumpable: false, passed: false });
  g.obstacles.push({ lane: 2, y: CAR_Y, kind: 0, jumpable: false, passed: false });
  const d = describeRacing(g);
  assert.match(d.text, /lane 1 of 3/);
  assert.match(d.text, /lane 0: solid obstacle in 120 px/);
  assert.match(d.text, /lane 1: clear/);
  assert.match(d.text, /lane 2: solid obstacle in 0 px/);
  assert.deepEqual(d.actions, ["l", "r", "j"]);
});

test("Racing: distingue una valla saltable de un sólido y dibuja los dos", () => {
  const g = new RacingEngine(1);
  g.carLane = 1;
  g.obstacles.length = 0;
  g.obstacles.push({ lane: 0, y: CAR_Y - 90, kind: 0, jumpable: true, passed: false });
  g.obstacles.push({ lane: 2, y: CAR_Y - 90, kind: 0, jumpable: false, passed: false });
  const d = describeRacing(g);
  assert.match(d.text, /lane 0: hurdle in 90 px/);
  assert.match(d.text, /lane 2: solid obstacle in 90 px/);
  assert.match(d.text, /\^/);
  assert.match(d.text, /X/);
  assert.match(d.text, /A/);
});

test("Racing: en el aire no hay jugadas, y con el salto enfriándose no se ofrece j", () => {
  const g = new RacingEngine(1);
  g.carLane = 1;
  g.jump();
  const air = describeRacing(g);
  assert.deepEqual(air.actions, []);
  assert.match(air.text, /in the air/);

  for (let t = 0; t < 30; t++) g.update(RACING_DT); // aterriza: enfriamiento del salto
  assert.equal(g.airborne, false);
  assert.equal(g.jumpReady, false);
  assert.deepEqual(describeRacing(g).actions, ["l", "r"]);
});

test("Racing: en el carril de la izquierda no se ofrece l", () => {
  const g = new RacingEngine(1);
  g.carLane = 0;
  assert.deepEqual(describeRacing(g).actions, ["r", "j"]);
});

test("Racing: reporta la moneda suelta más cercana y no las ya tomadas", () => {
  const g = new RacingEngine(1);
  g.carLane = 1;
  g.obstacles.length = 0;
  g.coins.length = 0;
  g.coins.push({ lane: 2, y: CAR_Y - 80, taken: false });
  g.coins.push({ lane: 0, y: CAR_Y - 200, taken: true });
  const d = describeRacing(g);
  assert.match(d.text, /Coins: lane 2 in 80 px/);
  assert.doesNotMatch(d.text, /lane 0 in/);
});

// ---- Alien Waves ------------------------------------------------------------------

test("Alien Waves: apretar lo suelto y soltar lo apretado; dibuja aliens y nave", () => {
  const g = new InvadersEngine(1);
  assert.deepEqual(describeInvaders(g).actions, ["l1", "r1", "f1"]);
  g.apply("f1");
  const d = describeInvaders(g);
  assert.deepEqual(d.actions, ["l1", "r1", "f0"]);
  assert.match(d.text, /lives 3/);
  assert.match(d.text, /held: fire/);
  assert.match(d.text, /W/);
  assert.match(d.text, /A/);
});

test("Alien Waves: terminada, sin jugadas", () => {
  const g = new InvadersEngine(1);
  g.over = true;
  assert.deepEqual(describeInvaders(g).actions, []);
});

// ---- Comunes -------------------------------------------------------------------

test("describeState despacha por juego, pone el tick en el encabezado y rechaza un juego desconocido", () => {
  const d = describeState("snake", new SnakeEngine(1), { tick: 42 });
  assert.equal(d.game, "snake");
  assert.match(d.text.split("\n")[0], /tick 42/);
  assert.equal(d.score, 0);
  assert.equal(d.over, false);
  assert.throws(() => describeState("chess", {}), /unknown game/);
});

/** Pasos de cada juego para los tests de "no cambia la partida": una secuencia
 *  de jugadas pseudoaleatoria fija, aplicada sobre el motor con semilla. */
const GAMES: Record<
  string,
  { make(): unknown; step(g: any, r: number): void; state(g: any): unknown }
> = {
  "2048": {
    make: () => new Game2048(7),
    step: (g: Game2048, r) => g.move((["left", "up", "right", "down"] as Dir[])[r % 4]),
    state: (g: Game2048) => [g.board, g.score, g.over],
  },
  tetris: {
    make: () => new TetrisEngine(7),
    step: (g: TetrisEngine, r) => {
      if (r % 5 === 0) g.apply((["l", "r", "cw", "h"] as TetrisAction[])[r % 4]);
      g.tick();
    },
    state: (g: TetrisEngine) => [g.render(), g.score, g.lines, g.over, g.nextPieceMatrix()],
  },
  snake: {
    make: () => new SnakeEngine(7),
    step: (g: SnakeEngine, r) => {
      if (r % 9 === 0) g.apply((["u", "l", "d", "r"] as SnakeAction[])[r % 4]);
      g.tick();
    },
    state: (g: SnakeEngine) => [g.body, g.food, g.coin, g.score, g.over],
  },
  flappy: {
    make: () => new FlappyEngine(7),
    step: (g: FlappyEngine, r) => {
      if (r % 23 === 0 || g.birdY > 300) g.flap();
      g.update(FLAPPY_DT);
    },
    state: (g: FlappyEngine) => [g.pipes, g.birdY, g.score, g.over],
  },
  racing: {
    make: () => new RacingEngine(7),
    step: (g: RacingEngine, r) => {
      if (r % 17 === 0) [() => g.moveLeft(), () => g.moveRight(), () => g.jump()][r % 3]();
      g.update(RACING_DT);
    },
    state: (g: RacingEngine) => [g.obstacles, g.coins, g.carLane, g.score, g.over],
  },
  invaders: {
    make: () => new InvadersEngine(7),
    step: (g: InvadersEngine, r) => {
      if (r % 13 === 0) g.apply((["l1", "l0", "r1", "r0", "f1"] as InvaderAction[])[r % 5]);
      g.tick();
    },
    state: (g: InvadersEngine) => [g.aliveAliens(), g.bombs, g.playerX, g.score, g.lives],
  },
};

function lcg(seed: number) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0);
}

for (const [game, def] of Object.entries(GAMES)) {
  test(`${game}: describir en cada paso no cambia la partida`, () => {
    const plain = def.make();
    const watched = def.make();
    const r1 = lcg(99);
    const r2 = lcg(99);
    for (let i = 0; i < 2_000; i++) {
      def.step(plain, r1());
      describeState(game, watched);
      def.step(watched, r2());
    }
    assert.deepEqual(def.state(watched), def.state(plain));
  });

  test(`${game}: determinista — mismas jugadas, mismo texto`, () => {
    const a = def.make();
    const b = def.make();
    const r1 = lcg(5);
    const r2 = lcg(5);
    for (let i = 0; i < 600; i++) {
      def.step(a, r1());
      def.step(b, r2());
    }
    assert.equal(describeState(game, a).text, describeState(game, b).text);
  });
}

// ---- En vivo: solo lo que ya está en pantalla ------------------------------------

/** Una fuente con `n` valores revelados de entrada. */
function buffered(n: number): BufferedRandom {
  const b = new BufferedRandom();
  b.push(Array.from({ length: n }, (_, i) => ((i * 7919) % 1000) / 1000));
  return b;
}

test("en vivo: describir no consume azar revelado y no cambia con valores revelados de más", () => {
  const engines: [string, BufferedRandom, unknown][] = [];
  const fb = buffered(20);
  const flappy = new FlappyEngine(fb);
  flappy.flap();
  for (let t = 0; t < 120; t++) flappy.update(FLAPPY_DT);
  engines.push(["flappy", fb, flappy]);
  const rb = buffered(20);
  const racing = new RacingEngine(rb);
  for (let t = 0; t < 200; t++) racing.update(RACING_DT);
  engines.push(["racing", rb, racing]);
  const ib = buffered(20);
  const invaders = new InvadersEngine(ib);
  for (let t = 0; t < 200; t++) invaders.tick();
  engines.push(["invaders", ib, invaders]);

  for (const [game, src, engine] of engines) {
    const before = src.available;
    const text = describeState(game, engine).text;
    assert.equal(src.available, before, `${game}: no consume`);
    src.push([0.5, 0.25, 0.75, 0.1, 0.9]);
    assert.equal(describeState(game, engine).text, text, `${game}: lo revelado de más no se ve`);
  }
});
