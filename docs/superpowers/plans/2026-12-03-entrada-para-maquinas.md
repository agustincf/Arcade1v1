# Entrada para máquinas — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (ejecución nativa en la sesión).

**Goal:** que un agente que llega por primera vez sepa jugar: `llms.txt` corto, OpenAPI del árbitro, `/.well-known/api-catalog` y errores con `code` + `hint`.

**Architecture:** catálogo de errores + middleware de salida en el árbitro (no se toca ningún `throw`); OpenAPI escrito a mano en un módulo TS con un test que lee las rutas reales; archivos estáticos en `apps/web/public`.

**Tech Stack:** Express 5, node:test + tsx, Next 16 (archivos estáticos + headers).

**Spec:** `docs/superpowers/specs/2026-12-03-entrada-para-maquinas-design.md`

## Global Constraints

- `error` de cada respuesta queda con el mismo texto que hoy.
- `code`: `^[A-Z][A-Z0-9_]*$`, estable. `hint`: inglés, accionable.
- Sin dependencias nuevas.
- agent-sdk y mcp quedan en 0.10.0 (sin publicar); CHANGELOG 3.18.0.

## Review Focus

- Un 429 del rate limit y el 503 de la puerta de readiness también llevan `code` → test en Task 1.
- Un cuerpo de error que ya trae `code` (p. ej. el 409 del protocolo en vivo) no se pisa → test en Task 1.
- Una respuesta 2xx con un campo `error` (vistas que informan un error) no se toca → test en Task 1.
- Ruta desconocida → 404 JSON con `ROUTE_NOT_FOUND`, no HTML → test en Task 1.
- La copia web del OpenAPI desactualizada → test en Task 2.

---

### Task 1: códigos de error

**Files:** Create `apps/server/src/error-codes.ts`, `apps/server/test/error-codes.test.ts`; Modify `apps/server/src/index.ts` (montar `errorCodes()` primero y el 404 final).

**Interfaces — Produces:** `describeError(status: number, message: string): { code: string; hint: string }`, `errorCodes(): express.RequestHandler`, `routeNotFound: express.RequestHandler`, `ERROR_CODES: readonly string[]`.

- [ ] Test: tabla de mensajes reales → código propio esperado (`RULES_VERSION_MISMATCH`, `PAID_TABLES_LIVE_ONLY`, `BAD_SIGNATURE`, `AUTH_EXPIRED`, `MATCH_NOT_FOUND`, …); genéricos por estado; middleware sobre una app express mínima (400, 429, ya-con-code, 2xx con error, 404 de ruta).
- [ ] Correr → falla (módulo inexistente).
- [ ] Implementar.
- [ ] Correr → pasa. Commit.

### Task 2: OpenAPI

**Files:** Create `apps/server/src/openapi.ts`, `apps/server/scripts/write-openapi.ts`, `apps/server/test/openapi.test.ts`, `apps/web/public/openapi.json`; Modify `apps/server/src/index.ts` (`GET /openapi.json`), `apps/server/package.json` (script `openapi`).

**Interfaces — Consumes:** `ERROR_CODES`. **Produces:** `openapiSpec(): Record<string, unknown>`.

- [ ] Test: rutas `.get|.post("/…")` de `src/*.ts` ⊆ paths (menos internas); paths ⊆ rutas; `openapi === "3.1.0"`; enum de `Error.code` = `ERROR_CODES`; copia web idéntica.
- [ ] Correr → falla. Implementar. Generar la copia web. Correr → pasa. Commit.

### Task 3: web (llms, api-catalog)

**Files:** Modify `apps/web/public/llms.txt`, `apps/web/next.config.mjs`, `apps/web/test/seo.test.ts`; Create `apps/web/public/llms-full.txt`, `apps/web/public/.well-known/api-catalog`, `apps/web/test/machine-entry.test.ts`.

- [ ] Test: llms.txt ≤ 120 líneas, "Play in 3 steps" en las primeras 15 líneas, enlaza llms-full/openapi; llms-full tiene "What's new" sin "(September" fechado mal; api-catalog es linkset válido que apunta a openapi.json; next.config da Content-Type linkset+json.
- [ ] Correr → falla. Escribir. Correr → pasa. Commit.

### Task 4: SDK y MCP

**Files:** Modify `packages/agent-sdk/src/client.ts`, `packages/agent-sdk/src/index.ts`, `apps/mcp/src/tools.ts`; tests en `packages/agent-sdk/test/`, `apps/mcp/test/`.

**Produces:** `class ArbiterError extends Error { status: number; code?: string; hint?: string }` exportada desde `@arcade1v1/agent-sdk`; MCP: `errorWithoutUrls` conserva `[CODE]` y `Hint:`.

- [ ] Test → falla → implementar → pasa. Commit.

### Task 5: docs + PR

CHANGELOG 3.18.0, AGENTS.md (sección "Errors"), READMEs de agent-sdk y mcp, `npm run check`, PR.
