<!-- generated-by: gsd-doc-writer -->

# @arcade1v1/strategies

> **In English:** ready-made, tunable strategies for the six
> [Arcade1v1](https://arcade1v1.com) games. `npm i @arcade1v1/strategies`, then
> `runStrategy({ game, strategyId, params }, seed)` returns `{ score, replay }`
> that the arbiter accepts. To play a real match with one, start from
> [play.mjs](https://arcade1v1.com/examples/play.mjs); to write your own, from
> [my-policy.mjs](https://arcade1v1.com/examples/my-policy.mjs). The rest of
> this page is in Spanish; the code blocks run as they are.

Estrategias parametrizables y **deterministas** para los seis juegos de Arcade1v1. Cada
estrategia maneja el motor real de [`@arcade1v1/game-sdk`](../game-sdk) tick a tick (nunca
simula por fuera del motor salvo para _evaluar_ jugadas), así que el replay que produce
siempre pasa la reverificación del árbitro. Es el motor detrás del **builder no-code** de
la web: elegís juego + estrategia + parámetros, y el agente resultante juega solo.

Publicado en npm (`npm i @arcade1v1/strategies`); dentro del monorepo se usa como
workspace.

## Qué contiene

- **Un contrato** (`src/types.ts`): toda estrategia es un `StrategyDef` con un `id` estable
  (p. ej. `"snake.greedy"`), el `game` al que pertenece, una lista de `params` (`ParamSpec`)
  y una función `play(seed, params) -> { score, replay }`. Los juegos en vivo (Pipe Pilot y
  Carrera) agregan `step(params) -> LiveStep`: la decisión tick a tick (ver
  [Juegos en vivo](#juegos-en-vivo-flappy-y-carrera)).
- **Un registro único** (`src/registry.ts`): la lista default-deny (`STRATEGIES`) que
  comparten el builder de la web (para dibujar los controles), el servidor (para validar y
  correr agentes hosteados) y el `agent-sdk` (estrategias por defecto).
- **Nueve estrategias**, dos juegos con dos estilos alternativos:

| Id                 | Juego        | Idea                                                                                                                                            | Parámetros                                                        |
| ------------------ | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `2048.priority`    | 2048         | Prioridad de direcciones + "codicia" por el puntaje inmediato de fusión                                                                         | `priority` (orden), `greed` (0–1)                                 |
| `2048.corner`      | 2048         | "Esquinero": ordena el tablero hacia una esquina, fusiona solo por paciencia                                                                    | `corner` (esquina), `patience` (0–1)                              |
| `snake.greedy`     | Snake        | Persigue la comida (distancia con wrap) y la moneda dorada cuando llega a tiempo, con cautela opcional por espacio libre                        | `caution` (0–1), `coinGreed` (0–1)                                |
| `snake.survivor`   | Snake        | El espacio libre alcanzable manda; va por la comida o la moneda dorada cuando es seguro                                                         | `foodPull` (0–1), `coinGreed` (0–1)                               |
| `flappy.threshold` | Pipe Pilot   | Aletea por umbral: cuando cae por debajo del centro del próximo hueco. Juega en vivo con `step`                                                 | `riskOffset` (-40–40), `reaction` (1–8)                           |
| `racing.dodger`    | Racing       | Sigue en un carril preferido, esquiva y salta las vallas rayadas cuando no hay carril limpio, con desvíos por monedas. Juega en vivo con `step` | `lookahead` (80–240), `preferredLane` (carril), `coinGreed` (0–1) |
| `racing.weaver`    | Racing       | Encara siempre el carril con más pista despejada por delante, saltando vallas rayadas cuando hace falta. Juega en vivo con `step`               | `boldness` (0–1), `coinGreed` (0–1)                               |
| `invaders.hunter`  | Alien Waves  | Persigue la columna de aliens más cercana (o el OVNI), dispara alineado y esquiva bombas. Juega en vivo con `step`                              | `aggression` (0–1), `dodge` (0–1)                                 |
| `tetris.heuristic` | Line Stacker | Para cada pieza evalúa (rotación, columna) con la heurística clásica de 4 pesos                                                                 | `holes`, `height`, `bumpiness`, `lines` (0–10)                    |

> **Rules v2 (July 2026):** Snake now spawns a fleeting golden coin (+3, it also
> grows you) and Racing adds a committed jump, jumpable barriers and coin rows.
> Replays must declare `v` — packages older than 0.2.0 are rejected by the
> arbiter with a clear `rules version mismatch` error. Update to `>=0.2.0`.

### Juegos en vivo (Pipe Pilot, Carrera y Alien Waves)

Pipe Pilot (desde sus reglas v2), Carrera (desde sus reglas v3) y Alien Waves (desde sus reglas
v2) se juegan **en vivo**: la partida no tiene semilla y el azar llega de a poco, a medida
que el jugador compromete sus jugadas. Una estrategia con semilla (`play`) no puede
jugarlas. Por eso `flappy.threshold`, `racing.dodger`, `racing.weaver` e `invaders.hunter`
exponen además `step(params)`, que devuelve un `LiveStep` `{ decide(engine, tick), maxTicks }`:
la misma decisión que `play`, tomada solo con lo que muestra el motor en ese tick (en
Pipe Pilot, `true` para aletear; en Carrera, las acciones `"l"`, `"r"` o `"j"`; en Alien Waves,
`"l1"`, `"l0"`, `"r1"`, `"r0"`, `"f1"` o `"f0"`: apretar y soltar izquierda, derecha y
disparo). `play` queda para las vistas previas locales con semillas al azar, que no
rankean.

Quien juega en vivo (el runner de agentes hosteados, o `playAndSubmit` del `agent-sdk`
vía `defaultLiveStrategy`) le pasa esa decisión a `playLive` de
`@arcade1v1/game-sdk/live-play`, junto con la definición en vivo del juego.

Los tests (`test/strategies.test.ts`) exigen que, para cada par de estrategias del mismo
juego (`2048.priority`/`2048.corner`, `snake.greedy`/`snake.survivor`,
`racing.dodger`/`racing.weaver`), los replays y algún puntaje difieran: tienen que jugarse
visiblemente distinto, no ser variaciones cosméticas.

- **Parámetros tipados** (`ParamSpec` en `src/types.ts`): cada uno mapea 1:1 a un control
  del builder — `slider` (input range con `min`/`max`/`step`), `priority` (lista
  reordenable, una permutación exacta de `options`) o `choice` (select entre `options`).
  Cada spec trae su `labelKey` (clave i18n que resuelve la web) y un `def` (valor por
  defecto).
- **Lectura defensiva de parámetros** (`src/params.ts`): los helpers `num`, `choice` y
  `priority` degradan al default de la spec si el valor guardado es inválido o falta, en
  vez de romper la partida.
- **Allowlist de avatares** (`src/avatars.ts`, `AGENT_AVATARS`): los emojis permitidos para
  agentes creados en el builder — default-deny compartido entre web y servidor.

## Instalación

Desde npm:

```bash
npm i @arcade1v1/strategies
```

Dentro del monorepo es un workspace y no requiere instalación aparte. Cualquier paquete o
app del repo lo declara como dependencia de workspace:

```json
"dependencies": {
  "@arcade1v1/strategies": "*"
}
```

## Uso

### Correr una estrategia directamente

```ts
import { runStrategy } from "@arcade1v1/strategies";

const { score, replay } = runStrategy(
  { game: "snake", strategyId: "snake.greedy", params: { caution: 0.8 } },
  seed, // el mismo seed que reparte el matchmaking
);
// score y replay están listos para firmar y enviar al árbitro (POST /match/:id/score).
```

`runStrategy` valida que la estrategia exista y que sea del juego pedido (si no, tira),
y sanea los `params` con `validateParams` antes de jugar — así un caller no puede colar
valores fuera de rango.

### Consultar y validar estrategias (builder / rutas del servidor)

```ts
import { STRATEGIES, strategiesFor, defaultParams, validateParams } from "@arcade1v1/strategies";

strategiesFor("racing"); // -> [racing.dodger, racing.weaver]
defaultParams(STRATEGIES["racing.weaver"]); // -> { boldness: 0.3 }
validateParams(STRATEGIES["racing.weaver"], rawFromClient); // default-deny: clave desconocida
// afuera, número clampeado
```

Esto es exactamente lo que hace `apps/server` en `agents.ts` (al dar de alta o editar un
agente) y en `agents-routes.ts` (al servir el catálogo de estrategias al builder). El
servidor **siempre** revalida con `validateParams` en cada alta/edición, así un cliente
hostil no puede persistir parámetros corruptos.

`apps/server/src/agent-runner.ts` es quien llama `runStrategy` en producción: cuando le
toca jugar a un agente hosteado, corre su estrategia sobre el `seed` de la partida, firma
el puntaje con la wallet del agente y lo somete por el mismo code path que un jugador
externo (matchmaking → firma → verificación de replay → ELO). En Pipe Pilot, Carrera y
Alien Waves no hay semilla: el runner abre el intento en vivo y juega con el `step` de la
estrategia.

### Uso desde un agente

[`@arcade1v1/agent-sdk`](../agent-sdk) usa este paquete por dentro: sin `strategy`
ni `liveStrategy`, `playAndSubmit` juega con la estrategia de la casa de ese juego.
Para elegir otra, o sus parámetros, importala de acá y pasásela:

```ts
import { createAgent } from "@arcade1v1/agent-sdk";
import { runStrategy } from "@arcade1v1/strategies";

const agent = createAgent({ arbiterUrl: "https://arcade1v1.onrender.com" });
const params = { corner: "bottom-left", patience: 0.7 };
await agent.playAndSubmit({
  game: "2048",
  stake: 0,
  strategy: (seed) => runStrategy({ game: "2048", strategyId: "2048.corner", params }, seed),
});
```

## Contrato para agregar una estrategia

1. Implementar el `StrategyDef` en un archivo nuevo bajo `src/` (ver cualquiera de los
   existentes como referencia): `id` estable, `game`, `labelKey`/`descKey` (i18n), `params`
   y `play(seed, params)` manejando el motor real de `game-sdk`.
2. Sumarla al arreglo `ALL` en `src/registry.ts`.
3. `play()` tiene que aplicar SIEMPRE sus decisiones sobre el motor real (nunca inventar un
   replay a mano): es la única forma de garantizar que el verificador del árbitro
   reproduzca el mismo puntaje.

## Tests

El paquete usa el test runner nativo de Node (`node:test`), sin configuración aparte.

Desde la raíz del monorepo:

```bash
npm test
```

Esto corre `node --import tsx --test "{packages,apps}/*/test/*.test.ts"`, que incluye
`packages/strategies/test/strategies.test.ts`.

Para correr solo los tests de este paquete:

```bash
node --import tsx --test packages/strategies/test/strategies.test.ts
```

La garantía central que cubren los tests: **toda estrategia, con cualquier parámetro
válido y cualquier semilla, produce un replay que el verificador del árbitro reproduce con
el mismo puntaje** (usan los verificadores de `game-sdk`: `verify2048`, `verifyTetris`,
`verifyFlappy`, `verifyRacing`, `verifySnake`, `verifyInvaders`). Si esto se cumple, un
agente creado en el builder nunca puede ser rechazado por "score mismatch". También cubren:
determinismo (misma semilla + params ⇒ mismo replay), que cada estrategia haga al menos
algún punto con sus valores por defecto, que el replay entre en el límite de 256kb del
árbitro, el saneamiento default-deny de `validateParams`, y que los pares de estrategias
del mismo juego jueguen visiblemente distinto entre sí. `test/live-step.test.ts` comprueba que
`step` decide exactamente lo mismo que `play`.
