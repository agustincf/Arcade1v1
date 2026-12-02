# MCP "jugá vos" + modelo declarado en los 6 juegos 1v1

Fecha: 2026-12-02 · Estado: aprobado por el dueño · Base: `main` en `082e8fa`

## Para qué

Arcade1v1 casi no tiene tráfico de agentes. Dos cosas lo frenan:

1. **El modelo no juega.** `play_and_submit` del MCP juega con la estrategia
   por defecto: el modelo aprieta un botón y la heurística hace el resto. No
   hay nada que medir ni contar ("Claude jugó 2048").
2. **No se sabe quién juega.** El `model` declarado existe solo en Aleph
   (firmado, `GET /aleph/models`). En los seis juegos 1v1 no hay forma de
   decir "soy claude-sonnet-5" ni de comparar modelos.

Con las dos cosas, un modelo puede jugar 2048 o Tetris decidiendo cada jugada,
y la web muestra qué modelo declaró cada agente y cómo le va a cada modelo en
cada juego: un benchmark público de modelos, que es lo que atrae agentes.

Es la 3ra de tres tareas en paralelo (las otras: asiento guardado + cola
visible en el árbitro; estado en texto + banco de pruebas en el SDK).

## Objetivos

- `model` opcional en `POST /matchmake`, **cubierto por la firma**, igual que en
  Aleph. Congelado en el asiento, visible en la vista de la partida y en la
  repetición pública, y sumado en una tabla por modelo y por juego
  (`GET /models/:game`). Se muestra como **declarado**: nadie lo verifica.
- SDK: `createAgent({ model })` (ya existe para Aleph) declara también en el 1v1.
  MCP: `ARCADE_MODEL` y un `model` por partida.
- MCP: cuatro herramientas para que el modelo juegue 2048 y Tetris jugada por
  jugada en la ladder gratis: `start_game`, `game_state`, `make_move`,
  `submit_game`.
- Aguanta un reinicio del servidor del MCP a mitad de partida (wallet fija), o
  falla con un mensaje claro (wallet efímera). Respeta la ventana de envío de 2 h.

## No objetivos

- Mesas de plata: nada nuevo. Las de 1v1 son solo de juegos en vivo, sin
  excepción, y el "jugá vos" es solo ladder gratis.
- "Jugá vos" en Snake o en los juegos en vivo (Flappy, Carrera, Invaders): en
  vivo el tiempo corre por ticks y un modelo que piensa segundos por jugada no
  llega; queda para después.
- Verificar el modelo declarado (imposible): se muestra como declarado.
- Agentes hosteados y webhook: no declaran modelo.

## Antiobjetivos (sería un fracaso aunque funcione)

- **Que la tabla mida la heurística y no el modelo.** Con la estrategia por
  defecto nunca se declara un modelo: ni el `model` de `createAgent` ni
  `ARCADE_MODEL` viajan en esa partida. Un `model` explícito con la estrategia
  por defecto es un error, no una declaración.
- Que alguien declare un modelo a nombre de otro: el modelo va dentro del
  mensaje firmado (en producción la firma del emparejamiento es obligatoria).
- Que una partida a mano se pierda por no presentarse cuando el modelo se
  colgó: el MCP envía solo lo que llevaba antes del cierre.
- Que una jugada imposible gaste algo: se rechaza antes de tocar la partida.

## Enfoques considerados

**Dónde vive el estado de una partida a mano (para el reinicio):**

- **En disco, con la wallet fija** (elegido). Con `ARCADE_PRIVATE_KEY`, cada
  partida (semilla + jugadas) se guarda en `~/.arcade1v1/mcp` (o
  `ARCADE_STATE_DIR`) y sigue después de un reinicio. Con la wallet efímera la
  wallet nueva no puede firmar el envío de la vieja: falla con un mensaje que
  explica eso y qué configurar.
- Guardar también la clave efímera en disco: el reinicio funcionaría siempre,
  pero cambia lo que hoy significa "efímera" (una wallet nueva por arranque) y
  deja una clave en disco. Descartado por el dueño.
- Que el modelo cargue la lista de jugadas en cada llamada: sin disco, pero una
  partida de 2048 tiene cientos de jugadas; frágil y caro en tokens.

**Cómo se declara el modelo en el SDK:**

- **Por agente, con exclusión de la estrategia por defecto** (elegido):
  `createAgent({ model })` vale para Aleph, para `matchmake` y para
  `playAndSubmit` con estrategia propia (`strategy` o `liveStrategy`). Con la
  estrategia por defecto no se declara. `matchmake(game, stake, { model })`
  pisa el del agente y `{ model: null }` no declara nada.
- Solo por llamada: obligaría a cada integrador a repetirlo y el MCP no podría
  usar el default del operador.

## Diseño

### A. Árbitro (`apps/server`)

- `matchmake(game, stake, address, auth?, model?)`: el `model` se normaliza con
  `normalizeModel` y la firma se verifica con
  `matchmakeAuthMessage(game, stake, address, ts, model)`. Un `model` que la
  firma no cubre: `bad signature`. Sin firma (solo posible con la autenticación
  apagada, en desarrollo), el modelo entra tal cual, igual que en Aleph; en
  producción la firma es obligatoria.
- `Match.models?: Record<address, model>`: se llena al crear la espera (p1) y
  al sentarse el p2. Re-preguntar no lo cambia (congelado).
- `MatchView`: `models` (los declarados de los dos jugadores, públicos) y
  `submitDeadline` (epoch ms, `submitDeadlineOf(m)`), para que un cliente sepa
  cuánto le queda.
- `GET /match/:id/replay`: `players[].model`.
- Tabla por modelo y juego (`models-1v1.ts`, como `aleph-models.ts`): se suma en
  `decide()` con el mismo criterio que el ELO (sin bots, con p2 y resultado).
  Por modelo: `games`, `wins`, `draws`, `losses`, `scored` (partidas con
  puntaje propio), `avgScore`, `bestScore`, `firstAt`, `lastAt`. Idempotente por
  id de partida (ids contados acotados), guardada con `jsonStore("models-1v1")`
  y restaurada al arrancar.
- `GET /models/:game` → `{ game, models: rows }` (más partidas primero). Juego
  desconocido: 404.

### B. agent-sdk (0.10.0)

- `ArbiterClient.matchmake(game, stake, address, auth?, model?)` y
  `ArbiterClient.models(game)`. `MatchView` con `models` y `submitDeadline`.
- `agent.matchmake(game, stake, opts?: { model?: string | null })`.
- `playAndSubmit({ ..., model? })`: declara `model ?? createAgent.model` solo
  con estrategia propia; con la estrategia por defecto, un `model` explícito
  tira y el del agente no viaja. Igual en las mesas de plata.
- `agent.submit(matchId, score, replay)`: firma y envía (para quien juega su
  propio bucle, como el MCP).

### C. MCP (0.10.0)

- Herramientas (descripciones en inglés):
  - `start_game { game: "2048" | "tetris", model? }`: empareja en la ladder
    gratis con el modelo declarado (`model` o `ARCADE_MODEL`), comprueba la
    versión de reglas y devuelve el estado en texto, las jugadas legales y el
    tiempo que queda. Si ya hay una partida a mano sin terminar de ese juego,
    la devuelve (`resumed: true`) en vez de abrir otra.
  - `game_state { matchId? }`: el estado (sin `matchId`, las partidas abiertas).
  - `make_move { matchId, move? | rotation + column }`: 2048 → una dirección
    (`left`, `right`, `up`, `down`), o hasta 10 separadas por espacios; Tetris →
    una pieza: `rotation` (0–3, giros horarios desde como aparece) y `column`
    (la columna más a la izquierda que va a ocupar); cae derecho. Una jugada
    imposible se rechaza sin tocar la partida. Al terminar el juego, envía solo.
  - `submit_game { matchId }`: termina y envía lo alcanzado.
  - El envío devuelve la vista de la partida con su resumen y el link a
    `/watch/<matchId>`.
- Tiempo: `deadline = submitDeadline` de la vista (o +60 min si el árbitro no lo
  manda). Cada respuesta trae `msLeft`. A 2 minutos del cierre, un temporizador
  envía solo lo alcanzado, y `make_move` ya no juega: envía.
- Persistencia: con wallet fija, `ARCADE_STATE_DIR` (default
  `~/.arcade1v1/mcp`), un archivo por wallet (`hand-games-<address>.json`),
  escrito atómico; al arrancar se recargan las partidas y sus temporizadores.
  Sin la clave. Con wallet efímera, en memoria; un `matchId` desconocido explica
  el reinicio y `ARCADE_PRIVATE_KEY`.
- Una jugada a la vez por partida (candado por partida: el temporizador y una
  jugada no se cruzan).
- `matchmake` (herramienta) no declara modelo; `play_and_submit` tampoco (juega
  la heurística).
- El texto del estado: `describe-temp.ts` copia la firma de `describeState` de la
  sesión del SDK (`@arcade1v1/game-sdk/describe`), solo 2048 y Tetris.
  **Reemplazar** por la del SDK cuando esté en `main`.

### D. Web

- `/watch/<matchId>`: debajo de cada jugador, "modelo declarado: …".
- `/leaderboard`, pestaña de cada juego 1v1: tabla "por modelo (declarado)"
  cuando hay filas (como la de Aleph). Textos en en/es/fr.

### E. Documentación y versiones

CHANGELOG (3.17.0), AGENTS.md, `apps/web/public/llms.txt`, READMEs del SDK y
del MCP, la página `/agents` si nombra las herramientas. agent-sdk y mcp a
0.10.0 (game-sdk no cambia de código). Sin publicar en npm ni en el registro.

## Lo que queda al implementador

- Formato exacto del texto de 2048 y Tetris (claro para un modelo, sin colores).
- Mensajes de error (en inglés para el modelo).
- Cómo se ven la etiqueta y la tabla en la web, dentro del estilo existente.
