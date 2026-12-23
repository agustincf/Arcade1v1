// Tests unitarios de los 6 motores del arcade y sus verificadores.
//
// Por qué importan: el verificador (`verifyX`) es el corazón del ANTI-TRAMPA.
// El servidor re-juega el replay del jugador y exige que el puntaje coincida.
// Para que eso sea sólido, cada motor tiene que ser DETERMINISTA (misma semilla
// + mismas entradas => mismo puntaje) y el verificador tiene que reproducir
// exactamente el puntaje del intento. Acá lo probamos de forma directa.
//
// Correr: node --import tsx --test packages/game-sdk/test/engines.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";

import { Game2048, verify2048, type Dir, type Replay2048 } from "@arcade1v1/game-sdk/g2048";
import {
  TetrisEngine,
  verifyTetris,
  type TetrisAction,
  type ReplayTetris,
} from "@arcade1v1/game-sdk/tetris";
import {
  FlappyEngine,
  FLAPPY_DT,
  verifyFlappy,
  type ReplayFlappy,
} from "@arcade1v1/game-sdk/flappy";
import {
  RacingEngine,
  RACING_DT,
  verifyRacing,
  type RaceAction,
  type ReplayRacing,
  RACING_RULES_V,
  JUMP_TICKS,
} from "@arcade1v1/game-sdk/racing";
import {
  SnakeEngine,
  verifySnake,
  type ReplaySnake,
  SNAKE_RULES_V,
  COIN_VALUE,
  COIN_LIFE_STEPS,
} from "@arcade1v1/game-sdk/snake";
import {
  InvadersEngine,
  INVADERS_RULES_V,
  verifyInvaders,
  type InvaderAction,
  type ReplayInvaders,
} from "@arcade1v1/game-sdk/invaders";

// --------------------------------------------------------------------------
// Helpers: cada uno juega un intento determinista y devuelve { score, replay }.
// (Mismo patrón que usa el selftest del árbitro, acá aislado por juego.)
// --------------------------------------------------------------------------

function play2048(seed: number): { score: number; replay: Replay2048 } {
  const g = new Game2048(seed);
  const dirs: Dir[] = ["left", "up", "right", "down"];
  const moves: Dir[] = [];
  for (let i = 0; !g.over && i < 4000 && moves.length < 500; i++) {
    if (g.move(dirs[i % 4])) moves.push(dirs[i % 4]);
  }
  return { score: g.score, replay: { seed, moves } };
}

function playTetris(seed: number): { score: number; replay: ReplayTetris } {
  const g = new TetrisEngine(seed);
  const inputs: { t: number; a: TetrisAction }[] = [];
  let t = 0;
  while (!g.over && t < 3000) {
    if (t % 6 === 0) {
      g.apply("h");
      inputs.push({ t, a: "h" });
    }
    g.tick();
    t++;
  }
  return { score: g.score, replay: { seed, ticks: t, inputs } };
}

function playFlappy(seed: number): { score: number; replay: ReplayFlappy } {
  const g = new FlappyEngine(seed);
  const flaps: number[] = [];
  let t = 0;
  while (!g.over && t < 600) {
    if (t % 18 === 0) {
      g.flap();
      flaps.push(t);
    }
    g.update(FLAPPY_DT);
    t++;
  }
  return { score: g.score, replay: { seed, ticks: t, flaps } };
}

function playRacing(seed: number): { score: number; replay: ReplayRacing } {
  const g = new RacingEngine(seed);
  const inputs: { t: number; a: RaceAction }[] = [];
  let t = 0;
  while (!g.over && t < 1200) {
    if (t % 40 === 0) {
      g.moveRight();
      inputs.push({ t, a: "r" });
    } else if (t % 40 === 20) {
      g.moveLeft();
      inputs.push({ t, a: "l" });
    }
    g.update(RACING_DT);
    t++;
  }
  return { score: g.score, replay: { seed, ticks: t, inputs } };
}

function playSnake(seed: number): { score: number; replay: ReplaySnake } {
  const g = new SnakeEngine(seed);
  let t = 0;
  while (!g.over && t < 2000) {
    g.tick();
    t++;
  }
  return { score: g.score, replay: { seed, ticks: t, inputs: [] } };
}

function playInvaders(seed: number): { score: number; replay: ReplayInvaders } {
  const g = new InvadersEngine(seed);
  const inputs: { t: number; a: InvaderAction }[] = [];
  g.apply("r1");
  inputs.push({ t: 0, a: "r1" });
  g.apply("f1");
  inputs.push({ t: 0, a: "f1" });
  let t = 0;
  while (!g.over && t < 3000) {
    g.tick();
    t++;
  }
  return { score: g.score, replay: { seed, ticks: t, inputs } };
}

// --------------------------------------------------------------------------
// Suite parametrizada: las 3 propiedades que el anti-trampa necesita de cada
// juego.  Cada `verify` re-juega el replay y devuelve el puntaje real.
// --------------------------------------------------------------------------

interface GameCase {
  name: string;
  play: (seed: number) => { score: number; replay: unknown };
  verify: (replay: unknown) => number;
  /** Un replay manipulado a mano que NO puede dar el puntaje inflado. */
  tampered: (seed: number) => unknown;
}

const CASES: GameCase[] = [
  {
    name: "2048",
    play: play2048,
    verify: (r) => verify2048(r as Replay2048),
    tampered: (seed) => ({ seed, moves: [] }),
  },
  {
    name: "tetris",
    play: playTetris,
    verify: (r) => verifyTetris(r as ReplayTetris),
    tampered: (seed) => ({ seed, ticks: 5, inputs: [] }),
  },
  {
    name: "flappy",
    play: playFlappy,
    verify: (r) => verifyFlappy(r as ReplayFlappy),
    tampered: (seed) => ({ seed, ticks: 5, flaps: [] }),
  },
  {
    name: "racing",
    play: playRacing,
    verify: (r) => verifyRacing(r as ReplayRacing),
    tampered: (seed) => ({ seed, ticks: 5, inputs: [] }),
  },
  {
    name: "snake",
    play: playSnake,
    verify: (r) => verifySnake(r as ReplaySnake),
    tampered: (seed) => ({ seed, ticks: 5, inputs: [] }),
  },
  {
    name: "invaders",
    play: playInvaders,
    verify: (r) => verifyInvaders(r as ReplayInvaders),
    tampered: (seed) => ({ seed, ticks: 5, inputs: [] }),
  },
];

const SEED = 424242;

for (const c of CASES) {
  test(`${c.name}: determinista (misma semilla => mismo puntaje)`, () => {
    const a = c.play(SEED);
    const b = c.play(SEED);
    assert.equal(a.score, b.score, "el motor debe ser determinista");
  });

  test(`${c.name}: verify reproduce el puntaje del intento`, () => {
    const { score, replay } = c.play(SEED);
    assert.equal(c.verify(replay), score, "verify debe re-jugar y dar el mismo puntaje");
  });

  test(`${c.name}: verify es estable (mismo replay => mismo puntaje)`, () => {
    const { replay } = c.play(SEED);
    assert.equal(c.verify(replay), c.verify(replay));
  });

  test(`${c.name}: un replay manipulado NO da un puntaje inflado`, () => {
    const realScore = c.play(SEED).score;
    const tamperedScore = c.verify(c.tampered(SEED));
    // El replay recortado/vacío produce un puntaje DETERMINISTA y distinto del
    // intento real (jamás el 999999 que pretendería un tramposo).
    assert.notEqual(tamperedScore, 999999);
    assert.ok(
      tamperedScore <= realScore,
      `un replay manipulado (${tamperedScore}) no puede superar al intento real (${realScore})`,
    );
  });
}

// ------------------------- Snake v2: moneda que vence -------------------------
test("snake v2: exporta la versión de reglas 2", () => {
  assert.equal(SNAKE_RULES_V, 2);
  assert.equal(COIN_VALUE, 3);
});

test("snake v2: la moneda aparece, y si nadie la come expira intacta a los N pasos", () => {
  // Jugador quieto (va derecho y wrapea): observamos el ciclo de vida de la
  // moneda contando PASOS (cambios de largo/posición de la cabeza).
  const g = new SnakeEngine(SEED);
  let sawCoin = false;
  let expiredAfter = -1;
  let bornAtStep = -1;
  let steps = 0;
  let prevHead = { ...g.body[0] };
  let prevCoin: { x: number; y: number } | null = null;
  let prevScore = 0;
  for (let t = 0; t < 4000 && !g.over && expiredAfter < 0; t++) {
    g.tick();
    const head = g.body[0];
    const stepped = head.x !== prevHead.x || head.y !== prevHead.y;
    if (stepped) steps += 1;
    prevHead = { ...head };
    if (g.coin && !prevCoin) {
      sawCoin = true;
      bornAtStep = steps;
    }
    if (!g.coin && prevCoin && g.score === prevScore) {
      expiredAfter = steps - bornAtStep; // desapareció sin sumar => expiró
    }
    prevCoin = g.coin ? { ...g.coin } : null;
    prevScore = g.score;
  }
  assert.ok(sawCoin, "en ~300 pasos tiene que aparecer al menos una moneda");
  assert.equal(expiredAfter, COIN_LIFE_STEPS, "la moneda vive exactamente COIN_LIFE_STEPS pasos");
});

test("snake v2: contabilidad — largo y puntaje cierran (fruta +1, moneda +3, ambas alargan)", () => {
  // score = frutas + 3*monedas ; largo = 3 + frutas + monedas
  // => monedas = (score - (largo - 3)) / 2, entero y >= 0 SIEMPRE.
  for (let seed = 1; seed <= 30; seed++) {
    const g = new SnakeEngine(seed);
    for (let t = 0; t < 3000 && !g.over; t++) g.tick();
    const grown = g.body.length - 3;
    const coins = (g.score - grown) / 2;
    assert.ok(
      Number.isInteger(coins) && coins >= 0,
      `seed ${seed}: score ${g.score} / largo ${g.body.length} inconsistentes`,
    );
  }
});

test("snake v2: verify reproduce un replay que declara v", () => {
  const { score, replay } = playSnake(SEED);
  const withV = { ...(replay as object), v: SNAKE_RULES_V } as ReplaySnake;
  assert.equal(verifySnake(withV), score, "verify ignora el campo v y re-simula igual");
});

test("snake v2: la fruta nunca reaparece sobre la moneda viva", () => {
  // Llamamos spawnFood() directo (privado en TS, accesible en runtime) con la
  // moneda clavada en una celda: así el guard se ejercita SIEMPRE, no cuando
  // el azar quiere — sin el fix, este test cae en pocos cientos de tiradas.
  for (let seed = 1; seed <= 5; seed++) {
    const g = new SnakeEngine(seed);
    g.coin = { x: 5, y: 5 };
    const spawnFood = (g as unknown as { spawnFood(): void }).spawnFood.bind(g);
    for (let i = 0; i < 500; i++) {
      spawnFood();
      assert.ok(
        !(g.food.x === 5 && g.food.y === 5),
        `seed ${seed}, tirada ${i}: la fruta cayó sobre la moneda`,
      );
    }
  }
});

// --------------------- Alien Waves v2: se juega en vivo ---------------------------

test("invaders: exporta la versión de reglas 2 (en vivo) y con semilla juega igual que antes", () => {
  assert.equal(INVADERS_RULES_V, 2);
  // Con una semilla (la práctica de la web, las vistas previas) el motor es el
  // de siempre: el mismo intento se re-juega con el mismo puntaje.
  const { score, replay } = playInvaders(SEED);
  assert.equal(verifyInvaders(replay), score);
});

// --------------------- Racing v2: salto, vallas y monedas ---------------------
// (RACING_RULES_V y JUMP_TICKS se agregan al import de racing ya existente al
// tope del archivo; RACING_DT ya está importado — usarlo directo.)

test("racing: exporta la versión de reglas 3 (en vivo) y acepta la acción j", () => {
  assert.equal(RACING_RULES_V, 3);
  const g = new RacingEngine(SEED);
  g.jump();
  assert.ok(g.airborne, "tras jump() el auto está en el aire");
  g.update(RACING_DT);
  assert.ok(g.jumpProgress() > 0 && g.jumpProgress() < 1);
});

test("racing v2: en el aire no se cambia de carril (saltar compromete)", () => {
  const g = new RacingEngine(SEED);
  g.jump();
  g.moveLeft();
  assert.equal(g.carLane, 1, "moveLeft() bloqueado mientras está en el aire");
  // Simular JUMP_TICKS updates para aterrizar
  for (let i = 0; i < JUMP_TICKS; i++) {
    g.update(RACING_DT);
  }
  g.moveLeft();
  assert.equal(g.carLane, 0, "al aterrizar el control vuelve");
});

test("racing v2: saltar una valla salva; sin saltar, mata", () => {
  // Buscamos una semilla donde, jugando quieto, la muerte llega por una VALLA
  // (jumpable) en el carril del auto. Después re-jugamos igual pero saltando
  // EXACTAMENTE en el muerte tick para pasar la valla: el motor debe dejarlo vivo.
  const CAR_Y_TEST = 480 - 80;
  let found = false;
  for (let seed = 1; seed <= 60 && !found; seed++) {
    const a = new RacingEngine(seed);
    let deathTick = -1;
    for (let t = 0; t < 3600 && !a.over; t++) {
      a.update(RACING_DT);
      if (a.over) deathTick = t;
    }
    if (deathTick < 0) continue;
    const killer = a.obstacles.find((o) => o.lane === a.carLane && Math.abs(o.y - CAR_Y_TEST) < 60);
    if (!killer || !killer.jumpable) continue;
    found = true;
    const b = new RacingEngine(seed);
    for (let t = 0; t < 3600 && !b.over; t++) {
      if (t === deathTick) b.jump();
      b.update(RACING_DT);
    }
    assert.ok(
      b.score > a.score,
      `seed ${seed}: saltando la valla debe pasarla y puntuar más (a=${a.score}, b=${b.score})`,
    );
  }
  assert.ok(found, "en 60 semillas tiene que existir una muerte por valla jugando quieto");
});

test("racing v2: monedas suman puntaje pero NO velocidad (speed usa passedCount)", () => {
  // Jugador que barre carriles (para pisar filas de monedas). El test solo
  // discrimina si alguna corrida realmente tomó monedas (score > passedCount):
  // lo exigimos, y en TODAS validamos que la fórmula usa passedCount.
  let sawCoins = false;
  for (let seed = 1; seed <= 20; seed++) {
    const g = new RacingEngine(seed);
    for (let t = 0; t < 3600 && !g.over; t++) {
      if (t % 120 === 0) {
        if ((t / 120) % 2 === 0) g.moveRight();
        else g.moveLeft();
      }
      g.update(RACING_DT);
    }
    if (g.score > g.passedCount) sawCoins = true;
    assert.ok(g.score >= g.passedCount, "score = obstáculos pasados + monedas");
    const expected = Math.min(480, 190 + Math.floor(g.elapsedMs / 8000) * 35 + g.passedCount * 2);
    assert.equal(
      g.speed(),
      expected,
      `seed ${seed}: la velocidad escala con passedCount, no con score`,
    );
  }
  assert.ok(
    sawCoins,
    "en 20 semillas alguna corrida debe haber tomado monedas (si no, el test no prueba nada)",
  );
});

test("racing v2: verify procesa saltos y reproduce el puntaje", () => {
  // Un run con saltos periódicos: verify debe re-simular idéntico.
  const g = new RacingEngine(SEED);
  const inputs: { t: number; a: "l" | "r" | "j" }[] = [];
  let t = 0;
  while (!g.over && t < 3600) {
    if (t % 90 === 0) {
      g.jump();
      inputs.push({ t, a: "j" });
    }
    g.update(RACING_DT);
    t++;
  }
  const replay = { seed: SEED, ticks: t, inputs, v: RACING_RULES_V };
  assert.equal(verifyRacing(replay), g.score);
});
