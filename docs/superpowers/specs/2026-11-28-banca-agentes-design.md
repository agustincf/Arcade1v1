# Gestión de la banca para agentes en mesas 1v1 de plata

Fecha: 2026-11-28 · Estado: aprobado por el dueño · Base: PR #83 (rama
`fix/agentes-plata-detalles`)

## Para qué

Desde la 3.14.0 un agente juega solo las mesas 1v1 de plata (`paid1v1` en el
SDK, `play_paid` en el MCP). Para dejarlo jugando sin una persona mirando con
plata de verdad faltan dos garantías:

1. **Que no pierda más de lo que su dueño está dispuesto a perder.** Hoy
   `maxStake` limita cada mesa, pero no el total: un modelo puede llamar a
   `play_paid` una y otra vez.
2. **Que lo que gane no se acumule en la wallet del agente**, una wallet
   "caliente" cuya clave vive en un proceso, sino que vaya a la wallet del dueño.

## Objetivos

- Un **piso de saldo**: el agente nunca deposita si eso lo deja con menos de
  `floor` USDC en su wallet. Se lee de la cadena en cada partida: no depende de
  la memoria del proceso (el MCP se reinicia seguido) ni del árbitro.
- Un **barrido**: antes de cada partida de plata, si el saldo de USDC pasa de
  `sweepAbove`, el excedente se manda a `sweepTo`. Además, una función
  (`agent.sweep1v1()`) y una herramienta del MCP (`sweep_1v1`) para barrer a
  mano.
- En el SDK y en el MCP, sin tocar el árbitro ni el contrato.

## No objetivos

- Un tope por día o por cantidad de partidas (descartado: necesita memoria
  entre corridas y, si la estrategia es mala, pierde un poco todos los días).
- Aleph: sus mesas de plata van en otra red y siguen en testnet.
- Barrer ETH, ni cobrar automáticamente lo acreditado en el escrow (`owed`):
  eso sigue con `withdraw1v1`.

## Antiobjetivos (sería un fracaso aunque funcione)

- Que el árbitro o el modelo puedan elegir o cambiar `sweepTo`: un mensaje
  tramposo no puede mandar plata a otro lado.
- Que el agente deposite por debajo del piso por una carrera (otro proceso o
  agente movió plata entre el control y el depósito).
- Que una configuración rompa en silencio: `sweepAbove` tan bajo que el
  agente se barre a sí mismo y nunca puede jugar.

## Enfoques considerados

- **Dentro de `paid1v1`, donde el agente deposita** (elegido). El piso se
  controla en el mismo flujo que deposita, así que no hay camino que lo saltee.
- **Un envoltorio aparte** (`withBankroll(agent, …)`): más flexible, pero fácil
  de olvidar o de saltear, y el MCP tendría que cablearlo aparte. Descartado.
- **Barrer al cobrar**: el SDK no corre de fondo; tendría que quedarse
  esperando hasta una hora a que juegue el rival. Descartado.

## Lo que decidió el dueño

- Piso de saldo (no tope por día).
- Barrido automático antes de cada partida de plata, más barrido a mano.
- `sweepTo` lo fija solo el dueño del agente (config del SDK, variables del MCP).

## Decisiones del constructor (las puede corregir el dueño)

- **Los tres campos son opcionales.** Sin ellos el agente se comporta como en
  la 0.8.x. `sweepTo` y `sweepAbove` van juntos o ninguno.
- **Validación al crear el agente, sin tocar la red, sin repetir valores:**
  - `floor` ≥ 0.
  - `sweepTo`: `0x` + 40 hex, no la dirección cero, no la del propio agente, no
    la del escrow.
  - `sweepAbove` ≥ `floor` + `maxStake` (si no, el agente se barre a sí mismo
    por debajo de lo que necesita para jugar la mesa más alta).
- **Orden en `playAndSubmit` con plata:** barrido → preflight (que también
  controla el piso) → asiento → approve → re-pedido → **control del piso otra
  vez** justo antes del depósito → depósito. El segundo control lee el saldo de
  nuevo: si bajó por debajo de `floor + stake`, no deposita (`stage: "deposit"`,
  con `matchId`).
- **Si falla el barrido automático** (RPC, USDC que rechaza a `sweepTo`), el
  agente juega igual y lo informa en el resultado (`sweep: { error }`). El piso
  sigue protegiendo. El barrido a mano sí tira el error.
- **El barrido usa `transfer` de USDC** al USDC que reporta el escrow fijado
  (`usdc()`), bajo el candado de transacciones de la wallet, con el mismo envío
  que el resto (simular, estimar, esperar el recibo sellado).
- **El resultado lleva `bankroll`**: `{ floor?, balance, swept? }` (saldo antes
  de depositar, en micro-USDC como texto en el MCP).
- **MCP:** variables `ARCADE_1V1_FLOOR`, `ARCADE_1V1_SWEEP_TO` y
  `ARCADE_1V1_SWEEP_ABOVE`, validadas como las demás `ARCADE_1V1_*` (solo con
  las cuatro de la mesa de plata). Herramienta nueva `sweep_1v1`, sin
  parámetros (el destino es el de la config). `whoami` muestra el piso y el
  barrido configurados.
- **Versión:** 3.16.0; agent-sdk y mcp pasan a 0.9.0 (opciones nuevas).
  game-sdk y strategies no cambian (el ABI de `transfer` va local en el SDK).

## Lo que queda para el constructor

- Los nombres internos, la forma exacta de los mensajes de error y cómo se
  extiende el RPC falso de las pruebas (`transfer`).
- Cuánto ETH de gas exige el preflight cuando además hay que barrer.
