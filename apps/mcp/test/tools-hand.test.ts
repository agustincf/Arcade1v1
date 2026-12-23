// "JUGÁ VOS": el modelo juega 2048 o Line Stacker jugada por jugada (start_game,
// game_state, make_move, submit_game). Empareja con el modelo declarado, envía
// solo al terminar o antes del cierre de la ventana, nunca envía dos veces, y
// con la wallet fija sigue la partida después de un reinicio del servidor.
// Correr: node --import tsx --test apps/mcp/test/tools-hand.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RULES_V } from "@arcade1v1/game-sdk/rules";
import { verifyTetris, type ReplayTetris } from "@arcade1v1/game-sdk/tetris";
import type { MatchView } from "@arcade1v1/agent-sdk";
import { createHandStore } from "../src/hand-store";
import {
  createHandPlay,
  SUBMIT_MARGIN_MS,
  FALLBACK_WINDOW_MS,
  type HandAgent,
} from "../src/tools-hand";
import { placementsOf } from "../src/hand-game";

const ME = "0x00000000000000000000000000000000000000aa";
const HOUR = 3_600_000;

function fakeAgent(
  clock: { now: number },
  opts: { submitError?: string; noDeadline?: boolean } = {},
) {
  let ids = 0;
  const matchmakes: { game: string; stake: number; model?: string | null }[] = [];
  const submits: { matchId: string; score: number; replay: unknown }[] = [];
  let release: (() => void) | undefined;
  const agent: HandAgent & { gate(): void } = {
    address: ME,
    async matchmake(game, stake, o) {
      matchmakes.push({ game, stake, model: o?.model });
      return {
        matchId: `0x${(++ids).toString(16).padStart(64, "0")}`,
        game,
        stake,
        seed: 4242,
        rulesV: RULES_V[game],
        status: "waiting",
        scores: {},
        ...(opts.noDeadline ? {} : { submitDeadline: clock.now + 2 * HOUR }),
      } as MatchView;
    },
    async submit(matchId, score, replay) {
      if (release) {
        await new Promise<void>((r) => (release = r));
        release = undefined;
      }
      if (opts.submitError) throw new Error(opts.submitError);
      submits.push({ matchId, score, replay });
      return {
        matchId,
        game: "tetris",
        stake: 0,
        status: "waiting",
        scores: { [ME]: score },
      } as MatchView;
    },
    async getResult(matchId) {
      return { matchId, game: "tetris", stake: 0, status: "waiting", scores: {} } as MatchView;
    },
    /** La próxima llamada a submit queda esperando hasta que se llame a la
     *  función que deja en `release` (para probar carreras). */
    gate() {
      release = () => {};
    },
  };
  return { agent, matchmakes, submits, open: () => release?.() };
}

function setup(opts: { dir?: string; submitError?: string; noDeadline?: boolean } = {}) {
  const clock = { now: 1_800_000_000_000 };
  const fake = fakeAgent(clock, opts);
  const timers: { fn: () => void; ms: number }[] = [];
  const store = createHandStore({ dir: opts.dir, address: ME });
  const hand = createHandPlay({
    agent: fake.agent,
    store,
    webUrl: "https://arcade1v1.com",
    now: () => clock.now,
    setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return () => {};
    },
  });
  return { ...fake, clock, timers, store, hand };
}

/** La primera colocación legal de Line Stacker ahora. */
const firstPlacement = (
  hand: ReturnType<typeof setup>["hand"],
  store: ReturnType<typeof setup>["store"],
  id: string,
) => {
  const [p] = placementsOf(store.get(id)!.record);
  return { rotation: p.rotation, column: p.columns[0] };
};

test("start_game empareja en la ladder gratis con el modelo declarado y devuelve el tablero", async () => {
  const { hand, matchmakes } = setup();
  const r = await hand.start("2048", "Claude Sonnet 5");
  assert.deepEqual(matchmakes, [{ game: "2048", stake: 0, model: "Claude Sonnet 5" }]);
  assert.equal(r.data.status, "playing");
  assert.match(String(r.data.state), /^2048 · score 0/);
  assert.ok((r.data.legal as string[]).length > 0);
  assert.equal(r.data.msLeft, 2 * HOUR);
  assert.match(r.summary, /make_move/);
  // Sin modelo en la llamada, el del agente (ARCADE_MODEL): undefined acá.
  await hand.start("tetris");
  assert.equal(matchmakes[1].model, undefined);
});

test("start_game con una partida a mano sin terminar del mismo juego la devuelve, sin emparejar otra", async () => {
  const { hand, matchmakes } = setup();
  const a = await hand.start("tetris");
  const b = await hand.start("tetris");
  assert.equal(b.data.matchId, a.data.matchId);
  assert.equal(b.data.resumed, true);
  assert.equal(matchmakes.length, 1);
});

test("start_game solo juega 2048 y Line Stacker", async () => {
  const { hand, matchmakes } = setup();
  await assert.rejects(() => hand.start("snake"), /2048 or tetris/);
  assert.equal(matchmakes.length, 0);
});

test("make_move aplica la jugada y la guarda; una imposible no cambia nada", async () => {
  const { hand, store } = setup();
  const { data } = await hand.start("tetris");
  const id = String(data.matchId);
  const r = await hand.move(id, firstPlacement(hand, store, id));
  assert.equal(r.data.movesMade, 1);
  assert.equal(store.get(id)!.record.ticks, 1);
  await assert.rejects(() => hand.move(id, { rotation: 7, column: 0 }), /rotation/);
  assert.equal(store.get(id)!.record.ticks, 1);
  await assert.rejects(() => hand.move(id, { directions: ["left"] }), /rotation/);
});

test("cuando el juego termina, make_move envía solo y devuelve el resultado con el link", async () => {
  const { hand, store, submits } = setup();
  const { data } = await hand.start("tetris");
  const id = String(data.matchId);
  let r = await hand.move(id, firstPlacement(hand, store, id));
  while (r.data.status === "playing") r = await hand.move(id, firstPlacement(hand, store, id));
  assert.equal(submits.length, 1);
  assert.equal(verifyTetris(submits[0].replay as ReplayTetris), submits[0].score);
  assert.equal(r.data.status, "submitted");
  assert.match(r.summary, new RegExp(`https://arcade1v1.com/watch/${id}`));
  await assert.rejects(() => hand.move(id, { rotation: 0, column: 0 }), /already submitted/);
});

test("submit_game envía lo alcanzado", async () => {
  const { hand, store, submits } = setup();
  const { data } = await hand.start("tetris");
  const id = String(data.matchId);
  await hand.move(id, firstPlacement(hand, store, id));
  const r = await hand.submit(id);
  assert.equal(submits.length, 1);
  assert.equal(submits[0].score, (r.data.hand as { score: number }).score);
  assert.equal(store.get(id)!.status, "submitted");
});

test("a 2 minutos del cierre, make_move ya no juega: envía", async () => {
  assert.equal(SUBMIT_MARGIN_MS, 120_000);
  const { hand, store, submits, clock } = setup();
  const { data } = await hand.start("tetris");
  const id = String(data.matchId);
  clock.now += 2 * HOUR - SUBMIT_MARGIN_MS;
  const r = await hand.move(id, firstPlacement(hand, store, id));
  assert.equal(r.data.timeUp, true);
  assert.equal(submits.length, 1);
  assert.equal(store.get(id)!.record.ticks, 0, "no jugó la pieza");
});

test("sin submitDeadline del árbitro, el cierre es una hora después de empezar", async () => {
  assert.equal(FALLBACK_WINDOW_MS, HOUR);
  const { hand } = setup({ noDeadline: true });
  const { data } = await hand.start("2048");
  assert.equal(data.msLeft, HOUR);
});

test("el temporizador envía solo antes del cierre si el modelo dejó de jugar", async () => {
  const { hand, submits, timers } = setup();
  await hand.start("tetris");
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 2 * HOUR - SUBMIT_MARGIN_MS);
  timers[0].fn();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(submits.length, 1);
});

test("dos jugadas a la vez van de a una, y una jugada durante el envío automático no envía dos veces", async () => {
  const { hand, store, submits, timers, agent, open } = setup();
  const { data } = await hand.start("2048");
  const id = String(data.matchId);
  const legal = (data.legal as string[])[0];
  await Promise.all([
    hand.move(id, { directions: [legal as never] }),
    hand.move(id, { directions: ["left", "right", "up", "down"] as never }).catch(() => null),
  ]);
  assert.ok(store.get(id)!.record.moves!.length >= 1);
  agent.gate();
  timers[0].fn(); // el envío automático queda colgado en submit
  const late = hand.move(id, { directions: ["left", "right"] as never }).catch((e: Error) => e);
  await new Promise((r) => setTimeout(r, 10));
  open();
  const res = await late;
  assert.ok(res instanceof Error && /already submitted/.test(res.message));
  assert.equal(submits.length, 1);
});

test("si el árbitro dice que venció, la partida se cierra con un mensaje claro", async () => {
  const { hand, store } = setup({ submitError: "match expired" });
  const { data } = await hand.start("tetris");
  const id = String(data.matchId);
  await assert.rejects(() => hand.submit(id), /window closed|expired/);
  assert.equal(store.get(id)!.status, "expired");
  await assert.rejects(() => hand.move(id, { rotation: 0, column: 0 }), /expired/);
});

test("con la wallet fija, un servidor nuevo sigue la partida guardada en disco (sin la clave)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "arcade-hand-"));
  const first = setup({ dir });
  const { data } = await first.hand.start("tetris");
  const id = String(data.matchId);
  await first.hand.move(id, firstPlacement(first.hand, first.store, id));
  // "Reinicio": otro store y otra mano sobre la misma carpeta y wallet.
  const second = setup({ dir });
  second.clock.now = first.clock.now;
  second.hand.resumeTimers();
  assert.equal(second.timers.length, 1);
  const s = await second.hand.state(id);
  assert.equal(s.data.movesMade, 1);
  await second.hand.move(id, firstPlacement(second.hand, second.store, id));
  assert.equal(second.store.get(id)!.record.ticks, 2);
  const files = readdirSync(dir);
  assert.deepEqual(files, [`hand-games-${ME}.json`]);
  const raw = readFileSync(join(dir, files[0]), "utf8");
  assert.ok(!/privateKey|private_key/i.test(raw));
});

test("con la wallet efímera, un matchId desconocido explica el reinicio y ARCADE_PRIVATE_KEY", async () => {
  const { hand } = setup();
  await assert.rejects(
    () => hand.move("0x" + "1".repeat(64), { rotation: 0, column: 0 }),
    /ephemeral[\s\S]*ARCADE_PRIVATE_KEY/,
  );
});

test("un archivo de partidas ilegible no frena el servidor: arranca vacío y avisa", async () => {
  const dir = mkdtempSync(join(tmpdir(), "arcade-hand-"));
  writeFileSync(join(dir, `hand-games-${ME}.json`), "{ esto no es json");
  const { store, hand } = setup({ dir });
  assert.deepEqual(store.list(), []);
  assert.match(store.warning ?? "", /could not be read/);
  const s = await hand.state();
  assert.match(String(s.data.warning), /could not be read/);
});

test("game_state sin matchId lista las partidas a mano abiertas", async () => {
  const { hand } = setup();
  const empty = await hand.state();
  assert.deepEqual(empty.data.open, []);
  const a = await hand.start("2048");
  const list = await hand.state();
  assert.deepEqual(
    (list.data.open as { matchId: string }[]).map((g) => g.matchId),
    [a.data.matchId],
  );
});

test("2048: una tanda que se corta antes lo dice (cuántas entraron y por qué)", async () => {
  const { hand } = setup();
  const { data } = await hand.start("2048");
  const id = String(data.matchId);
  const r = await hand.move(id, { directions: Array(10).fill("left") });
  const applied = Number(r.data.applied ?? 1);
  assert.equal(r.data.movesMade, applied);
  assert.equal(r.data.requested, 10);
  if (applied < 10) assert.match(String(r.data.note), /stopped after \d+ of 10/);
});

test("start_game ignora una partida abierta ya vencida y devuelve la vigente, sin emparejar otra", async () => {
  const { hand, store, matchmakes, clock } = setup();
  // Una partida vieja del mismo juego que quedó "playing" con el plazo vencido
  // (su envío automático todavía no corrió), guardada ANTES que la vigente.
  store.put({
    matchId: "0x" + "5".repeat(64),
    game: "tetris",
    address: ME,
    startedAt: clock.now - 3 * HOUR,
    deadline: clock.now - 1,
    record: { game: "tetris", seed: 1, ticks: 0, inputs: [] },
    status: "playing",
  });
  const fresh = await hand.start("tetris");
  assert.notEqual(fresh.data.matchId, "0x" + "5".repeat(64));
  const again = await hand.start("tetris");
  assert.equal(again.data.matchId, fresh.data.matchId);
  assert.equal(again.data.resumed, true);
  assert.equal(matchmakes.length, 1);
});

test("si el envío automático falla por la red, se reintenta antes del cierre", async () => {
  const clock = { now: 1_800_000_000_000 };
  const fake = fakeAgent(clock);
  let fail = 1;
  const agent = {
    ...fake.agent,
    async submit(matchId: string, score: number, replay: unknown) {
      if (fail-- > 0) throw new Error("fetch failed");
      return fake.agent.submit(matchId, score, replay);
    },
  };
  const timers: { fn: () => void; ms: number }[] = [];
  const store = createHandStore({ address: ME });
  const hand = createHandPlay({
    agent,
    store,
    now: () => clock.now,
    setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return () => {};
    },
  });
  const { data } = await hand.start("2048");
  clock.now += 2 * HOUR - SUBMIT_MARGIN_MS;
  timers[0].fn();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(fake.submits.length, 0);
  assert.equal(timers.length, 2, "quedó otro intento programado");
  assert.ok(timers[1].ms > 0 && timers[1].ms < SUBMIT_MARGIN_MS);
  timers[1].fn();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(fake.submits.length, 1);
  assert.equal(store.get(String(data.matchId))!.status, "submitted");
});
