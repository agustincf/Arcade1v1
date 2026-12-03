# MCP "jugá vos" + modelo declarado — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Un modelo declarado (firmado, congelado, visible, contado por juego) en los seis juegos 1v1, y cuatro herramientas del MCP para que el modelo juegue 2048 y Tetris jugada por jugada en la ladder gratis.

**Architecture:** El árbitro reusa `matchmakeAuthMessage(..., model)` de Aleph, guarda `Match.models` y suma una tabla por modelo y juego en `decide()`, junto al ELO. El agent-sdk declara el modelo solo cuando juega una estrategia propia y suma `agent.submit`. El MCP guarda cada partida a mano (semilla + jugadas) en memoria o en disco (wallet fija), reconstruye el motor desde la semilla, valida cada jugada antes de aplicarla y envía solo al terminar o antes del cierre.

**Tech Stack:** TypeScript, Node 24, `node:test` + `tsx`, Express (árbitro), `@modelcontextprotocol/sdk` + zod (MCP), viem (firmas), Next.js (web).

**Spec:** `docs/superpowers/specs/2026-12-02-mcp-juga-vos-modelo-declarado-design.md`

## Global Constraints

- Mesas de plata solo en juegos en vivo, sin excepción: el "jugá vos" es solo stake 0.
- El modelo se normaliza con `normalizeModel` (`@arcade1v1/game-sdk/auth`) en los dos lados; se muestra como **declarado**.
- Con la estrategia por defecto nunca se declara un modelo.
- `matchmaking.ts` lo toca también la sesión del árbitro: cambios acotados (parámetro al final de `matchmake`, `models` en la partida, dos campos en `view()`, uno en `publicReplay()`, una línea en `decide()`).
- Descripciones de herramientas del MCP y errores para el modelo en inglés; comentarios en español.
- Margen de envío automático: 2 min antes de `submitDeadline`; sin `submitDeadline`, cierre = inicio + 60 min.
- Persistencia del MCP: `ARCADE_STATE_DIR` (default `~/.arcade1v1/mcp`), archivo `hand-games-<address>.json`, solo con `ARCADE_PRIVATE_KEY`; nunca la clave.
- 2048: hasta 10 direcciones por `make_move`. Tetris: una pieza por `make_move`.
- Versiones: agent-sdk y mcp 0.10.0; CHANGELOG 3.17.0. Sin publicar.
- Cada test corre solo: `node --import tsx --test <archivo>`; todo junto: `npm run check`.

## Review Focus

1. Archivo de estado del MCP corrupto o a medio escribir → el servidor arranca igual, con las partidas vacías y un aviso (test en Task 5).
2. Dos `make_move` en paralelo sobre la misma partida, o una jugada mientras dispara el envío automático → se ejecutan de a una; nunca dos envíos (test en Task 5).
3. El árbitro contesta `match expired` al enviar → la partida queda cerrada con un mensaje claro, no reintenta para siempre (test en Task 5).
4. Un modelo con mayúsculas y espacios (`"Claude Sonnet 5"`) firmado por el SDK y verificado por el árbitro → entra como `claude-sonnet-5` (test en Task 3, e2e en Task 6).
5. Tetris con `column` fuera del tablero, `rotation` 4, o una columna que la pila tapa → rechazado sin tocar la partida (test en Task 4).

---

### Task 1: Árbitro — el modelo en el asiento y en la vista

**Files:**

- Modify: `apps/server/src/matchmaking.ts` (`Match`, `matchmake`, `createWaiting`, emparejamiento del p2, `view`, `MatchView`, `publicReplay`)
- Modify: `apps/server/src/match-routes.ts` (leer `model` del body)
- Test: `apps/server/test/modelo-declarado-1v1.test.ts`

**Interfaces:**

- Produces: `matchmake(game, stake, address, auth?, model?: unknown)`; `Match.models?: Record<string, string>`; `MatchView.models?: Record<string, string>`, `MatchView.submitDeadline?: number`; `publicReplay(id).players[i].model?: string`.

- [ ] **Step 1: tests que fallan** — `"el modelo declarado queda en la partida, normalizado, y lo ven los dos"` (`matchmake("2048",0,a,undefined,"Claude Sonnet 5")`, p2 sin modelo → `view.models` = `{[a]: "claude-sonnet-5"}` y sin clave para b); `"re-preguntar no cambia el modelo"`; `"con firma, el modelo tiene que estar firmado"` (firma sin modelo + `model` → `bad signature`; firma con modelo → entra); `"la vista trae submitDeadline"` (= `createdAt + SUBMIT_WINDOW_MS`); `"la repetición pública trae el modelo de cada jugador"`; ruta `POST /matchmake` con `model` en el body.
- [ ] **Step 2:** correr y ver que fallan.
- [ ] **Step 3:** implementar. `declared = normalizeModel(model)`; firma con `matchmakeAuthMessage(game, stake, address, ts, declared)`; `models` se asigna al crear la espera y al sentar al p2 (solo si declaró); `view` copia `m.models` si hay alguno y `submitDeadline: submitDeadlineOf(m)`.
- [ ] **Step 4:** pasan; correr también `anti-espionage`, `rules-version`, `no-presentar`.
- [ ] **Step 5:** commit.

### Task 2: Árbitro — tabla por modelo y juego

**Files:**

- Create: `apps/server/src/models-1v1.ts`
- Modify: `apps/server/src/matchmaking.ts` (`decide`), `apps/server/src/match-routes.ts` (`GET /models/:game`), `apps/server/src/index.ts` (restaurar al arrancar, lista de rutas)
- Test: `apps/server/test/models-1v1.test.ts`

**Interfaces:**

- Produces: `recordMatchModels(m: { id; game; p1; p2; models?; scores; outcome; winner? }, now?)`; `modelStats1v1(game): ModelRow1v1[]` con `{ model, games, wins, draws, losses, scored, avgScore, bestScore, firstAt, lastAt }`; `restoreModels1v1()`, `restoreModels1v1From(json)`, `serializeModels1v1()`, `__resetModels1v1ForTest()`; `GET /models/:game` → `{ game, models }` (404 si el juego no existe).

- [ ] **Step 1: tests que fallan** — una partida decidida suma 1 a cada modelo (ganador `wins`, perdedor `losses`, empate `draws`, `avgScore`/`bestScore`); un jugador sin modelo no suma; contar dos veces el mismo id no suma; un no-show suma la partida y la derrota pero no su puntaje (`scored` no sube); filas ordenadas por partidas y nombre; restaurar desde JSON ilegible arranca vacío; ruta 404 para juego desconocido y 200 con filas para "2048"; `decide()` real (dos `submitScore`) suma.
- [ ] **Step 2:** fallan.
- [ ] **Step 3:** implementar como `aleph-models.ts` (ids contados acotados a 2000, `jsonStore("models-1v1")`); en `decide()`, junto a `applyElo`, con `try/catch` que solo loguea.
- [ ] **Step 4:** pasan.
- [ ] **Step 5:** commit.

### Task 3: agent-sdk — declarar el modelo en el 1v1 y `agent.submit`

**Files:**

- Modify: `packages/agent-sdk/src/client.ts` (`matchmake(..., model?)`, `models(game)`, tipos `MatchView`, `ModelRow1v1`), `packages/agent-sdk/src/agent.ts`, `packages/agent-sdk/src/index.ts`
- Test: `packages/agent-sdk/test/model-1v1.test.ts`

**Interfaces:**

- Produces: `agent.matchmake(game, stake, opts?: { model?: string | null })`; `playAndSubmit({ ..., model?: string })`; `agent.submit(matchId: string, score: number, replay: unknown): Promise<MatchView>`; `client.models(game): Promise<ModelRow1v1[]>`.

- [ ] **Step 1: tests que fallan** (cliente falso que guarda el body) — `matchmake` firma y manda el modelo del agente normalizado, y la firma recupera la wallet con `matchmakeAuthMessage(..., "claude-sonnet-5")`; `{ model: null }` no manda ni firma modelo; `{ model: "x" }` pisa al del agente; `playAndSubmit` con la estrategia por defecto no manda modelo aunque el agente tenga uno; con `strategy` propia sí; con la estrategia por defecto y `model` explícito tira antes de emparejar; `submit` firma `scoreAuthMessage` y manda el replay; `client.models("2048")` lee `/models/2048`.
- [ ] **Step 2:** fallan.
- [ ] **Step 3:** implementar; `seatPaid` también recibe el modelo (misma regla en `playPaid`, con `liveStrategy` propia).
- [ ] **Step 4:** pasan, más `agent.test.ts`, `agent-1v1-play.test.ts`, `agent-1v1-money.test.ts`.
- [ ] **Step 5:** commit.

### Task 4: MCP — el motor de una partida a mano y su texto

**Files:**

- Create: `apps/mcp/src/describe-temp.ts` (TEMPORAL: `describeState(game, engine, opts?) → { game, text, actions, score, over }`, solo 2048 y Tetris; reemplazar por `@arcade1v1/game-sdk/describe`)
- Create: `apps/mcp/src/hand-game.ts`
- Modify: `apps/mcp/package.json` (devDependency `@arcade1v1/game-sdk`)
- Test: `apps/mcp/test/hand-game.test.ts`

**Interfaces:**

- Produces: `type HandGameId = "2048" | "tetris"`; `interface HandRecord { game; seed; moves?: Dir[]; ticks?: number; inputs?: { t; a }[] }`; `newRecord(game, seed)`; `applyMove(rec, move: HandMove): { rec; applied: number }` (tira con mensaje en inglés si es imposible, sin cambiar `rec`); `type HandMove = { directions: Dir[] } | { rotation: number; column: number }`; `stateOf(rec): { text; legal: string[]; score; over }`; `replayOf(rec)` (2048 `{ seed, moves }`, Tetris `{ seed, ticks, inputs }`); `placementsOf(rec)` (Tetris: por rotación, columnas alcanzables).

- [ ] **Step 1: tests que fallan** — 2048: una dirección mueve y `verify2048(replayOf(rec)) === stateOf(rec).score`; una que no mueve se rechaza (`/does not move/`) y `rec` no cambia; 10 direcciones válidas aplican en orden; 11 se rechazan; se corta al terminar el juego. Tetris: `{rotation, column}` deja la pieza con su celda más a la izquierda en `column` y `verifyTetris(replayOf(rec)) === score`; `rotation: 4`, `column: -1`, `column: 10` y una columna fuera del ancho de esa rotación se rechazan sin cambiar nada; el texto nombra la pieza actual y la siguiente y lista columnas válidas por rotación; jugar hasta el final con una política tonta termina con `over: true` y replay verificable.
- [ ] **Step 2:** fallan.
- [ ] **Step 3:** implementar reconstruyendo el motor desde la semilla en cada consulta (2048: `Game2048` + jugadas; Tetris: `TetrisEngine` aplicando `inputs` por tick y `tick()`), y validando cada jugada sobre una reconstrucción aparte. Tetris ejecuta `cw` × rotación, `l`/`r` hasta la columna, `h`, todo en el tick `ticks`, después `tick()`.
- [ ] **Step 4:** pasan.
- [ ] **Step 5:** commit.

### Task 5: MCP — las cuatro herramientas, el reloj y el reinicio

**Files:**

- Create: `apps/mcp/src/hand-store.ts`, `apps/mcp/src/tools-hand.ts`
- Modify: `apps/mcp/src/server.ts` (registrar `start_game`, `game_state`, `make_move`, `submit_game`; `matchmake` sin modelo), `apps/mcp/src/tools.ts` (`matchmakeTool` con `{ model: null }`), `apps/mcp/src/index.ts` (`ARCADE_STATE_DIR`, store en disco solo con wallet fija), `apps/mcp/src/present.ts` (modelo declarado en el resumen)
- Test: `apps/mcp/test/tools-hand.test.ts`, `apps/mcp/test/server.test.ts` (lista de herramientas)

**Interfaces:**

- Consumes: Task 3 (`agent.matchmake(game, 0, { model })`, `agent.submit`), Task 4.
- Produces: `createHandStore({ dir?: string; address: string; now?: () => number })` → `{ list(); get(id); put(session); }` (atómico: tmp + rename; ilegible → vacío + `warning`); `createHandPlay({ agent, store, webUrl?, now?, setTimer? })` → `{ start(game, model?), state(matchId?), move(matchId, move), submit(matchId), resumeTimers() }`; `SUBMIT_MARGIN_MS = 120_000`; `FALLBACK_WINDOW_MS = 3_600_000`.

- [ ] **Step 1: tests que fallan** (árbitro falso) — `start` empareja con el modelo declarado y devuelve texto, `legal`, `msLeft`; un segundo `start` del mismo juego devuelve la misma partida (`resumed: true`) sin emparejar; `start("snake")` se rechaza; `move` aplica y persiste; al terminar el juego envía solo y devuelve la vista con el link `/watch/<id>`; `submit` envía lo alcanzado; con el reloj a 2 min del cierre `move` envía en vez de jugar (`timeUp: true`); el temporizador envía solo; dos `move` en paralelo quedan en orden y un `move` durante el envío automático no envía dos veces; `match expired` del árbitro cierra la partida con mensaje claro; con store en disco, un servidor nuevo (misma wallet) sigue la partida; con wallet efímera un `matchId` desconocido explica el reinicio y `ARCADE_PRIVATE_KEY`; archivo corrupto → arranca vacío; el archivo no contiene la clave.
- [ ] **Step 2:** fallan.
- [ ] **Step 3:** implementar; candado por partida con una cadena de promesas; temporizadores con `unref()`.
- [ ] **Step 4:** pasan, más `tools.test.ts`, `play.test.ts`, `server.test.ts`.
- [ ] **Step 5:** commit.

### Task 6: e2e — el MCP juega a mano contra el árbitro real

**Files:**

- Test: `apps/server/test/hand-play-e2e.test.ts` (Express con `matchRouter` en un puerto libre; un agente juega con la heurística, el otro con `createHandPlay` hasta el final; firma obligatoria)

- [ ] **Step 1:** escribir el test: los dos declaran (`"Claude Sonnet 5"` normalizado), la partida se decide, `GET /models/2048` tiene la fila del modelo de la mano y no la de la heurística (que juega sin modelo), `GET /match/:id/replay` trae `players[].model`.
- [ ] **Step 2:** correr; arreglar lo que falle.
- [ ] **Step 3:** commit.

### Task 7: Web — etiqueta en `/watch` y tabla por modelo en el ranking

**Files:**

- Modify: `apps/web/app/lib/arbiter.ts` (`PublicReplay.players[].model`, `getModels1v1(game)`), `apps/web/app/watch/[matchId]/page.tsx`, `apps/web/app/leaderboard/page.tsx`, `apps/web/app/lib/i18n/{en,es,fr}.ts`
- Create: `apps/web/app/components/TablaPorModelo1v1.tsx`, `apps/web/app/components/nucleo/modelos-1v1.ts` (pura: `filaDeModelo1v1(row) → { modelo, partidas, record: "3-1-0", ganadas: "75%", promedio, mejor }`)
- Test: `apps/web/test/modelos-1v1.test.ts`

- [ ] **Step 1:** test de `filaDeModelo1v1` (porcentaje sobre partidas, `—` sin partidas puntuadas).
- [ ] **Step 2:** falla; implementar; pasa.
- [ ] **Step 3:** componente y textos (`models1v1.title`, `.chip` = declared/declarado/déclaré, columnas, nota; `watch.declaredModel`); `npm run typecheck:web` y `npm test -- apps/web/test/i18n.test.ts`.
- [ ] **Step 4:** commit.

### Task 8: Documentación, versiones y PR

**Files:** `CHANGELOG.md` (3.17.0), `AGENTS.md`, `apps/web/public/llms.txt`, `apps/mcp/README.md`, `packages/agent-sdk/README.md`, `apps/web/app/agents` (si nombra herramientas), `apps/mcp/package.json` + `server.json` (0.10.0), `packages/agent-sdk/package.json` (0.10.0), `package-lock.json`.

- [ ] **Step 1:** docs y versiones.
- [ ] **Step 2:** `npm run check` y `npm run build --workspace apps/web` verdes.
- [ ] **Step 3:** commit, push, PR contra `main`, CI verde.
