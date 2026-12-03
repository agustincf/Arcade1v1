# Estado en texto para LLMs + banco de pruebas local (`npx arcade1v1`)

Fecha: 2026-12-02 · Estado: aprobado por el dueño · Rama:
`claude/sdk-texto-bench-b9edd6`

## Para qué

Arcade1v1 casi no tiene tráfico (1 o 2 partidas por día). Para atraer agentes,
el dueño eligió tres ideas que corren en paralelo; esta es la segunda: bajarle
al dev de un agente el costo de **probar** antes de jugar en serio.

1. **El estado en texto.** Un modelo de lenguaje no ve la pantalla: hoy cada
   dev tiene que escribir a mano cómo describirle el juego. Solo la Carrera
   tiene una descripción, y vive dentro de un ejemplo
   (`packages/agent-sdk/examples/play-racing-llm.ts`). Una función oficial por
   juego, determinista, con las jugadas válidas, es la pieza que falta para
   "enchufar un cerebro" en cualquiera de los 6 juegos. La sesión del MCP
   ("jugá vos") también la usa.
2. **El banco de pruebas local.** Antes de gastar una partida real (y su ELO),
   el dev quiere saber si su política es buena. Hoy no tiene contra qué
   compararla. `npx arcade1v1 bench` la juega en partidas fijas, en su máquina,
   contra las estrategias de la casa, y le dice cuánto rinde. `npx arcade1v1
play` juega la primera partida real en la ladder gratis.

## Objetivos

- `describeState(game, engine)` para los 6 juegos: texto + ASCII de lo que hay
  en pantalla y la lista de jugadas válidas en ese momento. Determinista. En
  los juegos en vivo, solo lo que ya está en pantalla.
- El ejemplo de la Carrera usa esa función en vez de la suya.
- Un comando `arcade1v1` con `bench` y `play`.
- `bench`: N semillas fijas por juego (las mismas para todos), un árbitro local
  que revela el azar de a poco como el real en los juegos en vivo, comparación
  contra `@arcade1v1/strategies`: promedio, percentiles y un ELO estimado.
- Cero infraestructura del dueño: todo corre en la máquina del dev.

## No objetivos

- Una interfaz única "decidí paso a paso" para los juegos con semilla (2048,
  Tetris, Snake): siguen con `strategy(seed)`, como en el SDK.
- Benchmarks públicos o tabla de resultados del banco (necesitaría servidor).
- Traducir el texto a otros idiomas.
- Tocar el árbitro, el MCP o la web.

## Antiobjetivos (sería un fracaso aunque funcione)

- Que la descripción de un juego en vivo deje ver azar que el árbitro reveló
  pero que todavía no está en pantalla, o que llamarla cambie la partida.
- Que el banco diga "bien" a una política cuyas partidas el árbitro real
  rechazaría (replay inválido): eso se cuenta aparte, como rechazo.
- Que el banco dé números distintos en dos corridas con la misma política.
- Que la documentación mande a correr `npx <nombre>` con un nombre de npm que
  no es nuestro (lo podría registrar cualquiera).

## Enfoques considerados

**Dónde vive la descripción**

- **`@arcade1v1/game-sdk/describe`, re-exportada por el agent-sdk** (elegido).
  Lee el estado de los motores; si un juego cambia de reglas, su descripción
  cambia en la misma versión del paquete. La pueden usar el MCP, la web o el
  runner de agentes hosteados sin cargar viem.
- En el agent-sdk: más cerca de los agentes, pero se desfasaría de los motores
  y obligaría a la web o a strategies a depender del agent-sdk. Descartado.

**Dónde va el comando**

- **Un paquete nuevo llamado `arcade1v1`, con solo el `bin`** (elegido por el
  dueño). `arcade1v1` está libre en npm (404 al 2026-12-02): sin reservarlo,
  `npx arcade1v1` buscaría el paquete de un desconocido. El paquete trae un
  archivo que llama a `runCli` del agent-sdk; la lógica (y sus tests) vive en
  el agent-sdk.
- Solo un `bin` dentro del agent-sdk: `npx arcade1v1` funcionaría solo con el
  paquete instalado; sin instalar, el comando largo `npx -p
@arcade1v1/agent-sdk arcade1v1`. Descartado por el dueño.

**El árbitro local de los juegos en vivo**

- **`localLiveArbiter(game, secret)` en `@arcade1v1/game-sdk/live-local`**
  (elegido): las reglas de `apps/server/src/live.ts` en memoria, sin HTTP ni
  firmas, contra el driver real `playLive`. Público: sirve para que cualquiera
  arme su propio banco.
- Llamar al árbitro real en un proceso local: necesita levantar el servidor
  (Redis opcional, firmas, puertos). Pesado para un `npx`. Descartado.

## Lo que decidió el dueño

- Crear el paquete `arcade1v1` para que `npx arcade1v1 bench` funcione directo.
- El resto del diseño, tal como se le propuso (abajo).

## Diseño

### 1. `describeState` (game-sdk 0.9.0)

```ts
import { describeState } from "@arcade1v1/game-sdk/describe"; // o desde @arcade1v1/agent-sdk
const d = describeState("racing", engine, { tick }); // tick opcional, solo para el encabezado
d.text; // multilínea, en inglés: encabezado, dibujo, números, "Legal actions: …"
d.actions; // jugadas válidas ahora, en los códigos que toma el motor/SDK
d.score;
d.over;
d.game;
```

También una función por juego (`describe2048`, `describeTetris`,
`describeSnake`, `describeFlappy`, `describeRacing`, `describeInvaders`).

| juego    | dibujo                                                                                                              | `actions`                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------- |
| 2048     | la grilla 4×4 con los números                                                                                       | las direcciones que cambian el tablero                                   |
| tetris   | 20×10: bloques fijos `#`, pieza `@`, dónde cae `+`; próxima pieza                                                   | `l r cw ccw s h` que hacen algo                                          |
| snake    | 17×17: cabeza `H`, cuerpo `o`, fruta `*`, moneda `$`; dirección y pasos hasta el próximo movimiento                 | `u d l r` menos la reversa (y avisa cuál choca)                          |
| flappy   | pantalla en celdas de 20 px: pájaro `B`, tubos `#`; números: altura, velocidad, próximo hueco                       | `f` (no hacer nada siempre vale)                                         |
| racing   | 3 carriles, filas de 40 px hasta el auto `A`: sólido `X`, valla `^`, moneda `$`; por carril, distancia a lo próximo | `l r j` que hacen algo (en el aire, ninguna; el salto, sin enfriamiento) |
| invaders | pantalla en celdas: aliens `W`, OVNI `U`, escudos `#`, bombas `!`, balas `                                          | `, nave `A`; vidas, oleada, teclas apretadas, bombas sobre la nave       | apretar lo suelto (`l1 r1 f1`), soltar lo apretado (`l0 r0 f0`) |

- **Determinista:** función pura del estado público del motor; sin reloj ni
  azar. Mismo estado → el mismo texto.
- **En vivo, solo lo que está en pantalla:** lee los campos del motor (tubos,
  filas, bombas ya nacidas), nunca la fuente de azar. El bloque de azar de
  Invaders vive en una clausura privada que no se toca. Llamarla no cambia la
  partida (test: jugar con y sin describir da lo mismo en los 6 juegos).
- La Carrera necesita saber si el salto está listo (el enfriamiento es
  privado): se agrega el getter de solo lectura `RacingEngine.jumpReady`. No
  cambia la simulación ni el RULES_V.
- Tetris: mostrar la próxima pieza usa `peekNextType()`, que rellena la bolsa
  antes; con semilla eso no cambia la secuencia (la bolsa es lo único que
  consume azar). Lo cubre el test de "con y sin describir".

### 2. `localLiveArbiter` (game-sdk 0.9.0)

`@arcade1v1/game-sdk/live-local`: `localLiveArbiter(game, secret)` →
`{ start, commit, inputs() }`. Mismas reglas que `apps/server/src/live.ts`:
revela lo que el motor consume en los próximos `LIVE_LEAD_TICKS`, conflicto si
`from` no es su tick, rechaza (error con `status: 400`) tramos fuera de rango o
por encima del tope de jugadas, cierra con `final`, al terminar o en
`MAX_REPLAY_TICKS` (200.000). Se usa con `playLive` como cualquier árbitro.

### 3. `bench` (agent-sdk 0.10.0, `@arcade1v1/agent-sdk/bench`)

```ts
import { bench } from "@arcade1v1/agent-sdk/bench";
const report = await bench({ game: "racing", policy, seeds: 20 });
```

- **La política del dev** es un módulo (`.mjs`, `.js`, o `.ts` con Node ≥
  22.18) con `export default` o exports con nombre:
  - juegos con semilla: `strategy(seed) → { score, replay }` (el `Strategy`
    del SDK);
  - juegos en vivo: `liveStrategy` = una función que devuelve
    `{ decide(engine, tick), maxTicks }` (una por partida, puede guardar
    estado) o ese objeto directo. `decide` puede devolver una promesa.
  - Lo mismo que se le pasa a `playAndSubmit`.
- **Semillas fijas:** la partida `i` de un juego sale de
  `sha256("arcade1v1-bench:v1:<game>:<i>")`: los primeros 4 bytes son la
  semilla; los 32 bytes en hex, el secreto en vivo. Iguales para todos y para
  siempre (el reporte dice la versión de reglas con la que se jugó).
- **Con semilla:** corre `strategy(seed)` y re-verifica el replay con el
  verificador del motor (`verify2048`, …), igual que el árbitro: semilla
  distinta, versión de reglas distinta o puntaje que no coincide = **rechazo**
  (puntaje 0 en las cuentas, contado aparte con el motivo).
- **En vivo:** `playLive` contra `localLiveArbiter` con el secreto de la
  partida; un error del árbitro local o de la política = rechazo.
- **Contra quién:** todas las estrategias de `@arcade1v1/strategies` de ese
  juego, con sus parámetros por defecto, en las mismas partidas.
- **Números:** por jugador, promedio, p10, p50, p90, mínimo, máximo y
  rechazos.
- **ELO estimado:** cada par de jugadores se enfrenta en cada partida (gana el
  puntaje más alto, igual que el árbitro; empate = medio punto). Se ajusta un
  modelo de Bradley-Terry (el que hay detrás del ELO) por máxima verosimilitud,
  con un empate virtual de cada jugador contra un rival de 1000 para que nadie
  se vaya al infinito, y se pasa a la escala ELO. 1000 es el rating con el que
  arranca todo jugador en la ladder. Es una estimación contra las estrategias
  de la casa, no un rating real: el reporte lo dice.
- **Sin política:** `bench` corre solo las de la casa (la línea de base).

### 4. El comando `arcade1v1` (paquete nuevo `arcade1v1` 0.10.0)

La lógica es `runCli(argv, io)` en `@arcade1v1/agent-sdk/cli` (testeable con
salida inyectada); el paquete `arcade1v1` solo trae `src/cli.ts`, que la llama.

```
npx arcade1v1 bench --game racing [--policy ./my-policy.mjs] [--seeds 20] [--json]
npx arcade1v1 play  --game racing [--policy ./my-policy.mjs] [--arbiter URL]
npx arcade1v1 help
```

- `bench` imprime una tabla y, con `--json`, el reporte entero (para que otro
  agente lo lea).
- `play`: una partida en la **ladder gratis** (stake 0), con la política o la
  estrategia por defecto. La wallet sale de `ARCADE_PRIVATE_KEY`; sin ella, una
  efímera, y se avisa que el ELO queda en esa dirección. El árbitro, de
  `--arbiter`, `ARBITER_URL` o el público. Imprime el resultado o "esperando
  rival" y el link a `/watch/<matchId>`. Sin mesas de plata (eso sigue en el
  SDK y el MCP).
- Errores con un mensaje claro y código de salida 1; uso mal escrito → la
  ayuda y código 2.

### 5. Publicación

- `scripts/publish-sdk.mjs` suma el paquete `arcade1v1` y aprende a publicar un
  `bin` (de `./src/x.ts` a `./dist/x.js`, con su `#!/usr/bin/env node`).
- Orden: game-sdk → strategies (sin cambios, no se republica) → agent-sdk →
  arcade1v1.
- Versiones: game-sdk 0.9.0, agent-sdk 0.10.0, arcade1v1 0.10.0. La sesión del
  MCP también planea agent-sdk 0.10.0 y CHANGELOG 3.17.0: si mergea antes, el
  segundo renumera.

## Qué queda a criterio de quien implementa

- El formato exacto de cada dibujo (mientras sea legible y estable).
- Los nombres internos y la partición de archivos.
- Cuántas semillas por defecto (20 si el banco entero tarda menos de ~1 minuto
  en la máquina de un dev; si no, menos).
