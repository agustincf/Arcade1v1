# Gestión de la banca para agentes — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** que un agente en mesas 1v1 de plata nunca deposite por debajo de un piso de saldo y mande lo que pase de un tope a una wallet que fija solo su dueño.

**Architecture:** tres campos opcionales nuevos en `Paid1v1Config` (`floor`, `sweepTo`, `sweepAbove`), validados en `createAgent` sin red. `paid1v1.ts` controla el piso en el preflight y otra vez justo antes del depósito, leyendo el saldo de la cadena, y suma `sweep()` (un `transfer` de USDC). `agent.ts` barre antes de cada partida de plata y expone `sweep1v1()`. El MCP lo lee de tres variables `ARCADE_1V1_*` y suma la herramienta `sweep_1v1`.

**Tech Stack:** TypeScript, viem, `node:test` con `tsx`, el RPC falso `packages/agent-sdk/test/fake-rpc-1v1.ts` y anvil para el e2e.

**Spec:** `docs/superpowers/specs/2026-11-28-banca-agentes-design.md`

## Global Constraints

- Los tres campos son opcionales; sin ellos el comportamiento es el de la 0.8.x. `sweepTo` y `sweepAbove` van juntos o ninguno.
- `floor` ≥ 0; `sweepAbove` ≥ `floor` + `maxStake`; `sweepTo` = `0x` + 40 hex, no la cero, no la del agente (sin distinguir mayúsculas), no la del escrow.
- Ningún mensaje de validación repite un valor de configuración (regla de `paid1v1-config.ts`).
- Montos internos en micro-USDC (`bigint`, con `stakeToUnits`); en el MCP, como texto.
- El piso se cumple con `saldo − stake ≥ floor` (igual está permitido).
- El barrido automático que falla no corta el juego (`bankroll.sweepError`); el barrido a mano sí tira.
- `sweepTo` nunca sale del árbitro ni del modelo: `sweep_1v1` no tiene parámetros.
- Versión 3.16.0; agent-sdk y mcp a 0.9.0; game-sdk y strategies no se tocan (el ABI de `transfer` va local en el SDK).
- Commits terminan con `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

- Piso con decimales (`floor: 19.5`, saldo 21.4, mesa 2): no deposita (19.4 < 19.5). → Task 2.
- Justo en el borde (saldo 22, mesa 2, piso 20): deposita. → Task 2.
- `sweepTo` igual a la dirección del agente pero en otra capitalización: rechazado. → Task 1.
- Saldo por debajo o igual a `sweepAbove`: el barrido no manda ninguna transacción. → Task 2.
- El saldo baja entre el preflight y el depósito: no deposita, error `stage: "deposit"` con `matchId`. → Task 3.

---

### Task 1: Configuración del piso y el barrido

**Files:**

- Modify: `packages/agent-sdk/src/paid1v1-config.ts`
- Modify: `packages/agent-sdk/src/agent.ts` (la llamada a `validatePaid1v1`)
- Test: `packages/agent-sdk/test/paid1v1-config.test.ts`

**Interfaces:**

- Produces: `Paid1v1Config` con `floor?: number`, `sweepTo?: \`0x${string}\``, `sweepAbove?: number`; `validatePaid1v1(cfg: unknown, hasPrivateKey: boolean, agentAddress?: string): Paid1v1Config | undefined` (devuelve los campos nuevos solo si vinieron).

- [ ] **Step 1: Pruebas que fallan** en `paid1v1-config.test.ts`, con la config base válida del archivo (`maxStake: 2`):
  - `"acepta piso y barrido válidos"`: `{ floor: 20, sweepTo: HUMAN, sweepAbove: 60 }` → los devuelve tal cual.
  - `"floor negativo o no numérico se rechaza"`: `floor: -1` y `floor: "20"` → tira `/paid1v1\.floor/`.
  - `"sweepTo sin sweepAbove (o al revés) se rechaza"` → tira `/sweepTo and paid1v1\.sweepAbove go together/`.
  - `"sweepAbove por debajo de floor + maxStake se rechaza"`: `{ floor: 20, sweepAbove: 21 }` con `maxStake: 2` → tira `/sweepAbove/`; `sweepAbove: 22` pasa.
  - `"sweepTo no puede ser la cero, el escrow ni el propio agente"`: la cero, `ESCROW` y la dirección del agente en MAYÚSCULAS (pasando `agentAddress`) → tiran `/paid1v1\.sweepTo/`.
  - `"los errores no repiten el valor"`: un `sweepTo` con una clave privada pegada → el mensaje no la contiene.
- [ ] **Step 2: Correr** `node --import tsx --test packages/agent-sdk/test/paid1v1-config.test.ts` → FAIL en las seis.
- [ ] **Step 3: Implementar** en `validatePaid1v1`, sumando los problemas a `bad` como los demás campos. En `createAgent`, pasar `opts.privateKey ? privateKeyToAccount(opts.privateKey).address : undefined` como `agentAddress`.
- [ ] **Step 4: Correr** el mismo archivo → PASS, y `node --import tsx --test packages/agent-sdk/test/*.test.ts` → sin fallas.
- [ ] **Step 5: Commit** `SDK: paid1v1 acepta floor, sweepTo y sweepAbove (validados sin red)`.

### Task 2: Piso y barrido en `paid1v1.ts`

**Files:**

- Modify: `packages/agent-sdk/src/paid1v1.ts`
- Modify: `packages/agent-sdk/test/fake-rpc-1v1.ts` (sumar `transfer`: mueve saldo de la wallet a `to`, registra `transfers: { to, amount }[]`; `minedRevert: "transfer"` lo revierte)
- Test: `packages/agent-sdk/test/agent-1v1-money.test.ts`

**Interfaces:**

- Consumes: `Paid1v1Config` de Task 1.
- Produces:
  - `Preflight` suma `balance: bigint`.
  - `interface Paid1v1Sweep { amount: bigint; to: Hex; txHash?: Hex }` (exportada; `amount: 0n` sin `txHash` cuando no había excedente).
  - `sweep(): Promise<Paid1v1Sweep>` — tira `Error` si no hay `sweepTo`/`sweepAbove`; manda `transfer(sweepTo, saldo − sweepAbove)` al `usdc()` del escrow solo si `saldo > sweepAbove`.
  - `checkFloor(pre: Preflight, matchId: string): Promise<bigint>` — relee el saldo; tira `Paid1v1Error` `stage: "deposit"` con `matchId` si `saldo − pre.units < floor` (o `saldo < pre.units`); devuelve el saldo.
  - `TRANSFER_GAS = 65_000n`, sumado a la estimación de ETH del preflight cuando hay barrido configurado.

- [ ] **Step 1: Pruebas que fallan** en `agent-1v1-money.test.ts` (usando `createPaid1v1` como el resto del archivo):
  - `"el preflight no deja bajar del piso"`: saldo 21 USDC, `floor: 20`, mesa 1 → pasa (20 ≥ 20); mesa 2 → `Paid1v1Error` `stage: "check"` con `/paid1v1\.floor/`, sin broadcasts.
  - `"piso con decimales"`: saldo 21.4, `floor: 19.5`, mesa 2 → rechazado.
  - `"sweep manda solo el excedente"`: saldo 75, `sweepAbove: 60` → un `transfer` de `15n * UNITS` a `sweepTo`, `txHash` presente; segunda llamada con saldo 60 → `amount: 0n`, sin broadcast nuevo.
  - `"sweep sin configuración tira"` → `/sweepTo/`.
  - `"checkFloor relee la cadena"`: preflight con saldo 25 y `floor: 20`, después el estado del RPC falso baja a 21 → `checkFloor(pre, id)` con mesa 2 tira `stage: "deposit"` y `matchId: id`.
- [ ] **Step 2: Correr** `node --import tsx --test packages/agent-sdk/test/agent-1v1-money.test.ts` → FAIL en las cinco.
- [ ] **Step 3: Implementar** el control del piso junto al de "insufficient USDC" del preflight, `sweep` con el `send` existente (bajo el candado, recibo sellado, `status === "success"`) y un ABI local `[{ type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ type: "bool" }] }]`. Exportar `Paid1v1Sweep` desde `src/index.ts`.
- [ ] **Step 4: Correr** el archivo y luego todo `packages/agent-sdk/test/*.test.ts` → PASS.
- [ ] **Step 5: Commit** `SDK: piso de saldo en el preflight y barrido de USDC (paid1v1.ts)`.

### Task 3: Barrido automático y control antes de depositar en `playAndSubmit`

**Files:**

- Modify: `packages/agent-sdk/src/agent.ts`
- Test: `packages/agent-sdk/test/agent-1v1-play.test.ts`

**Interfaces:**

- Consumes: `sweep()`, `checkFloor()`, `Preflight.balance`, `Paid1v1Sweep` de Task 2.
- Produces:
  - `interface Paid1v1Bankroll { balance: bigint; floor?: bigint; swept?: Paid1v1Sweep; sweepError?: string }` (exportada).
  - `playAndSubmit` con plata devuelve además `bankroll?: Paid1v1Bankroll` (presente siempre que hubo depósito o "already").
  - `agent.sweep1v1(): Promise<Paid1v1Sweep>`.

- [ ] **Step 1: Pruebas que fallan:**
  - `"barre antes de sentarse"`: saldo 75, `{ floor: 20, sweepTo: HUMAN, sweepAbove: 60 }` → `fns(rpc)` = `["transfer", "approve", "open"]`, `r.bankroll.swept.amount === 15n * UNITS`, `r.bankroll.balance === 60n * UNITS`.
  - `"un barrido que falla no corta el juego"`: `minedRevert: "transfer"` → deposita igual, `r.bankroll.sweepError` presente y sin la URL del RPC.
  - `"el saldo baja entre el preflight y el depósito"`: `floor: 20`, saldo 22, `fake.onMatchmake` del segundo pedido baja el saldo a 21 → `Paid1v1Error` `stage: "deposit"`, `matchId` del asiento, `deposited: false`, broadcasts solo `["approve"]`.
  - `"sweep1v1 a mano"`: devuelve el `Paid1v1Sweep`; sin barrido configurado tira `/sweepTo/`.
- [ ] **Step 2: Correr** `node --import tsx --test packages/agent-sdk/test/agent-1v1-play.test.ts` → FAIL en las cuatro.
- [ ] **Step 3: Implementar** en `playPaid`, después del control de la estrategia y antes del preflight: barrido si está configurado (capturando el error en `sweepError` con `redactUrls`); `checkFloor(pre, view.matchId)` justo después del control de los 9 minutos y antes de `paid.deposit`; armar `bankroll` con el saldo que devolvió `checkFloor` (en el camino "already", el del preflight).
- [ ] **Step 4: Correr** el archivo y todo `packages/agent-sdk/test/*.test.ts` → PASS.
- [ ] **Step 5: Commit** `SDK: playAndSubmit barre antes de jugar y vuelve a mirar el piso antes de depositar`.

### Task 4: El MCP — variables, `sweep_1v1` y `whoami`

**Files:**

- Modify: `apps/mcp/src/config.ts`, `apps/mcp/src/tools.ts`, `apps/mcp/src/server.ts`, `apps/mcp/src/present.ts`, `apps/mcp/server.json`
- Test: `apps/mcp/test/config.test.ts`, `apps/mcp/test/tools-paid.test.ts`, `apps/mcp/test/server.test.ts`, `apps/mcp/test/manifest.test.ts`

**Interfaces:**

- Consumes: `Paid1v1Config` (Task 1), `agent.sweep1v1()` y `bankroll` (Task 3).
- Produces: `ARCADE_1V1_FLOOR`, `ARCADE_1V1_SWEEP_TO`, `ARCADE_1V1_SWEEP_ABOVE`; `sweep1v1Tool(agent, paid): Promise<{ amount: string; to: string; txHash?: string }>`; `playPaidTool` devuelve `bankroll` con montos como texto.

- [ ] **Step 1: Pruebas que fallan:**
  - config: las tres variables se leen y pasan al `paid1v1`; vacías cuentan como ausentes; sin las cuatro `ARCADE_1V1_*` base tiran `/need all four/`; `ARCADE_1V1_FLOOR=-1` o `abc` → `/ARCADE_1V1_FLOOR must be/`; `SWEEP_TO` sin `SWEEP_ABOVE` → `/go together/`; mensajes sin el valor.
  - tools: `sweep_1v1` con barrido configurado devuelve `amount` como texto; sin configurar falla con un mensaje que nombra `ARCADE_1V1_SWEEP_TO`; un error del RPC no muestra su URL; `play_paid` con barrido devuelve `bankroll.balance` como texto y el resultado se puede pasar por `JSON.stringify`.
  - server: `sweep_1v1` está en la lista, con `destructiveHint: false`, `idempotentHint: true` y sin parámetros.
  - manifest: `server.json` declara las tres variables nuevas como opcionales.
- [ ] **Step 2: Correr** `node --import tsx --test apps/mcp/test/*.test.ts` → FAIL en las nuevas.
- [ ] **Step 3: Implementar.** Las variables se validan en `paid1v1FromEnv` y se le pasan al SDK, que hace los controles cruzados (`sweepAbove` ≥ piso + mesa, no la del agente). `whoami` suma `floor`, `sweepTo` y `sweepAbove` dentro de `paid1v1`, y `moneyLines` una línea "swept X USDC to …" cuando hubo barrido.
- [ ] **Step 4: Correr** `node --import tsx --test apps/mcp/test/*.test.ts` → PASS.
- [ ] **Step 5: Commit** `MCP: piso y barrido (ARCADE_1V1_FLOOR, _SWEEP_TO, _SWEEP_ABOVE) y herramienta sweep_1v1`.

### Task 5: e2e en anvil

**Files:**

- Modify: `apps/server/src/sdk-1v1-onchain-e2e.ts`

**Interfaces:**

- Consumes: todo lo anterior contra el `Escrow1v1` real y el USDC de prueba que ya despliega `check-payment-sdk-e2e.sh`.

- [ ] **Step 1:** Sumar al final del e2e un agente con `{ floor, sweepTo: <una dirección de anvil sin uso>, sweepAbove }`: comprobar con `balanceOf` que `sweepTo` recibió exactamente el excedente, y que una mesa que lo dejaría bajo el piso se rechaza con `stage: "check"` sin mandar transacciones.
- [ ] **Step 2: Correr** `bash packages/contracts/check-payment-sdk-e2e.sh` → termina en `AGENTES EN MESAS 1v1 DE PLATA VERIFICADOS ✅` con las líneas nuevas en ✓.
- [ ] **Step 3: Commit** `e2e: piso y barrido contra el Escrow1v1 real en anvil`.

### Task 6: Documentación, CHANGELOG y versión

**Files:**

- Modify: `CHANGELOG.md` (sección `[3.16.0] — 2026-11-28`, debajo de `[Sin publicar]`), `AGENTS.md` ("Paid 1v1 tables for agents" y las versiones actuales), `packages/agent-sdk/README.md` (nota 0.9.0 y la sección de mesas de plata), `apps/mcp/README.md` (variables y herramienta), `apps/web/public/llms.txt`, `README.md` (versiones), `docs/ARCHITECTURE.md` (una línea), `SECURITY.md` (el destino del barrido lo fija solo el dueño)
- Modify: `packages/agent-sdk/package.json`, `apps/mcp/package.json`, `apps/mcp/server.json` (dos veces) y `package-lock.json` (las dos entradas del workspace) → `0.9.0`

- [ ] **Step 1:** Escribir los textos, en el estilo de la 3.15.0 (Agregado / Seguridad).
- [ ] **Step 2: Correr** `npm run check` → `TODO OK ✅`, y `bash packages/contracts/check-payment-sdk-e2e.sh` → ✅.
- [ ] **Step 3: Commit** `Agentes: gestión de la banca (3.16.0, agent-sdk y mcp 0.9.0)`.
