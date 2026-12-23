// El árbitro en vivo LOCAL: las reglas de apps/server/src/live.ts en memoria,
// para que un dev pruebe su política en vivo en su máquina (el banco de
// pruebas del agent-sdk lo usa). Jugar contra él da lo mismo que jugar de
// corrido con la misma fuente, y rechaza lo mismo que el árbitro real.
//
// Correr: node --import tsx --test packages/game-sdk/test/live-local.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_COMMIT_TICKS, type LiveDecision, type LiveGame } from "@arcade1v1/game-sdk/live";
import { playLive } from "@arcade1v1/game-sdk/live-play";
import { localLiveArbiter } from "@arcade1v1/game-sdk/live-local";
import { flappyLive } from "@arcade1v1/game-sdk/flappy-live";
import { racingLive } from "@arcade1v1/game-sdk/racing-live";
import { invadersLive } from "@arcade1v1/game-sdk/invaders-live";
import type { FlappyEngine } from "@arcade1v1/game-sdk/flappy";
import type { RacingEngine } from "@arcade1v1/game-sdk/racing";
import type { InvadersEngine } from "@arcade1v1/game-sdk/invaders";
import { secretFor, batchLive, flapPolicy } from "./live-fixtures";
import { oracleAction } from "./racing-oracle";

const invadersPolicy = (g: InvadersEngine, t: number): LiveDecision => {
  if (t === 0) return "f1";
  const target = g.aliveAliens()[0]?.x ?? 160;
  if (g.playerX < target - 4) return g.held.right ? null : ["l0", "r1"];
  if (g.playerX > target + 4) return g.held.left ? null : ["r0", "l1"];
  return g.held.left || g.held.right ? ["l0", "r0"] : null;
};

const CASES: [string, LiveGame<any>, (g: any, t: number) => LiveDecision][] = [
  ["flappy", flappyLive, (g: FlappyEngine, t: number) => flapPolicy(g, t)],
  ["racing", racingLive, (g: RacingEngine) => oracleAction(g)],
  ["invaders", invadersLive, invadersPolicy],
];

for (const [name, game, decide] of CASES) {
  test(`${name}: jugar contra el árbitro local da lo mismo que jugar de corrido`, async () => {
    for (let n = 1; n <= 10; n++) {
      const arb = localLiveArbiter(game, secretFor(n));
      const live = await playLive(game, {
        start: arb.start,
        decide,
        commit: arb.commit,
        maxTicks: 4_000,
      });
      assert.deepEqual(live, batchLive(game, secretFor(n), decide, 4_000), `secreto ${n}`);
    }
  });
}

const status = (e: unknown) => (e as { status?: number }).status;

test("un compromiso desde otro tick es un conflicto con el tick del árbitro", async () => {
  // En Alien Waves el primer bloque de azar se revela de entrada (tick 0).
  const arb = localLiveArbiter(invadersLive, secretFor(1));
  const reply = await arb.commit({ from: 5, to: 10, inputs: [], have: 0 });
  assert.equal(reply.conflict, true);
  assert.equal(reply.tick, 0);
  assert.deepEqual(reply.reveal, arb.start.reveal, "reenvía lo revelado desde `have`");
});

test("jugadas fuera del tramo, de más o un tramo demasiado largo se rechazan con status 400", async () => {
  const arb = localLiveArbiter(racingLive, secretFor(1));
  await assert.rejects(
    arb.commit({ from: 0, to: 10, inputs: [{ t: 12, a: "l" }], have: 0 }),
    (e) => status(e) === 400,
  );
  await assert.rejects(
    arb.commit({ from: 0, to: 10, inputs: [{ t: 1, a: "x" }], have: 0 }),
    (e) => status(e) === 400,
  );
  // El tope de la Carrera a los 100 ticks es 100/4 + 64 = 89 jugadas (3 por tick como mucho).
  const tooMany = Array.from({ length: 90 }, (_, i) => ({ t: Math.floor(i / 3), a: "l" }));
  await assert.rejects(
    arb.commit({ from: 0, to: 100, inputs: tooMany, have: 0 }),
    (e) => status(e) === 400 && /too many inputs/.test((e as Error).message),
  );
  await assert.rejects(
    arb.commit({ from: 0, to: MAX_COMMIT_TICKS + 1, inputs: [], have: 0 }),
    (e) => status(e) === 400,
  );
});

test("con final cierra el intento y después responde cerrado con el mismo puntaje", async () => {
  const arb = localLiveArbiter(racingLive, secretFor(2));
  const closed = await arb.commit({ from: 0, to: 30, inputs: [], have: 0, final: true });
  assert.equal(closed.conflict, undefined);
  assert.equal(closed.conflict === undefined && closed.over, true);
  const again = await arb.commit({ from: 30, to: 60, inputs: [], have: 0 });
  assert.equal(again.conflict === undefined && again.over, true);
  assert.equal(again.tick, 30);
});

test("guarda las jugadas aplicadas en orden", async () => {
  const arb = localLiveArbiter(racingLive, secretFor(3));
  await arb.commit({ from: 0, to: 10, inputs: [{ t: 2, a: "l" }], have: 0 });
  assert.deepEqual(arb.inputs(), [{ t: 2, a: "l" }]);
});
