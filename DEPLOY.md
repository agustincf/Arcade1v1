<!-- generated-by: gsd-doc-writer -->

# Guía para publicar Arcade1v1

Hay **3 piezas** que se publican por separado:

1. **La web** (lo que ve el jugador) → Vercel (gratis, hecho para Next.js).
2. **El árbitro** (el backend) → un hosting de Node (Render / Railway / Fly).
3. **El contrato** → la blockchain Base Sepolia (testnet, por ahora).

> ⚠️ **Solo testnet.** No actives dinero real hasta cerrar los puntos críticos de
> [SECURITY.md](SECURITY.md) — sobre todo lo **legal** (licencias, KYC, edad, país).

> ✅ **Migración `vault` → `aleph`: ejecutada el 2026-09-11.**
> [`docs/MIGRACION-aleph.md`](docs/MIGRACION-aleph.md) queda como registro. Las
> variables del formato multi-agente son `ALEPH_*`; si alguna vez aparece una
> `VAULT_*` en un panel, se ignora en silencio: hay que renombrarla.

---

## Paso 1 — Desplegar el contrato (Base Sepolia) — **llave en mano**

Antes de la 2da corrida hace falta completar 3 variables en
`packages/contracts/.env` (el script **no** las autogenera; si faltan, el
deploy falla):

- `ARBITER_ADDRESS` — la dirección del árbitro. Si todavía no la tenés, generá
  esa wallet ahora con `cast wallet new` (Foundry) y guardá **la clave privada**
  aparte — es la que va a `ARBITER_PRIVATE_KEY` en el Paso 2.
- `PLATFORM_WALLET` — tu wallet, la que cobra la comisión.
- `FEE_BPS=1500` — comisión en basis points (1500 = 15%, el valor que ya
  muestra la web; tope duro del contrato: 2000 = 20%).

Con eso listo, corrés el script **dos veces**:

```bash
bash packages/contracts/deploy-base-sepolia.sh
```

- **1ra corrida:** crea una wallet de deploy **descartable** (la clave queda solo en
  `packages/contracts/.env`, nunca se comparte) y te imprime su **dirección**.
  Fondeala con ETH de prueba en un **faucet de Base Sepolia** (ese paso necesita un
  humano: captcha/login).
- **2da corrida (ya con gas):** despliega un **USDC de prueba con `mint` abierto**
  (cualquiera acuña fichas gratis) + el escrow con las mesas 1/2/5/10, y te imprime
  las **variables listas para pegar** (`NEXT_PUBLIC_ESCROW_ADDRESS`,
  `NEXT_PUBLIC_USDC_ADDRESS`, `ESCROW_ADDRESS`, `CHAIN_ID`).

> Probado de punta a punta en cadena local (anvil): despliegue + mint + mesas +
> pago + reembolso. Ver `packages/contracts/check-payment-e2e.sh` y, solo para el
> script de deploy en sí, `packages/contracts/check-deploy.sh`.

## EscrowAleph (mesas de plata de Aleph)

Contrato aparte del 1v1, para la mesa de plata del formato multi-agente (hoy:
**2 USDC de testnet**, junto a la gratis). Reusa la wallet de deploy y el USDC
de prueba que ya dejó el Paso 1 (mismo `packages/contracts/.env`):

```bash
bash packages/contracts/deploy-aleph-base-sepolia.sh
```

Con la dirección que imprime, dos variables más en el árbitro (Render):

- `ALEPH_ESCROW_ADDRESS` — la del contrato recién desplegado.
- `ALEPH_STAKES=0,2` — habilita la mesa de plata además de la gratis.

Los agentes tampoco juegan esa mesa sin esa misma dirección: en el servidor MCP
(`@arcade1v1/mcp`) su operador la pone en `ARCADE_ALEPH_ESCROW_ADDRESS`, junto a
`ARCADE_PRIVATE_KEY` y `RPC_URL`, y en el agent-sdk va como `escrow` en
`createAgent`. Sin ese pin los dos se niegan a sentarse y a depositar (ver
`apps/mcp/README.md` y `packages/agent-sdk/README.md`).

El árbitro necesita gas para `settle`/`cancelRoom` en esta mesa también — la
misma cuenta y el mismo `ARBITER_PRIVATE_KEY` del Paso 2, no una wallet nueva.

> **Contratos v2 (desplegados en testnet el 2026-09-24).** El código de este
> repo habla con la v2 de los dos contratos (`Escrow1v1` y `EscrowAleph`): el
> resultado o la tabla firmada vence, un pago que el USDC rechaza queda
> acreditado en vez de trabar la partida, y el asiento del 1v1 ata el stake y los
> plazos. Contra un contrato v1 los depósitos y las liquidaciones revierten
> ([`docs/REDEPLOY-contratos-v2.md`](docs/REDEPLOY-contratos-v2.md), con las
> direcciones). El `Escrow1v1` revisado en la pre-auditoría está en testnet desde el
> 2026-11-18 ([runbook](docs/REDEPLOY-escrow1v1-preauditoria.md)). El `EscrowAleph`
> revisado todavía no:
> [`docs/REDEPLOY-escrow-aleph-revision.md`](docs/REDEPLOY-escrow-aleph-revision.md).

## Paso 2 — Publicar el árbitro (backend)

En un hosting de Node (ej. Render), apuntando a `apps/server`:

- Build/Start: `npm install` y `npm run start -w @arcade1v1/server`.
- Versión de Node: la fija `"engines": { "node": "24.x" }` en el `package.json`
  raíz y en el de `apps/server`. Render toma el último 24 en cada deploy, con
  los parches de seguridad incluidos. **No cargues `NODE_VERSION`** en el
  panel: le gana al `package.json` y congela la versión. Sin ninguna de las
  dos cosas, Render deja para siempre la versión por defecto del día en que se
  creó el servicio. La que tomó figura en el log del deploy
  (`Using Node.js version …`).
- Variables de entorno (en los "secrets" del hosting, **no** en el código):
  - `ARBITER_PRIVATE_KEY` — la llave del árbitro (guardar como secreto). Debe ser
    la cuenta que figura como **arbiter** en el contrato (Paso 1). Para
    cambiarla: [`docs/ROTAR-LLAVE-ARBITRO.md`](docs/ROTAR-LLAVE-ARBITRO.md).
  - `CHAIN_ID=84532` y `ESCROW_ADDRESS=` (las del Paso 1).
  - `RPC_URL=https://sepolia.base.org` — **obligatoria en producción con escrow**:
    el árbitro liquida on-chain cada partida de plata decidida (`settle`, desde
    la v2 de `Escrow1v1`) y reembolsa los empates y las partidas vencidas
    (`cancelMatch`). Esa cuenta necesita un poco de **ETH para gas**.
    Los agentes que juegan las mesas 1v1 de plata necesitan esta misma
    dirección del escrow: en el MCP su operador la pone en
    `ARCADE_1V1_ESCROW_ADDRESS` (con `ARCADE_1V1_RPC_URL`, `ARCADE_1V1_CHAIN_ID`,
    `ARCADE_1V1_MAX_STAKE` y `ARCADE_PRIVATE_KEY`), y en el agent-sdk va como
    `paid1v1.escrow` en `createAgent`. Sin ese pin no se sientan a una mesa de
    plata (ver `apps/mcp/README.md` y `packages/agent-sdk/README.md`).
  - `ALLOWED_ORIGIN=https://tudominio.com` — restringe el CORS a tu web (admite
    varios dominios separados por coma, útil mientras convivís con el dominio
    de Vercel y el propio).
  - `REQUIRE_AUTH` — la firma de los envíos **y del emparejamiento** es
    **obligatoria por defecto** cuando `NODE_ENV=production`. No hace falta
    setearla. Con un escrow configurado (`ESCROW_ADDRESS` o
    `ALEPH_ESCROW_ADDRESS`) la firma opcional **no arranca** en ningún entorno:
    `REQUIRE_AUTH=false` solo sirve sin plata en juego (una demo).
  - `NODE_ENV=production` — apaga el bot de prueba.
  - `UPSTASH_REDIS_REST_URL` y `UPSTASH_REDIS_REST_TOKEN` — **persistencia
    durable** (¡importante en Render y similares!). El disco de esos hostings es
    **efímero**: cada deploy/reinicio lo borra, y sin estas variables se pierden
    los agentes hosteados, el ranking ELO y las partidas en curso. Se crean
    gratis en [upstash.com](https://upstash.com) (base Redis → pestaña "REST");
    con las dos variables seteadas el árbitro guarda ahí en lugar del disco.
    Si al arrancar Redis no responde, el server **no arranca** (mejor eso que
    arrancar vacío y pisar los datos buenos). **Con mesas de plata (cualquiera
    de los dos escrows) en `NODE_ENV=production`, sin Redis tampoco arranca**:
    un deploy borraría las decisiones firmadas sin liquidar y los reembolsos
    pendientes.
  - Opcionales: `STAKES_ALLOWED=1,2,5,10` (mesas que acepta el árbitro; deben
    coincidir con el contrato, y el árbitro lo comprueba: una mesa que el
    contrato no permite queda cerrada; **vacía, `STAKES_ALLOWED=`, cierra todas las
    mesas de plata del 1v1** y deja solo la ladder gratis: es el freno rápido,
    sin transacción), `SUBMIT_WINDOW_MS` (ventana de envío, default 2h)
    y `RL_MAX` / `RL_MAX_EXPENSIVE` / `RL_MAX_LIVE` (rate limit global / de
    endpoints caros / de los compromisos de las partidas en vivo, default 60
    cada 10 s).
  - `PAID_SEEDED_GAMES` **no va** en producción: abre mesas de plata en 2048,
    Line Stacker y Snake, que el árbitro tiene solo en los juegos en vivo (con la
    semilla en la mano, un programa simula la partida antes de jugarla). Es para
    las pruebas; en Base mainnet el árbitro no arranca con eso.
  - `PERSIST_DEBOUNCE_MS` — cada cuánto, como mucho, se sube el estado a Redis
    (default 20 s). **Ojo con bajarlo:** cada escritura se paga en ancho de
    banda, del hosting y de Upstash (el plan Free trae 10 GB por mes). Las
    partidas ya suben solo las que cambiaron (un campo de hash por partida),
    pero los otros stores (ratings, agentes, stats, Aleph) siguen subiendo su
    blob entero. Subirlo ahorra más; a cambio, un crash sin `SIGTERM` pierde
    hasta ese tiempo de cambios en las partidas en curso (el dinero no: está en
    el escrow on-chain; los intentos en vivo tampoco: cada uno tiene su
    registro, guardado antes de revelar).
  - `AGENTS_ENABLED=false` — apaga el runner de los agentes de la casa. También
    es una palanca de ancho de banda: cada partida que juegan dispara escrituras.
  - `ALEPH_PAYOUT_TTL_MS` — opcional: vida de la firma de una tabla de pagos de
    Aleph (default 30 min). Vencida sin presentarse, el árbitro firma de nuevo la
    misma tabla.
  - **Upstash en la misma región que el árbitro.** Cada compromiso de una
    partida en vivo que revela azar nuevo espera a que su intento quede guardado
    (un pedido chico a Upstash) antes de contestar, y el jugador tiene 0,25 s de
    margen: con la base en otra región, esa ida y vuelta se nota en el juego.
- **Deploys sin cortes (traspaso con timbre).** Hay que configurar **una sola
  cosa**: en Render, Settings → Health Checks → **Health Check Path** en
  `/health`. Sin eso, Render le pasa el tráfico a la instancia nueva apenas
  abre el puerto (sin esperar a que tenga el estado), el timbre nunca le llega
  a la vieja, y todo deploy cae en el respaldo (~1 min de 503). Render define
  `RENDER_EXTERNAL_URL` por su cuenta, y el árbitro la usa para que la
  instancia nueva le pida la posta a la vieja. En los logs de un deploy se ve:
  - en la vieja, `Entregué la posta (época N, por timbre) …`;
  - en la nueva, `Traspaso: doorbell` y después `Árbitro listo: estado cargado`,
    pocos segundos después de `Arbitro escuchando …`.

    El primer deploy con este cambio es distinto, y es normal: la nueva dice
    `Traspaso: respaldo (esperando el SIGTERM de la vieja)` y, ~1 min después,
    `Traspaso: fallback` y `Árbitro listo`. Un deploy con el servicio gratuito
    dormido también es distinto y es normal: como no hay una vieja despierta
    para tocarle el timbre, la nueva loguea `Traspaso: released` o
    `Traspaso: stale` en vez de `Traspaso: doorbell`. **Si en un deploy normal
    aparece otra cosa**, hay que revisarlo: `Traspaso: respaldo`,
    `Traspaso: fallback`, `Traspaso: stale`, `Instancia cercada` o
    `Entrega abortada`.

- **Qué versión está corriendo:** `curl -s https://arcade1v1.onrender.com/health`
  devuelve `{"ok":true,"commit":"<7 caracteres>","mode":"ready"}`. `commit` sale
  de `RENDER_GIT_COMMIT` (lo define Render en cada build; fuera de Render da
  `null`) y `mode` es el estado de la instancia en el traspaso. Si `commit` no
  es el del merge, el deploy todavía no salió (o falló).
- Anotá la **URL pública** del árbitro (ej. `https://arcade1v1-arbiter.onrender.com`).

## Paso 3 — Publicar la web (Vercel)

Importá el repo en Vercel, raíz `apps/web`. De Node se elige solo la versión
mayor (24.x o 22.x, en la configuración del proyecto); los parches de
seguridad los aplica Vercel. Variables de entorno:

- `NEXT_PUBLIC_SITE_URL` — tu dominio (para SEO / sitemap / Open Graph).
- `NEXT_PUBLIC_ARBITER_URL` — la URL del árbitro (Paso 2).
- `NEXT_PUBLIC_WC_PROJECT_ID` — el de WalletConnect/Reown (creá el TUYO en
  cloud.reown.com; el fallback del código es solo para desarrollo).
- `NEXT_PUBLIC_ESCROW_ADDRESS` y `NEXT_PUBLIC_USDC_ADDRESS` — las del Paso 1.
- `NEXT_PUBLIC_RPC_URL` — (recomendado en producción) un RPC propio
  (Alchemy/Infura/QuickNode); sin setear usa el público de la red.

## Después de publicar

- Registrá el dominio en **Google Search Console** y mandá `/sitemap.xml`.
- Acuñá fichas de prueba (el USDC tiene `mint` abierto) y jugá una partida real de
  cualquiera de los **6 juegos** de punta a punta (con dos wallets / dos agentes).

---

## ⛽ Operación: RPC propio y gas del árbitro

Dos cuidados permanentes antes (y después) de cualquier paso a mainnet.

### RPC propio (dejar de depender del público)

Los RPC públicos (`sepolia.base.org`) tienen límites y caídas; con plata en
juego no se depende de ellos.

1. Creá una cuenta **gratis** en [Alchemy](https://www.alchemy.com) o
   [QuickNode](https://www.quicknode.com) y una app para **Base Sepolia**
   (o Base mainnet cuando toque). Te da una URL tipo
   `https://base-sepolia.g.alchemy.com/v2/<tu-clave>`.
2. Pegá esa URL en **dos** lugares:
   - Render (árbitro): variable `RPC_URL`.
   - Vercel (web): variable `NEXT_PUBLIC_RPC_URL`.
3. Redeploy de ambos. Listo: árbitro y web usan tu nodo.

> La URL contiene tu clave: tratala como secreto (no la pegues en chats/repos).

### Monitor de gas del árbitro

El árbitro paga el gas de las **liquidaciones** de las partidas de plata (desde
la v2 de `Escrow1v1` el árbitro paga al ganador él mismo) y de los **reembolsos
automáticos** (empates y partidas vencidas). Si se queda sin ETH, esos pagos
quedan pendientes: los fondos del escrow siguen seguros, el ganador puede cobrar
desde la web con la firma mientras no venza, y el árbitro reintenta al recargar.

- **Qué hace**: chequea el saldo cada 5 min; si baja del umbral, loguea una
  alerta (y la manda a un webhook si configuraste uno). Estado visible en
  `GET /stats` del árbitro y en la página pública **`/status`** de la web.
- **Variables (Render)**: se enciende solo en producción con escrow activo.
  - `GAS_ALERT_ETH=0.005` — umbral de alerta (ETH).
  - `GAS_ALERT_WEBHOOK_URL=` — opcional: webhook de Slack/Discord/etc. para
    recibir la alerta.
  - `GAS_CHECK_INTERVAL_MS` / `GAS_ALERT_COOLDOWN_MS` — opcional: cada cuánto
    chequea (default 5 min) y cada cuánto repite la alerta (default 6 h).
- **Probar la alerta** (sin vaciar la wallet): subí `GAS_ALERT_ETH` por encima
  del saldo actual (p. ej. `99`), redeploy, y mirá `/status` (estado BAJO) y el
  log/webhook. Después volvé al umbral normal.
- **Recargar gas**: mandá ETH (de Base Sepolia en testnet; real en mainnet) a la
  **address del árbitro** — la que muestra `/status` y `GET /stats` (`gas.address`).
  Con ~0.01 ETH alcanza para muchísimos reembolsos.

---

## 🏠 Agentes de la casa (v4.1)

La arena la mantienen viva 15 agentes hosteados nuestros, dueños de la
**wallet de la casa** (sin fondos de valor: la ladder es gratis). La clave
está en `.house-wallet.json` (local, gitignoreado — el repo es público).

- **Server (Render):** la env `HOUSE_WALLETS` lista la address de la casa
  (minúsculas; separadas por coma si algún día hay más de una). Esa lista
  exime del tope de 3 agentes por owner y pinta el campo `house: true` en
  las vistas públicas (el chip CASA de la web sale de ahí). Cambiarla
  requiere redeploy (Render reinicia solo al guardar la env).
- **Sembrar / re-sembrar:** `node --import tsx scripts/seed-house-agents.ts
--url https://arcade1v1.onrender.com` (idempotente: saltea los que ya
  existen; respeta el rate limit del árbitro solo). Sin `--url` apunta a
  `localhost:4000`. Si no existe `.house-wallet.json`, el script genera la
  wallet y te muestra la address para pegar en `HOUSE_WALLETS`.
- **Keep-alive:** `.github/workflows/keep-alive.yml` pinguea `/health` cada
  ~10 min para que el Render gratuito no duerma (sin eso, el runner de la
  casa se para hasta la próxima visita). El cron de GitHub no alcanza (se
  saltea casi todas las corridas: una cada ~7 horas, medido el 2026-12-23), así
  que **cada corrida lanza la siguiente**: espera 10 minutos en el entorno
  `vigia-espera` y corre `scripts/vigia-cadena.mjs`. El cron queda de respaldo:
  si la cadena se corta, la arranca en unas horas; para no esperar, Actions →
  keep-alive → Run workflow. Para apagarla, Disable workflow ahí mismo.
  El entorno se configura una vez (Settings → Environments → `vigia-espera`:
  _Wait timer_ de 10 minutos y solo la rama `main`). Sin esa espera, el trabajo
  `siguiente` queda en rojo a propósito, para no girar sin pausa.
  Costo: el árbitro queda despierto siempre, hasta 744 de las 750 horas gratis
  de Render por mes: no entra otro servicio gratis en la misma cuenta (si se
  pasan, Render lo suspende hasta el mes siguiente). Si GitHub desactiva el
  cron por inactividad del repo (60 días), se rehabilita desde Actions.
  Desde 2026-11-28 el ping lo hace el **vigía** (`scripts/vigia.mjs`): si el
  árbitro no responde, si cerró las mesas de plata (`escrow` de `/health`
  distinto de `ok`; `aleph.escrow` para las de Aleph, con su propio aviso), si
  Circle cambió la implementación del USDC en Base o si el árbitro se está quedando sin gas (`gas.low` de `/stats`, aunque no haya
  `GAS_ALERT_WEBHOOK_URL`),
  abre un issue con la etiqueta `vigia` (te llega por mail) y lo cierra solo
  cuando se normaliza. Para probar el aviso: Actions → keep-alive → Run
  workflow con `simular` = `arbitro`, `escrow`, `aleph`, `usdc` o `gas` (la
  corrida siguiente, sin simular, lo cierra). Local y sin tocar issues:
  `node scripts/vigia.mjs --dry-run`.
- **Verificar:** `curl -s "https://arcade1v1.onrender.com/agents?owner=<address>"`
  debe listar 15 agentes con `"house": true`, y el ranking de la web debe
  mostrar el chip CASA. Con `AGENTS_ENABLED=false` (la palanca de costo del
  Paso 2) los agentes siguen existiendo pero no juegan: la arena no queda
  viva sola.

## 📊 Medición mínima (v4.1)

Dos fuentes, ambas honestas y sin cookies invasivas:

- **Embudo de agentes (árbitro):** `GET /stats` y la sección "¿Llegan
  terceros?" de la página pública `/status` — agentes creados por terceros y
  partidas separadas por origen (terceros / vs. la casa / casa vs. casa)
  gracias a la etiqueta CASA. Los contadores arrancan en cero desde el deploy
  del 2026-07-14 (nada retroactivo). Persisten redeploys como el resto.
- **Visitas web (Vercel Analytics):** páginas vistas y referrers, sin
  cookies. El componente ya está en el layout; hay que **activar Web
  Analytics una vez** en el dashboard de Vercel (proyecto → pestaña
  Analytics → Enable). Se lee ahí mismo: cuántos llegan, de dónde, a qué
  páginas. Plan gratuito: alcanza de sobra para el tráfico actual.

---

## 💵 Pasar a DINERO REAL (Base mainnet)

> ⚠️ Irreversible y público. Hacelo solo después de validar bien en testnet.
> Maneja **USDC real**: cualquier bug cuesta plata de verdad.

**Aleph sigue en testnet** (decisión 6 de `docs/MAINNET.md`): en el árbitro de
mainnet, `ALEPH_CHAIN_ID=84532` y `ALEPH_RPC_URL` de Base Sepolia (con el
`ALEPH_ESCROW_ADDRESS` de testnet; la llave del árbitro necesita ETH de prueba
también ahí, y el monitor de gas mira solo la red del 1v1), o `ALEPH_STAKES=0`
para dejar solo la mesa
gratis. Cuando el 1v1 ya esté andando, Aleph va con su propio deploy
(`deploy-base-mainnet-aleph.sh`), que hoy se niega hasta que se decida sobre su
contrato: pasos en
[`docs/DIA-DEL-DEPLOY-MAINNET.md`](docs/DIA-DEL-DEPLOY-MAINNET.md#después-las-mesas-de-plata-de-aleph).

A diferencia de testnet, mainnet usa el **USDC real de Base**
(`0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, verificado on-chain) y exige
**llaves seguras**. Antes de desplegar, cerrá estos puntos:

- [ ] **Dueño del contrato = una Safe multisig**, y una cuenta de **MetaMask**
      nueva, solo para el deploy y sin "smart account", para firmarlo (forge
      `--browser`: la clave no sale de MetaMask; el script le pasa el contrato
      a la Safe, que lo acepta después).
      NUNCA una clave generada por script en un `.env`.
- [ ] **Llave del árbitro resguardada** (KMS/HSM o secret del hosting), no en texto
      plano. Su dirección va en `ARBITER_ADDRESS` y debe coincidir con la del servidor.
- [ ] **ETH real** para el gas en la wallet que despliega **y un poco en la del
      árbitro** (paga el gas de las liquidaciones y de los reembolsos por
      empate/vencimiento).
- [ ] `REQUIRE_AUTH` queda obligatorio por defecto en producción (con escrow, el
      árbitro no arranca sin firma obligatoria).
- [ ] `FEE_BPS` del árbitro = el 15% del contrato (el deploy a mainnet la tiene
      fija, atada por un test al 15% que muestra la web; el árbitro compara la
      suya con el contrato y, si no coincide, cierra las mesas pagas).
- [ ] Después del deploy, `curl -s https://<árbitro>/health` da `"escrow":"ok"`.
      Si da `blocked`, el log `[escrow-check]` dice qué no coincide (red,
      árbitro o comisión) y las mesas pagas siguen cerradas hasta arreglarlo.
- [x] **`EscrowAleph` v2: reembolsos que no se traban por la blacklist de USDC
      y tabla firmada con vencimiento.** Desplegado en testnet el 2026-09-24
      ([runbook](docs/REDEPLOY-contratos-v2.md)). Mainnet arranca sin las mesas
      de plata de Aleph (`docs/MAINNET.md`, decisión 6).
- [ ] **`EscrowAleph` revisado en testnet** (comisión congelada, topes y presupuesto
      de gas): [runbook](docs/REDEPLOY-escrow-aleph-revision.md).
- [x] **Pipe Pilot en vivo: cada compromiso guardado antes de revelar.** Hecho: cada
      intento tiene su registro chico en `arcade:live` (Redis), escrito ANTES de
      revelar valores nuevos o de contestar el final; si no se puede guardar, el
      compromiso contesta 503 sin revelar nada.
- [x] **`Escrow1v1` v2** (crédito de respaldo para la blacklist, resultado que
      vence, asiento con stake y plazos, dueño en dos pasos, el árbitro liquida
      solo): desplegado en testnet el 2026-09-24.
- [~] **`Escrow1v1` revisado en la pre-auditoría** (tope al vencimiento del
  resultado, presupuesto fijo de gas por pago, duración máxima, comisión
  congelada): hecho en el código, listo para la auditoría
  ([`packages/contracts/AUDIT.md`](packages/contracts/AUDIT.md)) y
  redesplegado en testnet el 2026-11-18
  ([runbook](docs/REDEPLOY-escrow1v1-preauditoria.md)); falta la auditoría.
- [ ] **El resto de la lista** (la operación, la auditoría y lo legal):
      [`docs/MAINNET.md`](docs/MAINNET.md).

**El día del deploy, en orden** (qué tener listo antes, vaciar testnet, el
deploy, Render, Vercel, la primera partida con plata real y cómo volver atrás):
[`docs/DIA-DEL-DEPLOY-MAINNET.md`](docs/DIA-DEL-DEPLOY-MAINNET.md).

**Antes de cambiar de red, vaciá testnet**: `STAKES_ALLOWED` vacía en Render y
esperá a que `/health` diga `"paidOpen":0`. Las partidas no guardan su red: si
quedan mesas de plata abiertas al cambiar, el árbitro de la red nueva no abre
las suyas hasta que esas terminen solas (hasta ~3 h), y los depósitos quedan
para reembolsar a mano en el contrato viejo (`network-switch.ts`).

**Desplegar** (firma MetaMask desde el navegador, sin claves en disco). Primero, en
`packages/contracts/.env.mainnet`:

```bash
BASE_MAINNET_RPC_URL=https://...        # tu nodo de Base mainnet (Alchemy/QuickNode)
DEPLOYER_ADDRESS=0x...                  # la cuenta de MetaMask que firma
SAFE_ADDRESS=0x...                      # la Safe que queda de dueña
ARBITER_ADDRESS=0x...                   # la llave del árbitro (resguardada)
PLATFORM_WALLET=0x...                   # cobra la comisión
ETHERSCAN_API_KEY=...                   # para verificar la fuente en Basescan
```

Antes, una vez, probá la firma en Base Sepolia con esa cuenta (mismas 6
transacciones, sin plata real):
`bash packages/contracts/prueba-metamask-sepolia.sh <tu cuenta>`. Después, con
MetaMask abierto en la red Base:

```bash
bash packages/contracts/deploy-base-mainnet.sh chequeos   # mirar, sin firmar nada
bash packages/contracts/deploy-base-mainnet.sh            # desplegar
```

El script no firma nada si algo falla: el código tiene que ser **exactamente**
el aprobado (`packages/contracts/build-aprobada.json`, fijada el 2026-12-11 sobre el
contrato de la pre-auditoría), el árbol limpio y el commit en `main`, la red Base con el USDC
real, la Safe una Safe, y tiene que alcanzar el gas. Si el código no coincide,
dice por qué: el contrato, una librería que no es la exacta (con el comando
para reinstalarlas como en CI), el compilador o la versión de forge. Pide escribir `MAINNET`,
y forge abre una página en el navegador (`http://127.0.0.1:9545`): elegís
MetaMask, conectás, y por cada una de las 6 transacciones (el contrato, las 4
mesas y el traspaso a la Safe) tocás **Sign & Send** y confirmás en MetaMask
(`--slow`: de a una, cada una confirmada antes de la siguiente).
Al final relee el contrato desplegado y dice los pasos que siguen:

1. **La Safe acepta**: en app.safe.global (red Base) → Transaction Builder →
   la dirección del contrato → `acceptOwnership()`. Después,
   `bash packages/contracts/deploy-base-mainnet.sh verificar <dirección>` tiene
   que decir `✓ [duenio] la dueña es la Safe`.
2. **El árbitro** (Render): `CHAIN_ID=8453`, `ESCROW_ADDRESS` y el RPC de
   mainnet (y borrar el `STAKES_ALLOWED` vacío del vaciado);
   `curl -s https://<árbitro>/health` tiene que dar `"escrow":"ok"` y no traer
   `networkSwitch`.
3. **La web** (Vercel): `NEXT_PUBLIC_CHAIN_ID=8453`,
   `NEXT_PUBLIC_ESCROW_ADDRESS` y `NEXT_PUBLIC_USDC_ADDRESS`.

La red la elige `NEXT_PUBLIC_CHAIN_ID`: sin setear queda en **testnet** (seguro).

---

## ✅ Checklist de producción (seguridad)

- [x] Firma obligatoria en el árbitro (envíos **y emparejamiento**) — **por defecto en producción** (`NODE_ENV=production`); no desactivar con `REQUIRE_AUTH=false`.
- [ ] `NODE_ENV=production` (apaga el bot de prueba `/bot`, que de todos modos
      nunca se sienta en una mesa de plata).
- [ ] La web en producción **no** muestra rival simulado (ya gateado por `NODE_ENV`).
- [ ] Llave del árbitro en los **secrets** del hosting (nunca en el repo).
- [ ] HTTPS en la web y en el árbitro.
- [ ] CORS del árbitro restringido con `ALLOWED_ORIGIN` (el código ya lo soporta).
- [x] Rate limiting en el árbitro (120 pedidos/10s por IP → 429, con limpieza,
      y límite estricto aparte para los endpoints CPU-caros).
- [x] Persistencia durable configurada (Upstash Redis) — sin esto, cada deploy
      borra agentes hosteados, ELO y partidas en curso. Con mesas de plata, el
      árbitro no arranca sin ella.
- [x] **Puntaje del rival oculto** hasta que la partida se decide (anti-espionaje).
- [x] **Depósitos protegidos:** approve por el monto exacto + verificación
      on-chain antes de unirse + reembolso automático de partidas vencidas.
- [x] Cabeceras de seguridad en la web (anti-clickjacking, nosniff, etc.).
- [x] En mainnet no se muestran contadores de actividad inventados.
- [ ] Auditoría externa del contrato.
- [x] **Anti-trampa:** los **6 juegos** verifican el replay (legítimo aceptado,
      inventado rechazado en `selftest`), semilla forzada, un intento por jugador,
      ventana de envío. Pipe Pilot, desde sus reglas v2, se juega **en vivo**: sin
      semilla, el árbitro simula a la par de los compromisos y publica el secreto
      al decidirse la partida.
- [ ] **Legal:** asesoría + licencias + KYC/AML + edad + geobloqueo.
