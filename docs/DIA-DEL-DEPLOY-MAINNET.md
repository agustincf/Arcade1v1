# El día del deploy a mainnet, paso a paso

Esta guía junta en orden todo lo que pasa el día que Arcade1v1 empieza a manejar
USDC real en Base mainnet: qué tiene que estar listo antes, cómo vaciar testnet
sin dejar partidas colgadas, el deploy del contrato, las variables de Render y
de Vercel, la primera partida con plata real y cómo volver atrás. El detalle
técnico de cada pieza está en [`DEPLOY.md`](../DEPLOY.md) ("Pasar a DINERO
REAL") y la lista completa de pendientes en [`MAINNET.md`](MAINNET.md).

> Mainnet arranca solo con el **1v1**: las mesas de plata de **Aleph siguen en
> testnet** ese día y van después, con [su propia sección](#después-las-mesas-de-plata-de-aleph)
> (decisión 6 de `MAINNET.md`). Lo legal (licencia, KYC, países) sigue
> sin hacerse, bajo tu criterio.

---

## Antes del día (puede llevar semanas)

Nada de esto se hace el mismo día. Cuando esté todo tildado, se elige el día.

- [x] **La build aprobada** en `packages/contracts/build-aprobada.json`. El
      2026-12-11 decidiste salir sin auditoría externa, con el tope de plata en
      juego (`PAID_MAX_AT_STAKE_USDC`, paso 4) como red de seguridad: la build
      quedó fijada sobre el contrato de la pre-auditoría, sin cambios desde
      entonces. Si más adelante una auditoría pide cambios, se regenera en un PR
      (`npx tsx packages/contracts/deploy-mainnet.ts hash`). Sin ese archivo,
      el script de deploy no firma nada.
- [ ] **La Safe creada en Base** (O1), en [app.safe.global](https://app.safe.global),
      red **Base**, con la cuenta de MetaMask del deploy (abajo) como firmante.
      Anotá su dirección: es
      `SAFE_ADDRESS`, la dueña del contrato (puede cambiar el árbitro, la wallet
      de cobro y la comisión, así que no conviene que sea una wallet común).
- [ ] **Una cuenta de MetaMask nueva, solo para el deploy**, con un poco de ETH en Base para el gas (con unos USD 5 sobra; el
      script chequea que alcance antes de firmar). Es `DEPLOYER_ADDRESS`. Tu
      clave nunca sale de MetaMask: forge abre una página en el navegador y
      MetaMask firma la única transacción. Esa cuenta no queda con ningún poder
      sobre el contrato. Hace falta la **extensión de MetaMask en Chrome** (la del
      celular no sirve para esto).
- [x] **La prueba de la firma con MetaMask en testnet**, con esa misma cuenta y
      un poco de ETH de Base Sepolia (con 0,0005 sobra; de un faucet, gratis): manda la misma
      transacción que el deploy real, sin plata real.

      ```bash
      bash packages/contracts/prueba-metamask-sepolia.sh <tu cuenta de MetaMask>
      ```

      Tiene que terminar en `✅ La firma con MetaMask anda`. **Hecha el 2026-12-23**
      con la cuenta del deploy: una transacción
      ([ver](https://sepolia.basescan.org/tx/0x65ff08b1770d5caafeb26817512135a942de902bcd8a0ad13b13dcac55ec29bd)),
      con la "smart account" prendida. Si cambia el script del deploy, repetila.

- [ ] **La wallet que cobra la comisión**: tu MetaMask (es `PLATFORM_WALLET`).
      Confirmá la dirección ese día, copiándola de MetaMask.
- [ ] **La llave del árbitro.** Recomendado: **la misma que hoy** (la de
      `ARBITER_PRIVATE_KEY` en Render). Aleph sigue en testnet y su contrato
      espera esa llave: con una nueva habría que rotarla también ahí
      ([`ROTAR-LLAVE-ARBITRO.md`](ROTAR-LLAVE-ARBITRO.md)). Su dirección es
      `ARBITER_ADDRESS` (`curl -s https://arcade1v1.onrender.com/arbiter`).
- [ ] **ETH real en la wallet del árbitro**, en Base: con 0,01–0,02 ETH alcanza
      para muchas partidas (cada pago o reembolso cuesta centavos). El vigía
      abre un issue si baja de 0,005. **No le saques el ETH de Base Sepolia**:
      sigue pagando el gas de Aleph en testnet (y eso no lo vigila nadie).
- [ ] **Un RPC de Base mainnet** (O3). El público (`https://mainnet.base.org`)
      es gratis y sin cuenta, pero tiene límite de pedidos: sirve para mirar,
      no para un árbitro con tráfico. Lo habitual es una cuenta gratuita en un
      proveedor (Alchemy o QuickNode). Es `RPC_URL` en Render,
      `NEXT_PUBLIC_RPC_URL` en Vercel y `BASE_MAINNET_RPC_URL` para el deploy.
- [ ] **Una cuenta de Basescan** con su API key (`ETHERSCAN_API_KEY`), para
      publicar el código fuente del contrato.
- [ ] **El vigía andando** (`docs/MAINNET.md`, O4): el workflow `keep-alive` con
      `scripts/vigia.mjs` mergeado, y el mail de un issue de prueba recibido. Y
      que sea puntual: en Actions → keep-alive, las últimas corridas tienen que
      estar a ~10 minutos una de otra. Si no, **Run workflow** arranca la cadena.
- [ ] **Las horas de Render.** Con el vigía puntual el árbitro no se duerme: usa
      hasta 744 de las 750 horas gratis por mes. Si se pasan, Render lo apaga
      hasta el mes siguiente. No sumes otro servicio gratis en esa cuenta, y mirá
      el consumo en Billing → Included usage.

---

## El día

Calculá medio día: el paso 1 puede llevar hasta 3 horas de espera.

### 1. Vaciar testnet (hasta ~3 h)

Las partidas no guardan en qué red se jugaron, así que las de plata de testnet
tienen que terminar **antes** de cambiar de red. Si no, el árbitro de mainnet
no abre las mesas de plata hasta que terminen solas, y sus depósitos de prueba
quedan para reembolsar a mano en el contrato viejo (lo frena y lo avisa:
`network-switch.ts`).

1. En Render, en el servicio del árbitro, agregá la variable `STAKES_ALLOWED`
   **vacía** y guardá (se redespliega solo). Desde ahí no se abren mesas de
   plata nuevas; la ladder gratis sigue igual. La web sigue mostrando las mesas,
   pero el árbitro las rechaza con `stake not allowed`.
2. Esperá a que `curl -s https://arcade1v1.onrender.com/health` diga
   **`"paidOpen":0`**: cada partida de plata que estaba en juego se termina, se
   liquida o se reembolsa sola (esperando rival: hasta 1 h; jugándose: la
   ventana de 2 h más el pago).

### 2. Desplegar el contrato (con MetaMask)

En `packages/contracts/.env.mainnet` (ver `DEPLOY.md`): `BASE_MAINNET_RPC_URL`,
`DEPLOYER_ADDRESS`, `SAFE_ADDRESS`, `ARBITER_ADDRESS`, `PLATFORM_WALLET` y
`ETHERSCAN_API_KEY`. Después, con MetaMask abierto en el navegador, en la cuenta
del deploy y en la red Base:

```bash
bash packages/contracts/deploy-base-mainnet.sh chequeos
```

Mira todo sin firmar nada: el código es exactamente el auditado, el árbol está
limpio, la red es Base con el USDC real, la Safe es una Safe y el gas alcanza.
Si algo falla, dice qué. Con los chequeos en verde:

```bash
bash packages/contracts/deploy-base-mainnet.sh
```

Pide escribir `MAINNET` y abre una página de Foundry en el navegador
(`http://127.0.0.1:9545`; si se abre en Safari, abrila a mano en Chrome, donde está
MetaMask). Hay **unos 5 minutos** para conectar y otros 5 para firmar; si se pasa,
se corre de nuevo. Es **una sola firma**: crea el contrato con sus mesas y se lo
deja a la Safe, o no crea nada.

1. **En MetaMask, elegí la red Base antes de conectar.** La página se queda con la
   red que haya en ese momento.
2. En la lista de la página elegí **MetaMask**, tocá **Connect Wallet** y después
   **Confirm Connection**. El recuadro "Connected" tiene que decir tu cuenta y
   `Base (8453)`. Si dice otra red, tocá **Disconnect** y volvé al paso 1. Si se abre
   una ventana de otra wallet (Tempo), cerrala: es una opción de Foundry que no usamos.
3. Tocá **Sign & Send** y mirá MetaMask antes de confirmar: tiene que decir que
   creás un contrato, en Base, y en "Network fee" un monto en ETH. Si dice "Paid by
   MetaMask", tocalo y elegí ETH.
4. No cierres la pestaña ni la terminal hasta que la terminal termine. **Anotá la
   dirección del contrato** que imprime al final.

Si algo sale mal, la terminal dice si la transacción se mandó o no. Si dice que se
mandó y todavía no figura, **no lo corras de nuevo**: esperá a que se confirme y
corré el `verificar` que te muestra.

> **Por qué una sola firma.** En el ensayo del 2026-12-23 eran seis, y MetaMask
> ofreció pagar el gas de algunas ("Paid by MetaMask"). Al hacerlo las manda por un
> intermediario y convierte la cuenta en "smart account", y el deploy quedó a
> medias. Crear un contrato no pasa por ahí.

### 3. La Safe acepta el contrato

En app.safe.global (red Base) → Transaction Builder → la dirección del contrato
→ `acceptOwnership()`, y firmalo con MetaMask (la cuenta firmante de la Safe).
Después:

```bash
bash packages/contracts/deploy-base-mainnet.sh verificar <dirección del contrato>
```

Tiene que decir `✓ [duenio] la dueña es la Safe`. **No abras las mesas antes de
ver eso:** hasta que la Safe acepta, el dueño es el instalador, que no puede
cambiar nada. Si la dirección de la Safe estuviera mal, ese contrato no sirve y se
despliega otro (no tiene plata de nadie).

### 4. El árbitro a mainnet (Render)

En las variables del servicio del árbitro:

| Variable                 | Valor                                                                            |
| ------------------------ | -------------------------------------------------------------------------------- |
| `CHAIN_ID`               | `8453`                                                                           |
| `ESCROW_ADDRESS`         | la dirección del contrato del paso 2                                             |
| `RPC_URL`                | tu RPC de Base mainnet                                                           |
| `STAKES_ALLOWED`         | **borrarla** (vuelve a 1, 2, 5 y 10)                                             |
| `PAID_MAX_AT_STAKE_USDC` | el tope de USDC en juego a la vez (si la borrás, 200); en mainnet no puede ser 0 |
| `ALEPH_CHAIN_ID`         | `84532` (Aleph se queda en testnet; sin esto, su mesa de plata queda cerrada)    |
| `ALEPH_RPC_URL`          | un RPC de Base Sepolia (`https://sepolia.base.org` o el tuyo)                    |
| `ALEPH_ESCROW_ADDRESS`   | el de testnet, el mismo de hoy (no se toca)                                      |
| `ARBITER_PRIVATE_KEY`    | no se toca (salvo que hayas elegido una llave nueva y rotado la de Aleph)        |

Guardá y esperá el deploy. Revisá:

```bash
curl -s https://arcade1v1.onrender.com/health
```

Tiene que decir `"escrow":"ok"`, `"paidOpen":0`, `"network"` con
`"chainId":8453` y la dirección del contrato del paso 2, `"paidCap"` con el tope
que elegiste (`"max"`) y `"atStake":0`, y **no** traer
`networkSwitch`. Si dice `"escrow":"blocked"`, el log del árbitro dice por qué:
`[escrow-check]` (la red, el árbitro o la comisión no coinciden con el
contrato) o `[cambio-de-red]` (quedaron partidas de plata de testnet: el paso 1
no terminó).

### 5. La web a mainnet (Vercel)

En las variables del proyecto:

| Variable                     | Valor                                        |
| ---------------------------- | -------------------------------------------- |
| `NEXT_PUBLIC_CHAIN_ID`       | `8453`                                       |
| `NEXT_PUBLIC_ESCROW_ADDRESS` | la dirección del contrato del paso 2         |
| `NEXT_PUBLIC_USDC_ADDRESS`   | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` |
| `NEXT_PUBLIC_RPC_URL`        | tu RPC de Base mainnet                       |

Redesplegá la web. Revisá que la portada ya no diga "testnet".

### 6. La primera partida con plata real

Una mesa de **1 USDC** de un juego en vivo (Pipe Pilot, Carrera o Alien Waves:
los únicos con mesas de plata) entre dos wallets tuyas: depositá con una, unite
con la otra, jugá las dos. El árbitro paga solo: el ganador tiene que recibir 1,70 USDC
y tu MetaMask 0,30 de comisión. La pantalla de la partida muestra el pago, y
`curl -s https://arcade1v1.onrender.com/match/<matchId>` trae su `settleTx`:
abrilo en [basescan.org](https://basescan.org) y mirá los dos pagos.

### 7. Después

- El vigía mira el gas del árbitro **en Base** desde ahora (sigue solo la red
  del 1v1, sin tocar nada).
- Los agentes con `paid1v1` necesitan `chainId: 8453`, el `escrow` nuevo y un
  RPC de mainnet. Avisalo donde corresponda (README, `/agents`) cuando quieras
  que jueguen con plata real. Los que queden apuntando a testnet no molestan a
  nadie: con el agent-sdk 0.14.1 o posterior frenan antes de sentarse y dicen
  cuál es la red nueva; con uno más viejo, el árbitro no los sienta porque su
  wallet no tiene USDC en Base (`INSUFFICIENT_USDC`), y si tuviera, el que
  deja un asiento sin depositar no vuelve a sentarse frente a nadie por una hora.

---

## Después: las mesas de plata de Aleph

Otro día, cuando el 1v1 ya lleve un tiempo andando con plata real. Es el mismo
recorrido con otro contrato (`EscrowAleph`), la misma Safe, la misma cuenta de
MetaMask y el mismo `.env.mainnet`.

> **Hoy no se puede, a propósito.** El contrato ya tiene los
> [arreglos](auditorias/2026-12-21-revision-escrow-aleph.md) que aprobaste. Faltan
> dos cosas: [probarlo en testnet](REDEPLOY-escrow-aleph-revision.md) y que apruebes
> la versión exacta que se despliega. Hasta entonces, el instalador se niega.

1. **Vaciar Aleph de testnet.** En Render, `ALEPH_STAKES=0`. Esperá a que
   `curl -s https://arcade1v1.onrender.com/health` ya **no traiga `aleph`**: sus
   salas de plata terminaron (hasta unas 4 h). La mesa gratis sigue abierta.
2. **Desplegar.** Primero los chequeos:

   ```bash
   bash packages/contracts/deploy-base-mainnet-aleph.sh chequeos
   ```

   Y con todo en verde, el deploy. También es **una sola firma** en MetaMask.

   ```bash
   bash packages/contracts/deploy-base-mainnet-aleph.sh
   ```

3. **La Safe acepta** (`acceptOwnership()`, igual que en el paso 3 de arriba) y
   `deploy-base-mainnet-aleph.sh verificar <dirección>` tiene que decir
   `✓ [duenio] la dueña es la Safe`.
4. **El árbitro (Render), las cinco variables juntas:**

   | Variable                  | Valor                                                                        |
   | ------------------------- | ---------------------------------------------------------------------------- |
   | `ALEPH_CHAIN_ID`          | `8453`                                                                       |
   | `ALEPH_ESCROW_ADDRESS`    | la dirección del contrato nuevo (no la del 1v1)                              |
   | `ALEPH_RPC_URL`           | tu RPC de Base mainnet                                                       |
   | `ALEPH_STAKES`            | `0,2`                                                                        |
   | `ALEPH_MAX_AT_STAKE_USDC` | el tope de USDC en juego a la vez (si falta, 100); en mainnet no puede ser 0 |

   `/health` tiene que traer `"aleph"` con `"escrow":"ok"`, `"chainId":8453`, la
   dirección nueva y el tope. Si dice `blocked`, el log `[aleph-escrow-check]`
   dice qué no coincide (y el vigía abre un issue, igual que con el 1v1). La web no cambia: lee la red de cada sala.

5. **La primera sala con plata real:** cuatro wallets de agentes con 2 USDC y un
   poco de ETH cada una, **antes de sentarse**: el árbitro no sienta a quien no
   tiene los USDC (el smoke de testnet no sirve: acuña USDC de prueba). De
   los 8 USDC, 6,80 se reparten según la tabla y 1,20 van a tu MetaMask.
6. **Los agentes** tienen que apuntar al contrato nuevo: `escrow` y `rpcUrl` en
   el SDK, `ARCADE_ALEPH_ESCROW_ADDRESS` y `RPC_URL` en el MCP.

**Si algún día cambiás la comisión**, vale para las salas que se abran desde ahí:
las que ya están abiertas pagan con la anterior.

**Para volver atrás:** `ALEPH_STAKES=0`, esperar a que `aleph` desaparezca de
`/health` y recién ahí volver las otras variables a las de testnet.

---

## Volver atrás

- **Antes del paso 4** no cambió nada visible: el contrato desplegado no
  molesta a nadie. Si querés frenar, borrá `STAKES_ALLOWED` en Render y testnet
  vuelve a abrir sus mesas de plata.
- **Después del paso 4 y antes de que se juegue plata real**: volvé las
  variables de Render y Vercel a las de testnet (anotalas antes de cambiarlas).
- **Con partidas de plata real ya abiertas**: primero vaciá mainnet igual que el
  paso 1 (`STAKES_ALLOWED` vacía, esperar `"paidOpen":0`) y recién ahí volvé a
  testnet. Si te apurás, el árbitro de testnet no abre mesas de plata hasta que
  las de mainnet terminen, y sus depósitos (**plata real**) quedan para
  reembolsar a mano en el contrato de mainnet (`refundExpired`, cuando vence
  cada partida).
- **Para frenar solo la entrada de plata** (algo raro en la cadena), sin cambiar
  de red: `STAKES_ALLOWED` vacía en Render (inmediato) o, desde la Safe,
  `setAllowedStake(<mesa>, false)` en el contrato (decisión 5 de `MAINNET.md`).
