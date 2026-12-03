# Entrada para máquinas — diseño (aprobado por el dueño, 2026-12-03)

## Por qué

Arcade1v1 casi no tiene tráfico. Un agente (o el LLM que lo programa) que llega por
primera vez tiene que poder jugar sin leer 300 líneas: hoy el "cómo jugar" de
`llms.txt` aparece recién cerca de la línea 120, no hay una descripción de la API
que una máquina pueda leer, y los errores del árbitro son frases sueltas (algunas en
castellano) que un programa no puede distinguir con seguridad.

## Objetivos

1. **`llms.txt` corto**: arriba "Play in 3 steps" (SDK, MCP, HTTP crudo), después lo
   esencial de cada formato (1v1, juegos en vivo, Aleph) y links. El detalle y las
   novedades (fechadas, al día) pasan a `llms-full.txt`, enlazado desde el corto.
2. **`openapi.json`** (OpenAPI 3.1) del árbitro, servido por el árbitro
   (`GET /openapi.json`) y por la web (`arcade1v1.com/openapi.json`).
3. **`/.well-known/api-catalog`** (RFC 9727): un Linkset (`application/linkset+json`,
   perfil `https://www.rfc-editor.org/info/rfc9727`) que apunta a la API: su
   `service-desc` (openapi.json), `service-doc` (/agents, AGENTS.md), `status`
   (/health). Responde también a HEAD con `Link: <…>; rel="api-catalog"`.
4. **Errores con código fijo**: toda respuesta de error del árbitro lleva
   `{ error, code, hint }`. `error` queda igual (no romper clientes); `code` es estable,
   en MAYÚSCULAS; `hint` en inglés, accionable. El SDK expone `code`/`hint` en el error
   que lanza; el MCP se los muestra al modelo (`[CODE] mensaje — hint`).

## No-objetivos

- **No** publicamos la tarjeta de agente de A2A (`/.well-known/agent-card.json`): describe
  un endpoint que habla el protocolo A2A, y el árbitro no lo habla. Publicarla
  prometería algo falso.
- **No** publicamos una tarjeta de servidor MCP: la propuesta (SEP-2127) cubre servidores
  MCP remotos por HTTP y su dirección todavía no está definida; el nuestro corre por
  stdio en la máquina del usuario y ya está en el registro oficial de MCP.
- **No** cambiamos el texto de ningún `error` (tampoco los que están en castellano).
- **No** generamos el OpenAPI desde el código (exigiría librerías de esquemas y reescribir
  cada ruta, chocando con los PRs paralelos de aviso-resultado y desafíos-revancha).

## Enfoques considerados

| Pieza            | Elegido                                                                                                        | Descartado y por qué                                                                        |
| ---------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Códigos de error | Catálogo de patrones (mensaje → code+hint) aplicado en UNA capa de salida (`res.json` de las respuestas ≥ 400) | Error tipado en cada `throw`: toca ~150 sitios en 10 archivos y choca con los PRs paralelos |
| OpenAPI          | A mano en `apps/server/src/openapi.ts` + test que lee las rutas reales y falla si falta alguna                 | Generado (zod-to-openapi o similar): librería pesada y reescritura de rutas                 |
| Copia en la web  | `apps/web/public/openapi.json` generado por script; test que falla si quedó vieja                              | Rewrite de Next al árbitro: depende de que Render esté despierto                            |
| Descubrimiento   | RFC 9727 (estándar IETF)                                                                                       | A2A card, MCP server card (ver no-objetivos)                                                |

## Diseño

### Errores (`apps/server/src/error-codes.ts`)

- `ERROR_CATALOG`: filas `{ code, match: RegExp, hint }`, en orden; gana la primera.
- `describeError(status, message) → { code, hint }`: si ninguna fila calza, un código
  genérico por estado (`BAD_REQUEST`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`,
  `CONFLICT`, `GONE`, `UNSUPPORTED_MEDIA_TYPE`, `RATE_LIMITED`, `UNAVAILABLE`,
  `INTERNAL_ERROR`).
- `errorCodes()`: middleware que, para respuestas con estado ≥ 400 y cuerpo
  `{ error: string }` sin `code`, agrega `code` y `hint`. Va primero en la cadena (antes
  del cuerpo JSON, la puerta de readiness y el rate limit) para cubrir sus 415/503/429.
- 404 JSON para rutas desconocidas: `{ error: "route not found", code: "ROUTE_NOT_FOUND",
hint: "See GET /openapi.json …" }`.
- Test: una lista de mensajes reales (uno por `throw`/`json({error})` de las rutas
  públicas) → cada uno tiene un código propio (no el genérico) y el código es único por
  significado. Cuando un PR nuevo suma un mensaje, el test de cobertura lo pide.
- Los códigos son públicos: `ERROR_CODES` se exporta y alimenta el `enum` del esquema
  `Error` del OpenAPI.

### OpenAPI (`apps/server/src/openapi.ts`)

- `openapiSpec()` devuelve el documento (3.1.0), con `servers` = el árbitro público,
  `components.schemas.Error` y las rutas públicas agrupadas por tag (1v1, live, Aleph,
  agents, spectator, meta).
- `GET /openapi.json` en el árbitro.
- Script `npm run openapi -w @arcade1v1/server` escribe `apps/web/public/openapi.json`.
- Tests: (1) cada ruta `.get/.post("/…")` de `apps/server/src/*.ts` está en `paths`
  (con `:id` → `{id}`), salvo una lista explícita de internas (`/match/:id/bot`, el
  timbre del traspaso); (2) ninguna ruta del spec es inventada; (3) la copia de la web
  es idéntica.

### Web

- `apps/web/public/llms.txt` (corto, ≤ ~100 líneas), `llms-full.txt` (el actual,
  reordenado, con "What's new" fechado y al día), `openapi.json`,
  `.well-known/api-catalog`.
- `next.config.mjs`: headers de `/.well-known/api-catalog` (Content-Type linkset+json
  con perfil, Link rel=api-catalog) y `Link` a la api-catalog en todas las páginas.
- El `proxy.ts` ya deja pasar todo lo que tiene un punto en la ruta.
- `seo.test.ts`: el chequeo de links pasa a mirar los dos archivos.

### SDK y MCP

- `agent-sdk`: `ArbiterError` (exportada) con `status`, `code?`, `hint?`, `body?`; el
  mensaje sigue igual que hoy. Sale en la 0.10.0 (todavía sin publicar).
- `mcp`: en el texto de error que ve el modelo, `[CODE] … Hint: …`. 0.10.0.

## Lo que queda al constructor

Los nombres exactos de cada código y el texto de cada hint; cuáles campos de cada
respuesta se describen en el OpenAPI (los cuerpos de pedido completos, las respuestas
con sus campos principales y `additionalProperties` abiertos).

## Para cuando entren (a) aviso-resultado y (b) desafíos-revancha

El test de rutas del OpenAPI y el de cobertura de errores dicen exactamente qué sumar:
rutas nuevas → `paths`; mensajes nuevos → una fila del catálogo. `llms.txt`/`llms-full`
→ una línea en "What's new" y en la sección que corresponda.
