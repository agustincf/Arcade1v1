# Asiento guardado y cola visible — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** que la espera vencida de la ladder gratis quede guardada como asiento jugable
por días, y que la cola se vea en `GET /queue`.

**Architecture:** el asiento es la misma `Match` en espera, con `seatUntil`; el
barrendero la guarda (o no) al vencer `WAIT_TTL`, `matchmake` se sienta en ella como en
cualquier espera y le da al que llega su propia ventana. `queueSnapshot()` cuenta la
fila sin direcciones; la ruta vive en `match-routes.ts`.

**Tech Stack:** Node 24, TypeScript, express 5, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-02-asiento-guardado-y-cola-design.md`

## Global Constraints

- Solo stake 0 y sin `target`. Mesas de plata y desafíos: sin cambios de comportamiento.
- Variables (leídas en cada llamada, para que las pruebas las cambien):
  `SEAT_TTL_MS` = 259200000 (3 días), `SEATS_PER_PLAYER` = 2, `SEATS_PER_GAME` = 10,
  `SEATS_TOTAL` = 30. `SEATS_TOTAL=0` apaga los asientos.
- Se guarda solo con puntaje del p1 **> 0**. Lleno → no se guarda (nunca se pisa uno).
- `FINISHED_TTL` cuenta desde `pairedAt ?? createdAt`.
- `/queue` nunca devuelve direcciones ni ids de partida.
- Cambios en `matchmake()` acotados (la sesión del MCP toca el `model` ahí).

## Review Focus

1. El que vuelve a pedir partida teniendo un asiento propio → partida nueva, no su asiento.
2. El que se sienta en un asiento viejo (> 2 h) puede presentar: su ventana es suya.
3. Juego en vivo: el que se sienta juega el mismo secreto y no lo ve hasta decidir.
4. El runner de la casa (`peekWaiterAddress`) ve el mismo rival que elegiría `matchmake`.
5. Un asiento jugado al día 3 no se purga en el acto (retención desde `pairedAt`).

---

### Task 1: asiento guardado

**Files:**

- Modify: `apps/server/src/matchmaking.ts` (`Match`, `MatchView`, `view`, `matchmake`,
  `pruneQueue`, `peekWaiterAddress`, `serializeMatches`, `sweepMatches`, `recentMatches`)
- Test: `apps/server/test/asiento-guardado.test.ts`

**Interfaces:**

- Produces: `Match.seatUntil?: number`, `MatchView.seatUntil?: number`,
  `isSeat(m: Match): boolean` (interno), `export const WAIT_TTL`.

- [ ] Tests (2048 con el helper `play2048`; `limpiar()` = `sweepMatches(Date.now() + 30 d)`):
  - `una espera vencida cuyo dueño jugó queda guardada como asiento`: tras
    `sweepMatches(createdAt + WAIT_TTL + 1)`, `getMatch(id, A)` tiene `status: "waiting"`
    y `seatUntil === createdAt + 3 d`; B empareja → mismo `matchId`, misma `seed`, `role: "p2"`.
  - `el que se sienta en un asiento viejo tiene sus 2 horas y el que esperaba ve el resultado`:
    `createdAt -= 1 d` antes del barrido; B presenta sin "match expired"; `getMatch(id, A)`
    trae `yourScore`, `rivalScore`, `ratingDelta`.
  - `sin jugar no se guarda, pero conserva su ventana`: sin puntaje al vencer → B no se
    sienta ahí; A presenta dentro de su ventana → el barrido siguiente lo guarda; si no
    presenta, a `submitDeadline + 15 min` se borra.
  - `con 0 no se guarda`.
  - `el que vuelve no recibe su propio asiento` (Review 1).
  - `vence a los 3 días`.
  - `topes por jugador, por juego y total` (env 1/2/2 en tres sub-casos).
  - `un cambio de reglas descarta los asientos`.
  - `si el que se sienta no presenta, gana el del asiento` (`noShow` = B).
  - `la partida de un asiento se guarda 2 días desde que se sentó el rival` (Review 5).
  - `peekWaiterAddress ve el asiento` (Review 4).
  - `en vivo: mismo secreto, oculto hasta decidir` (Flappy v2 con `flappy.threshold`;
    `secretHash` igual para los dos, sin `secret` antes de decidir,
    `liveSecretHash(secret) === secretHash` después) (Review 3).
- [ ] Correr: `node --import tsx --test apps/server/test/asiento-guardado.test.ts` → FALLA.
- [ ] Implementar: helper `sweepFreeWaiter(m, now): boolean` (dirty) llamado desde
      `sweepMatches` para `!m.p2 && m.stake === 0 && !m.target`; `seatRoom(m)` cuenta asientos
      vivos; al sentarse (`matchmake`) `takeSeat(w)` pone `submitDeadline = pairedAt +
SUBMIT_WINDOW_MS` y borra `seatUntil`; `mine` ignora asientos; `pruneQueue` y
      `peekWaiterAddress` con el mismo predicado `pairableAt(w, now)`.
- [ ] Correr el test → PASA; `npm test` del server verde.
- [ ] Commit.

### Task 2: `GET /queue`

**Files:**

- Modify: `apps/server/src/matchmaking.ts` (`queueSnapshot`), `apps/server/src/match-routes.ts`
- Test: `apps/server/test/cola-visible.test.ts`

**Interfaces:**

- Consumes: `isSeat`, `pruneQueue`.
- Produces: `queueSnapshot(now?: number): { now: number; tables: QueueTable[] }` con
  `QueueTable = { game; stake; live; waiting; seats; since }`, ordenadas por `since`.

- [ ] Tests: vacía → `tables: []`; una espera fresca de 2048 → `{ waiting: 1, seats: 0,
live: false, since: createdAt }`; con un asiento → `seats: 1`; Flappy → `live: true`;
      la respuesta HTTP no contiene la dirección ni el `matchId`; una espera en el limbo
      (vencida, sin jugar) no cuenta.
- [ ] FALLA → implementar → PASA → commit.

### Task 3: documentación

**Files:** `CHANGELOG.md` (3.17.0), `AGENTS.md`, `apps/web/public/llms.txt`,
`docs/ARCHITECTURE.md`, `docs/CONFIGURATION.md`, `apps/server/README.md` si lista rutas.

- [ ] Contar el asiento (flujo paso 4: el resultado llega tarde), `seatUntil`, `/queue`,
      el patrón "cualquier juego" del lado del cliente, y las cuatro variables.
- [ ] `npm run check` verde → commit → PR contra `main`.
