# Estado en texto + banco local — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `describeState` para los 6 juegos, un árbitro en vivo local, el banco `bench` y el comando `npx arcade1v1` (`bench`, `play`).

**Architecture:** Lo puro va en game-sdk (`describe.ts`, `live-local.ts`); el banco y la CLI en agent-sdk (`bench.ts`, `cli.ts`); el paquete nuevo `arcade1v1` solo tiene el `bin` que llama a `runCli`.

**Tech Stack:** TypeScript ESM, `node:test` + tsx, viem (ya está), sin dependencias nuevas.

**Spec:** `docs/superpowers/specs/2026-12-02-texto-y-banco-design.md`

## Global Constraints

- Texto de `describeState` en inglés; determinista; nunca toca la fuente de azar.
- Semillas del banco: `sha256("arcade1v1-bench:v1:<game>:<i>")` → 4 primeros bytes big-endian = semilla; hex = secreto.
- ELO: base 1000 (START del árbitro), escala 400.
- Versiones: game-sdk 0.9.0, agent-sdk 0.10.0, arcade1v1 0.10.0; strategies sin cambios.
- Sin dependencias nuevas; nada de red en los tests.
- Archivos de `src/` planos (el script de publicación arregla extensiones solo en `dist/` de primer nivel).

## Review Focus

- Política que tira una excepción en una partida → esa partida es rechazo con motivo; el banco sigue.
- Política con replay de otra semilla o puntaje inflado → rechazo "score mismatch", no un puntaje.
- Política en vivo que devuelve acciones inválidas (`"x"`) → rechazo con el mensaje de `liveActions`.
- Archivo de política inexistente o sin `strategy`/`liveStrategy` para ese juego → mensaje claro, exit 1.
- `--seeds` no numérico o 0 → error de uso, exit 2.

---

### Task 1: `RacingEngine.jumpReady` + `describeState` (game-sdk)

**Files:** Create `packages/game-sdk/src/describe.ts`; modify `packages/game-sdk/src/racing.ts`, `packages/game-sdk/package.json` (export `./describe`); test `packages/game-sdk/test/describe.test.ts`.

**Interfaces — Produces:**

- `interface StateDescription { game: string; text: string; actions: string[]; score: number; over: boolean }`
- `describeState(game: string, engine: unknown, opts?: { tick?: number }): StateDescription` (tira con juego desconocido)
- `describe2048(g: Game2048)`, `describeTetris(g: TetrisEngine)`, `describeSnake(g: SnakeEngine)`, `describeFlappy(g: FlappyEngine)`, `describeRacing(g: RacingEngine)`, `describeInvaders(g: InvadersEngine)` — mismas opciones y retorno.
- `RacingEngine.jumpReady: boolean` (no en el aire, sin enfriamiento, no terminada).

- [ ] Tests (fallan): por juego, el dibujo y `actions` en estados armados a mano (2048: tablero sin movimiento a la izquierda → sin `left`; Tetris: pieza contra la pared izquierda → sin `l`; Snake: yendo a la derecha → sin `l`; Racing: en el aire → `[]`, en el carril 0 → sin `l`, con enfriamiento → sin `j`; Invaders: `f1` apretado → `f0` y no `f1`; Flappy: `["f"]` y `[]` al terminar); los números de la Carrera que tenía el ejemplo (distancia por carril, valla vs sólido, moneda) siguen; determinismo (dos motores, misma semilla y jugadas → mismo texto); "describir no cambia la partida" (los 6, 2.000 ticks con estrategia de la casa, con y sin describir en cada tick → mismo puntaje y estado); en vivo con `BufferedRandom` cargado de más: describir no consume (`available` igual) y el texto no cambia al empujar más valores.
- [ ] Implementar; `npm test` del archivo pasa; `npx tsc --noEmit -p packages/game-sdk/tsconfig.json`.
- [ ] Commit.

### Task 2: `localLiveArbiter` (game-sdk)

**Files:** Create `packages/game-sdk/src/live-local.ts`; export `./live-local`; test `packages/game-sdk/test/live-local.test.ts`.

**Interfaces — Produces:** `localLiveArbiter<E>(game: LiveGame<E>, secret: string): { start: LiveStart; commit: LiveCommitFn; inputs(): LiveInput[] }`; errores con `status: 400`.

- [ ] Tests: con `playLive` da el mismo resultado que `batchLive` (fixture) en Flappy, Carrera e Invaders (10 secretos c/u); tramo con `from` distinto → conflicto; jugadas fuera de `[from,to)` → error status 400; pasar `inputBudget` → 400; `to - from > MAX_COMMIT_TICKS` → 400; tras cerrar, responde `over` con el puntaje.
- [ ] Implementar (reglas de `apps/server/src/live.ts`, cierre en 200.000 ticks); tests verdes; commit.

### Task 3: `bench` (agent-sdk)

**Files:** Create `packages/agent-sdk/src/bench.ts`; export `./bench`; test `packages/agent-sdk/test/bench.test.ts`.

**Interfaces — Consumes:** Task 2, `STRATEGIES`/`strategiesFor`/`defaultParams`, verificadores de game-sdk, `RULES_V`. **Produces:**

- `type BenchPolicy = { strategy?: Strategy; liveStrategy?: LiveStrategy | (() => LiveStrategy) }`
- `benchSeed(game, i): number`, `benchSecret(game, i): string`
- `interface BenchRow { name: string; house: boolean; scores: number[]; rejected: { index: number; reason: string }[]; mean; p10; p50; p90; min; max: number; elo: number }`
- `interface BenchReport { game: string; rulesV: number; live: boolean; seeds: number; rows: BenchRow[] }`
- `bench(opts: { game: string; policy?: BenchPolicy; name?: string; seeds?: number }): Promise<BenchReport>` (default 20)
- `estimateElo(players: number, results: { a: number; b: number; scoreA: 0 | 0.5 | 1 }[]): number[]`
- `formatBench(report: BenchReport): string`

- [ ] Tests: semillas estables (valor fijo para `benchSeed("2048", 0)` y secreto de 64 hex); sin política → filas solo de la casa; con política = estrategia de la casa → mismos números que su fila; política que infla el puntaje / otra semilla / tira → rechazos con motivo y puntaje 0; política en vivo que devuelve `"x"` → rechazo; `liveStrategy` como objeto y como fábrica; `estimateElo`: dos jugadores parejos → ~1000 c/u, uno que gana todo > el otro y finito; reporte determinista (dos corridas iguales); percentiles por rango más cercano.
- [ ] Implementar; tests verdes; typecheck; commit.

### Task 4: CLI (`runCli`) + paquete `arcade1v1` + publicación

**Files:** Create `packages/agent-sdk/src/cli.ts` (export `./cli`), `packages/arcade1v1/{package.json,README.md,tsconfig.json,src/cli.ts}`; modify `scripts/publish-sdk.mjs` (paquete nuevo + `bin`), root `package.json` (`typecheck:packages`); test `packages/agent-sdk/test/cli.test.ts`.

**Interfaces — Produces:** `runCli(argv: string[], io?: { out(s: string): void; err(s: string): void; env?: Record<string, string | undefined>; cwd?: string; agent?: (o) => Agent }): Promise<number>` (código de salida).

- [ ] Tests: `help` → 0; comando desconocido / `--seeds 0` → 2 con ayuda; `bench --game 2048 --seeds 3` → tabla con "2048.priority"; `--json` → JSON parseable; `--policy` a un `.mjs` de prueba (test/fixtures) se carga; política que no existe → 1 con mensaje; `play` con agente falso inyectado → llama `playAndSubmit({ game, stake: 0, ... })` e imprime `/watch/<id>`; sin `ARCADE_PRIVATE_KEY` avisa de la wallet efímera.
- [ ] Implementar; publicación: `node scripts/publish-sdk.mjs arcade1v1 --dry-run` arma `dist/cli.js` con shebang y `bin` (verificar a mano, sin publicar).
- [ ] Commit.

### Task 5: ejemplo de la Carrera usa `describeRacing`

**Files:** Modify `packages/agent-sdk/examples/play-racing-llm.ts`, `packages/agent-sdk/test/racing-llm.test.ts`.

- [ ] Tests del ejemplo pasan a esperar el texto nuevo (vía `describeState`); `brainLiveStrategy` le pasa `describeRacing(g).text` al cerebro; el `SYSTEM` explica los símbolos. Tests verdes; commit.

### Task 6: docs y versiones

- [ ] CHANGELOG 3.17.0; READMEs de game-sdk, agent-sdk y arcade1v1; `AGENTS.md`; `apps/web/public/llms.txt`; versiones; `npm run check` verde; commit; PR.
