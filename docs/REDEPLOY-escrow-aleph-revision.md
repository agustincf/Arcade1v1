# Redeploy de `EscrowAleph` revisado en Base Sepolia

> **Pendiente.** Lo corre el dueño, con la wallet de deploy de testnet.

La [revisión de `EscrowAleph`](auditorias/2026-12-21-revision-escrow-aleph.md)
cambió el contrato: comisión congelada al abrir la sala, tope al vencimiento de
la tabla de pagos, presupuesto fijo de gas por pago, duración máxima y chequeos
de la wallet de la plataforma. Testnet tiene que correr **el mismo contrato que
después va a mainnet**. `Escrow1v1` **no cambia**: sus mesas siguen abiertas
durante todo el proceso.

**El orden con el merge no importa.** Los mensajes firmados son los mismos
(dominio EIP-712 `"2"`), y el árbitro nuevo lee los dos contratos: probado contra
el anterior y contra el revisado. Podés mergear hoy y redesplegar otro día.

Hoy en testnet: `0x4160e5fc16Ae7dCA92AB1d7183AEAEE53B087345`, desplegado el
2026-09-24, con 0 USDC adentro (leído el 2026-12-22).

## Antes de empezar

1. Que el PR esté **mergeado** y tu copia local actualizada y limpia:
   `git checkout main && git pull && git status` (sin cambios). `forge script`
   compila lo que hay en la carpeta en ese momento.
2. `packages/contracts/.env` como la vez pasada: `PRIVATE_KEY` (la wallet de
   deploy, con un poco de ETH de testnet), `USDC_ADDRESS` con el TestUSDC actual
   (`0xBE3A57a90548b336F5EBF997E6DA6d3DC64EE137`), `ARBITER_ADDRESS`
   (`0xf0476b020921e373bC9d1aBfFe0D83331291c5F2`), `PLATFORM_WALLET` y
   `FEE_BPS=1500`.

## Pasos

### 1) Cerrar la mesa de plata de Aleph y esperar que se vacíe

En Render, `ALEPH_STAKES=0` y redeploy. La mesa gratis sigue abierta. Una sala
de plata que ya empezó termina sola.

Está vacía cuando el contrato no tiene USDC:

```bash
cast call 0xBE3A57a90548b336F5EBF997E6DA6d3DC64EE137 "balanceOf(address)(uint256)" 0x4160e5fc16Ae7dCA92AB1d7183AEAEE53B087345 --rpc-url https://sepolia.base.org
```

Tiene que dar `0`. Si da otra cosa, esperá: una sala de plata vive unas 4 horas
como mucho. Si después de ese tiempo sigue habiendo saldo, alguna sala quedó sin
cerrar. `GET https://arcade1v1.onrender.com/aleph/<sala>` dice en qué está, y con
su `roomId`:

- **Tiene tabla firmada y no venció** (`payoutSig`, `payoutDeadline`): el árbitro
  la presenta solo. No hagas nada.
- **No se llenó y venció el plazo para depositar:** cualquiera la reembolsa con
  `refundUnfunded(bytes32)`.
- **Se llenó y pasó el plazo de juego más 30 minutos:** cualquiera la reembolsa
  con `refundExpired(bytes32)`.
- **Hay crédito sin cobrar** (`owed`): es de quien lo tiene acreditado, y lo
  puede cobrar cuando quiera en el contrato anterior. No frena el redeploy.

Cada reembolso es
`cast send 0x4160e5fc16Ae7dCA92AB1d7183AEAEE53B087345 "<función>" <roomId> --private-key <una con gas> --rpc-url https://sepolia.base.org`.

### 2) Desplegar el contrato revisado

```bash
bash packages/contracts/deploy-aleph-base-sepolia.sh
```

Anotá la dirección nueva y comprobá que es la versión revisada (solo ella tiene
`PAY_GAS` y `MAX_ROOM_DURATION`):

```bash
NEW=<dirección nueva>; RPC=https://sepolia.base.org
cast call "$NEW" "PAY_GAS()(uint256)" --rpc-url "$RPC"                   # → 300000
cast call "$NEW" "MAX_ROOM_DURATION()(uint64)" --rpc-url "$RPC"          # → 172800
cast call "$NEW" "feeBps()(uint16)" --rpc-url "$RPC"                     # → 1500
cast call "$NEW" "arbiter()(address)" --rpc-url "$RPC"                   # → 0xf0476b02…
cast call "$NEW" "usdc()(address)" --rpc-url "$RPC"                      # → 0xBE3A57a9…
cast call "$NEW" "allowedStake(uint256)(bool)" 2000000 --rpc-url "$RPC"  # → true
```

La dueña es la wallet de deploy. En testnet alcanza; si querés pasarla a la tuya,
son dos firmas: `transferOwnership(<tu wallet>)` desde la de deploy y
`acceptOwnership()` desde la tuya.

### 3) Apuntar el árbitro

En Render, `ALEPH_ESCROW_ADDRESS` = la dirección nueva, todavía con
`ALEPH_STAKES=0`. **La web no necesita ninguna variable:** lee la dirección del
contrato de cada sala.

### 4) Reabrir y probar

En Render, `ALEPH_STAKES=0,2` y redeploy. Después:

```bash
curl -s https://arcade1v1.onrender.com/health
```

Tiene que traer `aleph` con `"escrow":"ok"` y la dirección nueva. Si dice
`blocked`, el log `[aleph-escrow-check]` dice qué no coincide.

Y el smoke: cuatro wallets descartables se sientan, depositan, juegan y cobran.
Cuesta gas de testnet y tarda entre 15 y 30 minutos.

```bash
bash packages/contracts/smoke-aleph-base-sepolia.sh <dirección nueva>
```

### 5) Avisar y anotar

- **A quienes corren agentes en esa mesa:** tienen que poner la dirección nueva en
  `escrow` (`createAgent` del agent-sdk) o `ARCADE_ALEPH_ESCROW_ADDRESS` (MCP).
  Hasta entonces se niegan a depositar, a propósito. No hace falta actualizar los
  paquetes.
- **En el repo:** la dirección nueva en `README.md` (en inglés y en español), y
  este documento marcado como ejecutado, con la fecha.

## Reversa

Volver `ALEPH_ESCROW_ADDRESS` a `0x4160e5fc16Ae7dCA92AB1d7183AEAEE53B087345`, con
la mesa cerrada y el contrato nuevo vacío. El árbitro habla igual con los dos.
