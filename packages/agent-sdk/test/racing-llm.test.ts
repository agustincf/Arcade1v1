import { test } from "node:test";
import assert from "node:assert/strict";
import {
  verifyRacing,
  RacingEngine,
  RACING_CONST,
  RACING_RULES_V,
  type ReplayRacing,
} from "@arcade1v1/game-sdk/racing";
import { racingLive } from "@arcade1v1/game-sdk/racing-live";
import { liveActions } from "@arcade1v1/game-sdk/live";
import { describeState } from "@arcade1v1/game-sdk/describe";
import {
  playRacingWithBrain,
  brainLiveStrategy,
  claudeBrain,
  parseAction,
  type Action,
  type Brain,
} from "../examples/play-racing-llm.js";

const CAR_Y = RACING_CONST.HEIGHT - 80; // el motor mantiene CAR_Y privado; misma fórmula

test("parseAction: toma la letra y cae a S ante basura", () => {
  assert.equal(parseAction("L"), "L");
  assert.equal(parseAction("R"), "R");
  assert.equal(parseAction("J"), "J");
  assert.equal(parseAction("S"), "S");
  assert.equal(parseAction(" r \n"), "R"); // whitespace alrededor
  assert.equal(parseAction("l"), "L"); // minúscula
  assert.equal(parseAction("j"), "J"); // minúscula
  assert.equal(parseAction("me muevo a la izquierda"), "S"); // frase → default seguro
  assert.equal(parseAction(""), "S"); // vacío → default
});

test("playRacingWithBrain: el replay del cerebro pasa la verificación del árbitro", async () => {
  const seed = 987654;
  // Cerebro falso DETERMINISTA (alterna L/R/S). No toca la red ni el LLM: prueba
  // la propiedad central sin API key. El juego es determinista, así que el orden
  // de decisiones es fijo y el replay es reproducible.
  let i = 0;
  const cycle: Action[] = ["L", "R", "S"];
  const brain: Brain = async () => cycle[i++ % cycle.length];

  const { score, replay } = await playRacingWithBrain(seed, brain);

  // El árbitro re-simula seed + inputs; el puntaje declarado DEBE coincidir.
  assert.equal(verifyRacing(replay as ReplayRacing), score);
  assert.equal(replay.seed, seed, "el replay usa la semilla de la partida");
  assert.ok(replay.inputs.length > 0, "un cerebro que se mueve deja inputs en el replay");
  // Sin esto el árbitro rechaza el envío ANTES de re-simular (versión de reglas).
  assert.equal(replay.v, RACING_RULES_V, "el replay declara la versión de reglas vigente");
});

test("playRacingWithBrain: un cerebro que siempre sigue también verifica", async () => {
  const seed = 424242;
  const brain: Brain = async () => "S";
  const { score, replay } = await playRacingWithBrain(seed, brain);
  assert.equal(verifyRacing(replay as ReplayRacing), score);
  assert.equal(replay.inputs.length, 0, "seguir de largo no registra movimientos");
});

test("playRacingWithBrain: un cerebro que decide J salta y el replay igual verifica", async () => {
  const seed = 13;
  // Cerebro que siempre pide saltar: alcanza para probar que "J" se traduce en
  // g.jump() + un input {a:"j"} grabado, y que el replay resultante (con vallas
  // saltadas y quizás algún choque contra un sólido) re-simula el MISMO puntaje.
  const brain: Brain = async () => "J";
  const { score, replay } = await playRacingWithBrain(seed, brain, { maxTicks: 3000 });

  assert.ok(
    replay.inputs.some((inp) => inp.a === "j"),
    "un cerebro que siempre salta deja al menos un input 'j' en el replay",
  );
  assert.equal(
    verifyRacing(replay as ReplayRacing),
    score,
    "el árbitro re-simula el mismo puntaje",
  );
});

test("brainLiveStrategy: el cerebro recibe el estado oficial en texto (describeState)", async () => {
  const g = new RacingEngine(1);
  g.carLane = 1;
  g.obstacles.length = 0;
  // Un sólido 120 px adelante en el carril del auto: es un punto de decisión.
  g.obstacles.push({ lane: 1, y: CAR_Y - 120, kind: 0, jumpable: false, passed: false });
  g.coins.length = 0;
  const expected = describeState("racing", g).text;
  const seen: string[] = [];
  const strategy = brainLiveStrategy(async (state) => {
    seen.push(state);
    return "L";
  });
  assert.equal(await strategy.decide(g, 0), "l");
  assert.deepEqual(seen, [expected], "una consulta, con el texto oficial tal cual");
  assert.match(seen[0], /Legal actions: l r j/);
});

test("brainLiveStrategy: en vivo el cerebro decide lo mismo que de corrido, con los mismos estados", async () => {
  const seed = 987654;
  const cycle: Action[] = ["L", "R", "S", "J"];
  const brainFrom = (): Brain => {
    let i = 0;
    return async () => cycle[i++ % cycle.length];
  };
  const batch = await playRacingWithBrain(seed, brainFrom(), { maxTicks: 3000 });
  const live = brainLiveStrategy(brainFrom(), { maxTicks: 3000 });
  const g = new RacingEngine(seed);
  const inputs: { t: number; a: string }[] = [];
  for (let t = 0; t < live.maxTicks && !g.over; t++) {
    const acts = liveActions(racingLive, await live.decide(g, t));
    for (const a of acts) inputs.push({ t, a });
    racingLive.step(g, acts);
  }
  assert.ok(inputs.length > 0, "el cerebro se mueve");
  assert.deepEqual(inputs, batch.replay.inputs);
  assert.equal(g.score, batch.score);
});

/** Un cliente de Anthropic de mentira: guarda cada pedido y contesta lo que se le dé. */
function fakeAnthropic(reply: { stop_reason: string; content: unknown[] }) {
  const calls: Record<string, unknown>[] = [];
  const client = {
    beta: {
      messages: {
        create: async (params: Record<string, unknown>) => {
          calls.push(params);
          return reply;
        },
      },
    },
  };
  return { client: client as unknown as Parameters<typeof claudeBrain>[0], calls };
}

test("claudeBrain: le pide UNA letra a Claude Opus 5.5 con poco esfuerzo y respaldo ante un rechazo", async () => {
  const { client, calls } = fakeAnthropic({
    stop_reason: "end_turn",
    content: [
      { type: "thinking", thinking: "" },
      { type: "text", text: "L" },
    ],
  });
  assert.equal(await claudeBrain(client)("estado"), "L");
  const p = calls[0];
  assert.equal(p.model, "claude-opus-5-5", "el modelo por defecto es el vigente");
  assert.deepEqual(p.output_config, { effort: "low" }, "decidir un carril no necesita más");
  assert.equal(
    p.thinking,
    undefined,
    "en Opus 5.5 el razonamiento no se apaga: se baja el esfuerzo",
  );
  assert.ok(Number(p.max_tokens) >= 1024, "el razonamiento cuenta dentro de max_tokens");
  assert.deepEqual(p.betas, ["server-side-fallback-2026-06-01"]);
  assert.deepEqual(p.fallbacks, [{ model: "claude-opus-4-8" }]);
});

test("claudeBrain: un rechazo o una respuesta sin texto es S (seguir)", async () => {
  const refused = fakeAnthropic({ stop_reason: "refusal", content: [{ type: "text", text: "L" }] });
  assert.equal(await claudeBrain(refused.client)("estado"), "S");
  const empty = fakeAnthropic({
    stop_reason: "max_tokens",
    content: [{ type: "thinking", thinking: "" }],
  });
  assert.equal(await claudeBrain(empty.client)("estado"), "S");
});

test("claudeBrain: con un modelo sin respaldo del servidor (Haiku 5.5) no pide fallbacks", async () => {
  const { client, calls } = fakeAnthropic({
    stop_reason: "end_turn",
    content: [{ type: "text", text: "R" }],
  });
  assert.equal(await claudeBrain(client, "claude-haiku-5-5")("estado"), "R");
  assert.equal(calls[0].model, "claude-haiku-5-5");
  assert.equal(calls[0].fallbacks, undefined);
  assert.equal(calls[0].betas, undefined);
});
