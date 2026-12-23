# contracts — Contrato de escrow (Solidity, para Base)

Dos contratos: `Escrow1v1` (el pozo de una partida 1v1) y `EscrowAleph` (las
mesas de plata de Aleph, 4 a 8 asientos). Custodian el pozo y pagan solo segun
las reglas. Hechos con **Foundry** (CI lo fija en **v1.8.3**) y piezas de
seguridad de **OpenZeppelin**. Los dos estan desplegados en **Base Sepolia**
(testnet, con `TestUSDC`).

## Que hace

- `open` — el primer jugador abre la partida y deposita su apuesta en USDC.
  Presenta su **asiento** (EIP-712
  `Seat(matchId, player, stake, fundDeadline, playDeadline)`, firmado por el
  arbitro): la mesa y los plazos los fija el arbitro, no quien abre. Nadie mas
  paga gas por el: cada jugador deposita lo suyo.
- `join` — el segundo jugador se une y deposita la misma apuesta, con su
  asiento, que se verifica contra las condiciones guardadas al abrir -> la
  partida queda `Funded`.
- `settle(id, winner, deadline, signature)` — con la **firma del arbitro**
  sobre `Result(matchId, winner, deadline)` (EIP-712, verificada on-chain),
  paga premio al ganador + comision a la wallet de la plataforma. La firma
  vence, y el contrato le pone tope: a lo sumo `playDeadline + REFUND_GRACE`,
  justo cuando se abre el reembolso (`deadline too late` si no). La presenta
  el propio arbitro; cualquiera puede.
- `refundUnfunded` — si no se lleno a tiempo (paso el `fundDeadline`), cada uno
  recupera su deposito.
- `refundExpired` — si se lleno pero paso el plazo de juego sin resultado
  (`playDeadline` mas 30 min de gracia), se devuelve todo a ambos.
- `cancelMatch` — el arbitro o el dueño cancela (empate o disputa) y reembolsa
  a quien haya depositado.
- **Pagos con credito de respaldo** (v2). El premio, la comision y cada
  reembolso se empujan por separado. Si el USDC rechaza uno (la direccion en la
  blacklist de Circle, o el token en pausa), ese monto queda en
  `owed[address]` (evento `Credited`) y lo demas se paga igual. Se cobra con
  `withdraw` / `withdrawFor(account)`. Cada pago le da al USDC un
  **presupuesto fijo de gas** (`PAY_GAS`, 300k; un `transfer` real cuesta
  ~30-41k): quien llama no puede decidir con su gas si un pago se paga o se
  acredita, y un pago que no entra en el presupuesto se acredita siempre
  (revision pre-auditoria; `EscrowAleph` hace lo mismo).
- `resultDigest` / `seatDigest` — vistas auxiliares (para el backend/tests) que
  devuelven los hashes EIP-712 que firma el arbitro.

No hay una funcion para sacar el dinero de los jugadores a mano: solo se mueve
por estas reglas, que confian en el arbitro (decide quien gano y a quien
sienta) y en el dueño (rota al arbitro, la wallet y la comision de las
partidas que se abran desde ahi). El detalle de esa confianza, y lo que puede
hacer una llave comprometida, esta en [`AUDIT.md`](AUDIT.md). La comision
(`feeBps`) tiene un tope duro de 20% (`MAX_FEE_BPS`) y **queda congelada al
abrir cada partida**. Una partida dura como mucho `MAX_MATCH_DURATION` (2
dias) desde que se abre.

Las mesas (montos de apuesta permitidos) se habilitan una por una con
`setAllowedStake` — los scripts de despliegue habilitan 1, 2, 5 y 10 USDC. Una
mesa deshabilitada no acepta `open` ni `join` (v2): es el freno de las
entradas, y las salidas no la miran. El dueño se transfiere en dos pasos
(`Ownable2Step`: `transferOwnership` + `acceptOwnership`) y
`renounceOwnership` esta deshabilitada.

Dominio EIP-712: `Arcade1v1Escrow` **version 2**. La v1 firmaba
`Result(matchId, winner)` sin vencimiento y `Seat(matchId, player)` sin
condiciones, y empujaba el premio y los reembolsos juntos: un jugador en la
blacklist de USDC trababa la plata del otro para siempre. La v2 se desplegó en
Base Sepolia el 2026-09-24
([`docs/REDEPLOY-contratos-v2.md`](../../docs/REDEPLOY-contratos-v2.md)); la
versión revisada en la pre-auditoría está pendiente de redesplegar
([`docs/REDEPLOY-escrow1v1-preauditoria.md`](../../docs/REDEPLOY-escrow1v1-preauditoria.md)).

Pruebas:

- `forge test --match-contract Escrow1v1Test -vv` (50: el ciclo completo, los
  tres reembolsos, la gracia, el secuestro del slot, las condiciones del
  asiento, el freno de mesa, el vencimiento del resultado justo cuando abre el
  reembolso, la rotacion de la llave del arbitro, la blacklist en la
  liquidacion y en los reembolsos, USDC en pausa, retiro y `withdrawFor`, fuzz
  de conservacion por todos los caminos de salida, gas justo, reentrada y
  dueño en dos pasos).
- `test/Escrow1v1.preauditoria.t.sol` (29): cada cambio de la pre-auditoria,
  cada hallazgo que cierra y cada riesgo aceptado que se puede ejercitar, con
  su test.
- `test/Escrow1v1.presupuesto.t.sol` (5): el token recibe SIEMPRE exactamente
  su presupuesto de gas, mande quien llama el gas que mande (medido en frio,
  de a 1 unidad de gas).
- `test/invariant/` — invariantes con fuzzer: un handler juega secuencias al
  azar (jugadores, arbitro, dueño, un USDC con blacklist, pausa y cobros
  caros, y un atacante) y despues de cada paso se chequea la solvencia, que
  cada pago sea exacto y que nada no autorizado ande; al final de cada
  secuencia, que nada quede trabado.
  En CI 256 × 100; mas profundo: `FOUNDRY_PROFILE=deep forge test --match-path 'test/invariant/*'`.
- `test/fork/` — contra el USDC REAL de Circle en una copia de Base mainnet:
  `BASE_RPC_URL=https://mainnet.base.org forge test --match-path 'test/fork/*'`
  (sin la variable se saltean). Correrlo de nuevo cuando el proxy del USDC se
  actualice.
- Mutacion: `node mutantes.mjs` planta 30 bugs realistas de a uno y exige que
  la suite los detecte todos (~10 min). `node mutantes-aleph.mjs` hace lo mismo
  con 48 bugs de `EscrowAleph`, que tiene su propia revisión interna
  ([informe](../../docs/auditorias/2026-12-21-revision-escrow-aleph.md)), sus
  invariantes y sus pruebas contra el USDC real.

**Auditoria:** el paquete para el auditor externo es [`AUDIT.md`](AUDIT.md).

## EscrowAleph — las mesas de plata de Aleph (N asientos)

Contrato aparte para el formato multi-agente: entre 4 y 8 asientos depositan el
mismo stake, el árbitro firma UNA tabla de pagos y el contrato paga a todos en
una sola transacción. No toca `Escrow1v1`.

- `open` — el PRIMER asiento en depositar abre la sala con la lista completa de
  asientos (congelada por el árbitro), el stake y los plazos. Presenta su
  **pase** (EIP-712 `Seat(roomId, seatsHash, stake, fundDeadline,
playDeadline, player)`, firmado por el árbitro): sin pase no hay asiento, y el
  pase ata la lista, el stake y los plazos, así que el que abre no puede
  inventar la mesa.
- `deposit` — cada uno de los demás asientos deposita con su pase. Con el
  último, la sala queda `Funded` y el juego corre fuera de la cadena.
- `settle` — con la firma del árbitro sobre
  `Payout(roomId, tableHash, deadline)`,
  `tableHash = keccak256(abi.encode(seats, amounts))`, paga `amounts[i]` a cada
  asiento (en el MISMO orden que la sala) y la comisión más el polvo del
  redondeo a la plataforma. Exige `Σ amounts ≤ pozo − comisión` y que sobren
  menos de N micro-USDC. La comisión es la que había **al abrir la sala**
  (`frozenFeeBpsOf`): cambiarla después no toca las salas abiertas. Cualquiera
  puede presentar la tabla, hasta su `deadline` (segundos): vencida, revierte con
  `payout expired` y el árbitro firma de nuevo la misma tabla. El `deadline` no
  puede pasar de `playDeadline + REFUND_GRACE`, justo cuando se abre el reembolso
  (`deadline too late` si no).
- `refundUnfunded` / `refundExpired` / `cancelRoom` — los tres reembolsos:
  fondeo vencido (cualquiera), plazo de juego vencido más la gracia de 30 min
  (cualquiera), o cancelación del árbitro/dueño. Cada uno recupera exactamente
  su stake; el que no depositó no recibe nada.
- **Pagos con crédito de respaldo.** Cada pago de `settle` y de los reembolsos
  se empuja por separado. Si el USDC lo rechaza (la dirección está en la
  blacklist de Circle, o el token en pausa), ese monto queda en `owed[address]`
  (evento `Credited`) y los demás cobran igual: un asiento bloqueado no traba la
  sala. Cada pago le da al USDC el mismo **presupuesto fijo de gas** que en el 1v1
  (`PAY_GAS`, 300k); si no alcanza el gas para darlo, revierte todo
  (`insufficient gas`). Así nadie convierte el pago de otro en un crédito eligiendo
  el gas de un `settle` permissionless.
- `withdraw` — cobra lo que `msg.sender` tiene acreditado (un saldo por
  dirección: suma todas sus salas). `withdrawFor(account)` se lo entrega a
  `account`; lo puede llamar cualquiera, y la plata sale solo hacia `account`.
  Mientras siga en la blacklist, revierte y el crédito queda intacto.
- `roomOf`, `depositors`, `paid`, `owed` — vistas para el árbitro y los agentes;
  `seatDigest`, `payoutDigest`, `seatsHashOf`, `tableHashOf` — los hashes tal
  cual los calcula el contrato, para que el backend y los tests firmen lo mismo.

Dominio EIP-712 propio: `Arcade1v1EscrowAleph` **versión 2** (la v1 firmaba
`Payout(roomId, tableHash)`, sin vencimiento). Mesa habilitada por el script de
despliegue: **2 USDC**.

Una sala dura como mucho `MAX_ROOM_DURATION` (2 días) desde que se abre, y la
wallet de la plataforma no puede ser el propio escrow ni el USDC. Estos límites, la
comisión congelada, el tope al vencimiento y el presupuesto de gas vienen de la
[revisión del 2026-12-21](../../docs/auditorias/2026-12-21-revision-escrow-aleph.md).
Todavía no están en testnet:
[`docs/REDEPLOY-escrow-aleph-revision.md`](../../docs/REDEPLOY-escrow-aleph-revision.md).

Las dos propiedades que la v1 tenía y la v2 arregla (decididas el 2026-09-18
para antes de mainnet): los pagos se empujaban todos en la misma transacción,
así que un solo depositante en la blacklist de USDC hacía revertir la
liquidación y los tres reembolsos (el pozo de una sala en `Funding` quedaba
trabado para siempre); y la tabla firmada no vencía, así que dos tablas firmadas
para la misma sala valían las dos. La v2 se desplegó en Base Sepolia el
2026-09-24: [`docs/REDEPLOY-contratos-v2.md`](../../docs/REDEPLOY-contratos-v2.md).
También desde la v2: `Ownable2Step` sin `renounceOwnership`, y una mesa
deshabilitada no acepta `deposit`.

Pruebas: `forge test --match-contract EscrowAlephTest -vv` (63 pruebas: fondeo,
liquidación, tabla que no suma, address que no es asiento, firma ajena, doble
liquidación, los tres reembolsos exactos, 8 asientos, gracia, reentrancy, la
superficie de admin/constructor y, desde la v2, blacklist en la liquidación y
en los tres reembolsos, USDC en pausa, retiro y `withdrawFor`, crédito acumulado
entre salas, vencimiento de la tabla, fuzz de conservación de fondos con
cualquier subconjunto en blacklist, un barrido de límites de gas contra un
token de pago caro, dueño en dos pasos y el freno de mesa). Los tokens de prueba viven en `test/`: `BlacklistUSDC`
(blacklist y pausa, como el USDC real), `GasHungryUSDC` y `ReentrantUSDC`.
Además, `EscrowAleph.revision.t.sol` (26: cada arreglo de la revisión y cada ataque
que resiste) y `EscrowAleph.presupuesto.t.sol` (5: el presupuesto de gas exacto).

Desplegar en Base Sepolia (reusa la wallet y el TestUSDC de `.env`):

```bash
cd packages/contracts
bash deploy-aleph-base-sepolia.sh
```

Ensayo del deploy en anvil, sin gastar nada: `bash check-aleph-deploy.sh`.
Está desplegado en Base Sepolia y el árbitro publicado ofrece la mesa de 2 USDC
(`GET /aleph/lobbies` → `stakes: [0, 2]`). Smoke de punta a punta contra ese
árbitro (4 wallets efímeras se sientan, depositan, juegan y cobran; cuesta gas
de testnet y tarda 15-30 min): `bash smoke-aleph-base-sepolia.sh <ALEPH_ESCROW_ADDRESS>`
(`--preflight` corre solo el chequeo previo, de solo lectura).

Lo que falta para mainnet, de los dos contratos y del resto del proyecto:
[`docs/MAINNET.md`](../../docs/MAINNET.md).

## Correr las pruebas (local, sin gastar nada)

```bash
cd packages/contracts
forge test -vv
```

Estado actual: 187 pruebas pasando — 50 de `Escrow1v1.t.sol`, 29 de
`Escrow1v1.preauditoria.t.sol`, 5 de `Escrow1v1.presupuesto.t.sol`, 63 de
`EscrowAleph.t.sol`, 26 de `EscrowAleph.revision.t.sol`, 5 de
`EscrowAleph.presupuesto.t.sol`, y 7 invariantes con sus dos canarios — más 18
contra el USDC real con `BASE_RPC_URL`. Forge muestra 182, porque cuenta como una
las invariantes de cada archivo.

## Desplegar en Base Sepolia (testnet)

Camino recomendado — script "llave en mano":

```bash
cd packages/contracts
bash deploy-base-sepolia.sh
```

La primera corrida (sin `PRIVATE_KEY` en `.env`) genera una wallet descartable
y muestra la direccion para fondear en un faucet de Base Sepolia. La segunda
corrida, ya con gas, despliega el `TestUSDC` (mint abierto) + el `Escrow1v1` y
deja habilitadas las mesas del producto.

Camino manual (forge directo):

```bash
cd packages/contracts
source .env
forge script script/Deploy.s.sol --rpc-url "$BASE_SEPOLIA_RPC_URL" --broadcast
```

Antes de un deploy real tambien se puede ensayar el mismo script en una cadena
local (Anvil), sin gastar nada:

```bash
bash check-deploy.sh
```

Después de un deploy, una partida de 1 USDC de punta a punta contra el árbitro
publicado: dos wallets descartables (las fondea la wallet de deploy de `.env`)
abren, se unen, juegan y presentan, y el árbitro tiene que liquidar solo. Cuesta
unos 0,00005 ETH de testnet y tarda 1-2 minutos. Desde la raíz del repo:

```bash
ESCROW_ADDRESS=<escrow> node --import tsx scripts/smoke-1v1-mesa-paga.mts
```

El `Escrow1v1` que corre hoy en testnet (la revisión de la pre-auditoría) está en
`0x8968dfcf16d9542320B6Fd7c857F9f2c5eE19938`, desplegado el 2026-11-18
([runbook](../../docs/REDEPLOY-escrow1v1-preauditoria.md)).

## Desplegar en Base mainnet (dinero real)

Un solo comando, que no firma nada si algo no es exactamente lo aprobado
(W7 de [`docs/MAINNET.md`](../../docs/MAINNET.md)):

```bash
bash deploy-base-mainnet.sh            # chequeos, confirmación, deploy y relectura
bash deploy-base-mainnet.sh chequeos   # solo los chequeos, sin firmar
bash deploy-base-mainnet.sh verificar <dirección>   # releer un deploy (p. ej. después de que la Safe acepte)
```

- **Antes de firmar** (`deploy-mainnet.ts`): el bytecode compilado es el de
  [`build-aprobada.json`](build-aprobada.json) (cubre fuente, librerías,
  compilador y configuración; fijada el 2026-12-11 sobre el contrato de la
  pre-auditoría, por decisión del dueño de salir sin auditoría externa; si es
  `null` no hay deploy), el árbol está limpio y el commit está en `main`,
  la red es Base (8453) con el USDC de Circle, la Safe contesta como una Safe,
  el instalador lleva adentro exactamente esa build, firma una cuenta (no un
  contrato), el árbitro es una llave común (sin delegación EIP-7702) y alcanza el gas.
- **El deploy** (`script/DeployMainnet.s.sol`, firma MetaMask con `forge --browser`): red, USDC,
  comisión (15%) y mesas (1, 2, 5, 10) son constantes del script, atadas a la
  web por `test/deploy-mainnet.test.ts`. Es **una sola transacción**: crea
  `Instalador1v1` ([`script/Instaladores.sol`](script/Instaladores.sol)), que en su
  constructor crea el escrow, habilita las mesas y deja a la Safe como dueña
  pendiente (`transferOwnership`; la Safe después firma `acceptOwnership()`). O queda
  todo, o nada. Hasta que la Safe acepta el dueño es el instalador, que no tiene
  funciones: nadie puede cambiar nada, tampoco la cuenta que firmó. La fuente va a Basescan (`--verify`).
- **Después** (`verificar`): el código desplegado contra el compilado (salvo
  los inmutables), cada parámetro, las mesas, el dominio EIP-712, el traspaso
  a la Safe y la fuente en Basescan.

Requiere `.env.mainnet` con `DEPLOYER_ADDRESS` (la cuenta de MetaMask), `SAFE_ADDRESS`,
`ARBITER_ADDRESS`, `PLATFORM_WALLET`, `ETHERSCAN_API_KEY` y, opcional,
`BASE_MAINNET_RPC_URL` (detalle en
[`docs/CONFIGURATION.md`](../../docs/CONFIGURATION.md)). Ensayo completo, salvo
MetaMask (la firma se prueba aparte en Base Sepolia con
`prueba-metamask-sepolia.sh`), en una copia de Base con el USDC real (corre en CI). Después de
desplegar y releer, juega de verdad sobre ese contrato: el árbitro y agentes
del SDK en la red 8453 depositan, cobran, empatan, y un ganador que el USDC de
Circle bloquea cobra después (paso 7, `apps/server/src/sdk-1v1-onchain-e2e.ts`):

```bash
bash check-mainnet-deploy.sh           # Escrow1v1
bash check-mainnet-deploy.sh --aleph   # EscrowAleph, con salas de 4 asientos
```

**`EscrowAleph`** se despliega con el mismo instalador:
`deploy-base-mainnet-aleph.sh`, con los mismos comandos y el mismo
`.env.mainnet`, también en una sola firma (`InstaladorAleph`,
`script/DeployMainnetAleph.s.sol`). Su build va en
[`build-aprobada-aleph.json`](build-aprobada-aleph.json), que está en `null`
hasta que el contrato revisado se pruebe en testnet y el dueño apruebe la build
(C10 y O10 de [`docs/MAINNET.md`](../../docs/MAINNET.md)): mientras tanto se niega
a desplegar.

> Estado: `Escrow1v1` revisado para la auditoría (ver arriba) y flujo completo verificado en
> Anvil con el árbitro real (depósito, liquidación por el árbitro, ganador que se
> le adelanta, ganador en la blacklist, reembolsos); `EscrowAleph` v2 probado
> (63/63) y verificado en Anvil con el árbitro y el SDK reales. Las v1 tienen
> smoke en Base Sepolia; las v2 se desplegaron el 2026-09-24, y el `Escrow1v1` revisado está pendiente. Las direcciones de un entorno publicado y sus
> secretos no se guardan en Git (`.env`, `.env.mainnet` y `broadcast/` estan
> en `.gitignore`), por lo que deben verificarse en la configuracion de ese
> entorno.
