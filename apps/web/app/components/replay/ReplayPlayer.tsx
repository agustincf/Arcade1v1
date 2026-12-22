"use client";

// Reproductor de replays: instancia el MOTOR REAL desde la semilla y aplica
// los inputs tick a tick (igual que el verificador del árbitro), dibujando en
// un canvas. Lo usan: "ver la corrida del rival", el sandbox del builder
// (ReplayPlayer) y el modo espectador (DuelPlayer, los dos intentos a la vez). Determinista: siempre reproduce exactamente la partida.

import { useEffect, useRef, useState } from "react";
import { SnakeEngine, type ReplaySnake } from "@arcade1v1/game-sdk/snake";
import { FlappyEngine, FLAPPY_DT, type ReplayFlappy } from "@arcade1v1/game-sdk/flappy";
import { RacingEngine, RACING_DT, type ReplayRacing } from "@arcade1v1/game-sdk/racing";
import { InvadersEngine, type ReplayInvaders } from "@arcade1v1/game-sdk/invaders";
import { TetrisEngine, type ReplayTetris } from "@arcade1v1/game-sdk/tetris";
import { Game2048, type Replay2048 } from "@arcade1v1/game-sdk/g2048";
import { useT } from "@/app/lib/i18n";
import { flappyReplaySource, racingReplaySource, invadersReplaySource } from "@/app/lib/live";
import {
  drawSnake,
  drawFlappy,
  drawRacing,
  drawInvaders,
  drawTetris,
  draw2048,
  snakeCanvasSize,
  flappyCanvasSize,
  racingCanvasSize,
  invadersCanvasSize,
  tetrisCanvasSize,
  g2048CanvasSize,
} from "./render";
import { PixelIcon } from "@/app/components/PixelIcon";
import { prefersReducedMotion } from "@/app/lib/reducedMotion";

/** Simulación normalizada: avanzar un tick y dibujar, para cualquier juego. */
interface Sim {
  w: number;
  h: number;
  totalTicks: number;
  tick: number;
  over: boolean;
  score: number;
  step(): void;
  draw(ctx: CanvasRenderingContext2D): void;
}

function groupByTick<A>(inputs: { t: number; a: A }[]): Map<number, A[]> {
  const byTick = new Map<number, A[]>();
  for (const inp of inputs ?? []) {
    const arr = byTick.get(inp.t) ?? [];
    arr.push(inp.a);
    byTick.set(inp.t, arr);
  }
  return byTick;
}

function makeSim(game: string, replay: unknown, secret?: string): Sim | null {
  try {
    if (game === "snake") {
      const r = replay as ReplaySnake;
      const eng = new SnakeEngine(r.seed);
      const byTick = groupByTick(r.inputs);
      const { w, h } = snakeCanvasSize();
      return {
        w,
        h,
        totalTicks: r.ticks,
        tick: 0,
        get over() {
          return eng.over;
        },
        get score() {
          return eng.score;
        },
        step() {
          const acts = byTick.get(this.tick);
          if (acts) for (const a of acts) eng.apply(a);
          eng.tick();
          this.tick++;
        },
        draw(ctx) {
          drawSnake(ctx, eng);
        },
      };
    }
    if (game === "flappy") {
      const r = replay as ReplayFlappy;
      // En vivo el replay no trae semilla: se re-juega con el secreto publicado.
      const eng = new FlappyEngine(flappyReplaySource(r, secret));
      const flapSet = new Set(r.flaps);
      const { w, h } = flappyCanvasSize();
      return {
        w,
        h,
        totalTicks: r.ticks,
        tick: 0,
        get over() {
          return eng.over;
        },
        get score() {
          return eng.score;
        },
        step() {
          if (flapSet.has(this.tick)) eng.flap();
          eng.update(FLAPPY_DT);
          this.tick++;
        },
        draw(ctx) {
          drawFlappy(ctx, eng);
        },
      };
    }
    if (game === "racing") {
      const r = replay as ReplayRacing;
      // En vivo el replay no trae semilla: se re-juega con el secreto publicado.
      const eng = new RacingEngine(racingReplaySource(r, secret));
      const byTick = groupByTick(r.inputs);
      const { w, h } = racingCanvasSize();
      return {
        w,
        h,
        totalTicks: r.ticks,
        tick: 0,
        get over() {
          return eng.over;
        },
        get score() {
          return eng.score;
        },
        step() {
          const acts = byTick.get(this.tick);
          if (acts) {
            for (const a of acts) {
              if (a === "l") eng.moveLeft();
              else if (a === "r") eng.moveRight();
              else eng.jump();
            }
          }
          eng.update(RACING_DT);
          this.tick++;
        },
        draw(ctx) {
          drawRacing(ctx, eng);
        },
      };
    }
    if (game === "invaders") {
      const r = replay as ReplayInvaders;
      // En vivo el replay no trae semilla: se re-juega con el secreto publicado.
      const eng = new InvadersEngine(invadersReplaySource(r, secret));
      const byTick = groupByTick(r.inputs);
      const { w, h } = invadersCanvasSize();
      return {
        w,
        h,
        totalTicks: r.ticks,
        tick: 0,
        get over() {
          return eng.over;
        },
        get score() {
          return eng.score;
        },
        step() {
          const acts = byTick.get(this.tick);
          if (acts) for (const a of acts) eng.apply(a);
          eng.tick();
          this.tick++;
        },
        draw(ctx) {
          drawInvaders(ctx, eng);
        },
      };
    }
    if (game === "tetris") {
      const r = replay as ReplayTetris;
      const eng = new TetrisEngine(r.seed);
      const byTick = groupByTick(r.inputs);
      const { w, h } = tetrisCanvasSize();
      return {
        w,
        h,
        totalTicks: r.ticks,
        tick: 0,
        get over() {
          return eng.over;
        },
        get score() {
          return eng.score;
        },
        step() {
          const acts = byTick.get(this.tick);
          if (acts) for (const a of acts) eng.apply(a);
          eng.tick();
          this.tick++;
        },
        draw(ctx) {
          drawTetris(ctx, eng);
        },
      };
    }
    if (game === "2048") {
      const r = replay as Replay2048;
      const eng = new Game2048(r.seed);
      const { w, h } = g2048CanvasSize();
      // 2048 no es por ticks: reproducimos un movimiento cada 6 cuadros para
      // que se pueda seguir con la vista.
      const MOVE_EVERY = 6;
      let moveIdx = 0;
      return {
        w,
        h,
        totalTicks: (r.moves?.length ?? 0) * MOVE_EVERY,
        tick: 0,
        get over() {
          return eng.over || moveIdx >= (r.moves?.length ?? 0);
        },
        get score() {
          return eng.score;
        },
        step() {
          if (this.tick % MOVE_EVERY === 0 && moveIdx < (r.moves?.length ?? 0)) {
            eng.move(r.moves[moveIdx]);
            moveIdx++;
          }
          this.tick++;
        },
        draw(ctx) {
          draw2048(ctx, eng);
        },
      };
    }
  } catch {
    return null;
  }
  return null;
}

const SPEEDS = [1, 2, 4, 8];
/** Los motores corren a 60 pasos por segundo. */
const TICKS_PER_MS = 60 / 1000;

/** Los mandos de una reproducción: los comparten los dos tableros de un duelo. */
interface Playback {
  playing: boolean;
  speed: number;
  /** Cambia para volver a empezar. */
  run: number;
}

function usePlayback(autoPlay: boolean) {
  // Quien pidió menos movimiento la empieza cuando quiere.
  const [playing, setPlaying] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(1); // 2x por defecto: mirar sin dormirse
  const [run, setRun] = useState(0);
  useEffect(() => {
    if (autoPlay && !prefersReducedMotion()) setPlaying(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return {
    playback: { playing, speed: SPEEDS[speedIdx], run } satisfies Playback,
    toggle: () => setPlaying((p) => !p),
    restart: () => {
      setRun((n) => n + 1);
      setPlaying(true);
    },
    faster: () => setSpeedIdx((i) => (i + 1) % SPEEDS.length),
  };
}

function Controls({
  state,
  ended,
}: {
  state: ReturnType<typeof usePlayback>;
  /** Terminó todo lo que se estaba mirando. */
  ended: boolean;
}) {
  const { t } = useT();
  const { playing, speed } = state.playback;
  const label = ended ? t("replay.again") : playing ? t("replay.pause") : t("replay.play");
  return (
    <div className="flex items-center justify-center gap-3">
      <button
        type="button"
        onClick={ended ? state.restart : state.toggle}
        className="btn3d btn3d--cyan btn3d--sm"
      >
        <PixelIcon name={ended ? "rewind" : playing ? "pause" : "play"} className="mr-2" />
        {label}
      </button>
      <button
        type="button"
        onClick={state.faster}
        aria-label={t("replay.speed", { n: speed })}
        className="btn3d btn3d--cyan btn3d--sm min-w-14"
      >
        {speed}x
      </button>
    </div>
  );
}

function Board({
  game,
  replay,
  secret,
  playback,
  onEnd,
}: {
  game: string;
  replay: unknown;
  secret?: string;
  playback: Playback;
  onEnd?: (finalScore: number) => void;
}) {
  const { t } = useT();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const simRef = useRef<Sim | null>(null);
  const [score, setScore] = useState(0);
  const [ended, setEnded] = useState(false);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const { playing, speed, run } = playback;

  // (Re)crear la simulación cuando cambia el replay o al reiniciar.
  useEffect(() => {
    simRef.current = makeSim(game, replay, secret);
    setScore(0);
    setEnded(false);
    setSize(simRef.current ? { w: simRef.current.w, h: simRef.current.h } : null);
  }, [game, replay, secret, run]);

  // Primer cuadro, aun en pausa: el canvas existe recién cuando hay tamaño.
  useEffect(() => {
    const ctx = canvasRef.current?.getContext("2d");
    if (ctx && simRef.current) simRef.current.draw(ctx);
  }, [size, run]);

  useEffect(() => {
    if (!playing || ended) return;
    const ctx = canvasRef.current?.getContext("2d");
    const sim = simRef.current;
    if (!ctx || !sim) return;
    let raf = 0;
    let last = performance.now();
    let due = 0;
    // Por tiempo, no por cuadro: en una pantalla de 120 Hz "1x" iba al doble.
    const loop = (now: number) => {
      due += Math.min(now - last, 100) * TICKS_PER_MS * speed;
      last = now;
      for (; due >= 1; due--) {
        if (sim.over || sim.tick >= sim.totalTicks) break;
        sim.step();
      }
      sim.draw(ctx);
      setScore(sim.score);
      if (sim.over || sim.tick >= sim.totalTicks) {
        setEnded(true);
        onEnd?.(sim.score);
        return;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, speed, ended, run, size]);

  if (!size) {
    return <p className="text-sm text-(--color-muted-2)">{t("replay.unavailable")}</p>;
  }

  return (
    <div className="w-full" style={{ maxWidth: Math.min(size.w, 340) }}>
      <div className="overflow-hidden rounded-lg border-2 border-(--color-ink)">
        <canvas
          ref={canvasRef}
          width={size.w}
          height={size.h}
          role="img"
          aria-label={t("replay.canvas", { game: t(`game.${game}.name`) })}
          className="block h-auto w-full"
        />
      </div>
      <p className="font-pixel mt-2 text-center text-px16 text-(--color-gold)">
        {ended && <span className="sr-only">{t("replay.final")}: </span>}
        {score}
      </p>
    </div>
  );
}

/** Un intento solo, con sus mandos. */
export function ReplayPlayer({
  game,
  replay,
  secret,
  autoPlay = true,
  onEnd,
}: {
  game: string;
  replay: unknown;
  /** Partida EN VIVO: el secreto del azar, publicado al decidirse. */
  secret?: string;
  autoPlay?: boolean;
  onEnd?: (finalScore: number) => void;
}) {
  const state = usePlayback(autoPlay);
  const { run } = state.playback;
  const [endedRun, setEndedRun] = useState<number | null>(null);
  return (
    <div className="flex flex-col items-center gap-3">
      <Board
        game={game}
        replay={replay}
        secret={secret}
        playback={state.playback}
        onEnd={(s) => {
          setEndedRun(run);
          onEnd?.(s);
        }}
      />
      <Controls state={state} ended={endedRun === run} />
    </div>
  );
}

/** Los dos intentos a la vez, con un solo juego de mandos: el duelo se ve como
 *  una carrera. Lado a lado también en el celular: uno debajo del otro no se
 *  podían comparar. */
export function DuelPlayer({
  game,
  secret,
  players,
}: {
  game: string;
  secret?: string;
  /** `replay` sin definir: no presentó su intento, se muestra `empty`. */
  players: { replay?: unknown; head: React.ReactNode; empty: React.ReactNode }[];
}) {
  const state = usePlayback(true);
  const { run } = state.playback;
  // Qué tableros terminaron, y en qué vuelta: al repetir, vuelve a contar.
  const [done, setDone] = useState<{ run: number; boards: number[] }>({ run: 0, boards: [] });
  const total = players.filter((p) => p.replay !== undefined).length;
  const ended = done.run === run && done.boards.length >= total;
  return (
    <div>
      <div className="grid grid-cols-2 gap-3 sm:gap-6">
        {players.map((p, i) => (
          <div key={i} className="flex min-w-0 flex-col items-center gap-3">
            <div className="w-full">{p.head}</div>
            {p.replay === undefined ? (
              p.empty
            ) : (
              <Board
                game={game}
                replay={p.replay}
                secret={secret}
                playback={state.playback}
                onEnd={() =>
                  setDone((d) =>
                    d.run === run
                      ? { run, boards: [...new Set([...d.boards, i])] }
                      : { run, boards: [i] },
                  )
                }
              />
            )}
          </div>
        ))}
      </div>
      {total > 0 && (
        <div className="mt-4">
          <Controls state={state} ended={ended} />
        </div>
      )}
    </div>
  );
}
