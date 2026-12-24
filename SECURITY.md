# Repaso de seguridad — Arcade1v1 (Fase 6)

Fecha: 2026-06-21 (1ª ronda) · 2026-06-26 (2ª ronda) · 2026-07-02 (3ª ronda —
preparación mainnet, ver abajo) · 2026-10-02 (pre-auditoría de `Escrow1v1`) ·
Estado actualizado: **3.24.0 en testnet**, 2026-12-23 (no opera con dinero real).

> Nota de mantenimiento (2026-07-11): los hallazgos y la verificación de la
> tercera ronda siguen fechados el 2026-07-02. Este documento ya refleja las
> entregas posteriores de producto cuando afectan su estado operativo; no
> afirma direcciones, claves ni un despliegue público porque viven fuera de Git.
>
> Nota de mantenimiento (2026-07-14): la 3.0.1 sumó tres arreglos en la
> superficie de **acciones firmadas** (deploy/pausa/borrado de agentes, editar
> perfil): clasificación correcta de fallos de firma (`apps/web/app/lib/errors.ts`,
> con tests) para no mostrar "no pudimos conectar con el servidor" cuando en
> realidad el árbitro rechazó el pedido con un motivo real; aviso proactivo del
> tope de 3 agentes por wallet antes de intentar la acción; y `useEnsureChain`
> (`apps/web/app/lib/wallet.tsx`), que pide cambiar de red **antes** de firmar en
> vez de fallar con el error críptico de wagmi "Chain not configured". Son
> mejoras de confiabilidad y claridad de la UX de firma — no cierran ningún
> hallazgo de los listados abajo (ninguno trataba mensajes de error engañosos
> ni el cambio de red como vulnerabilidad); el modelo de amenazas y los
> hallazgos de esta ronda siguen vigentes sin cambios.
>
> Nota de mantenimiento (2026-08-09): **el contrato SÍ cambió desde esta ronda.**
> La cuarta ronda (2026-07-15) publicó **v3.3.1** y **v3.4.0**; esta última
> **cambió `Escrow1v1` y su redeploy ya se ejecutó y verificó** en Base Sepolia
> — escrow `0xF6B4bd37d4571B23a707A3C128fcA1a4714BeecB`. Agregó el **asiento
> firmado por el árbitro** (`Seat(matchId,player)`, que `open`/`join` exigen: ata
> al rival sin gasto de gas del árbitro) y la **gracia de 30 minutos** antes de
> `refundExpired` (`REFUND_GRACE = 1800`), que cierra el front-run del perdedor.
> Donde este documento diga "contrato sin cambios a propósito", leer: sin cambios
> **hasta v3.3.1**.
>
> Una **quinta ronda (2026-08-09)** volvió a auditar todo el repo. Lo que sigue
> abierto y no está listado abajo, por orden de gravedad: (1) los verificadores
> de replay no acotan las acciones por tick — una partida entera de Line Stacker entra
> en `ticks: 1`; (2) la semilla se entrega antes de que exista rival y el replay
> no lleva reloj real, así que se puede optimizar la corrida offline; (3) el
> asiento firmado ata _quién_ entra pero no _con qué condiciones_ (stake y
> plazos los elige quien abre); (4) el árbitro nunca lee el escrow, así que
> empareja y firma sin saber si alguien depositó.
>
> Nota de mantenimiento (2026-09-23, versión 3.8.0): de esa lista de la quinta
> ronda, el punto (1) se cerró en la 3.6.0 (topes de acciones por tick, medidos
> sobre la estrategia oficial). El punto (2) está **cerrado para Pipe Pilot,
> Carrera y Alien Waves**: Pipe Pilot desde sus reglas v2, Carrera desde sus
> reglas v3 y Alien Waves desde sus reglas v2 se juegan en vivo, sin semilla; el azar sale de un secreto
> de 32 bytes que el árbitro revela de a poco mientras el jugador compromete sus
> aleteos, y se publica al decidirse la partida para re-verificarla
> (`liveSecretHash`, `verifyFlappyLive`, `verifyRacingLive`,
> `verifyInvadersLive`). Los otros tres juegos (2048, Line Stacker y Snake) siguen
> entregando la semilla por adelantado. Límite conocido del modo en vivo: los
> compromisos se guardan con el resto de las partidas cada 20 s, así que una
> caída dura a mitad de un intento lo rebobina hasta 20 s; guardar cada intento
> en su propia clave, escrita antes de revelar valores nuevos, va antes de
> mainnet (`DEPLOY.md`). En Aleph, las reglas v2 sacan el azar de la sala del
> SHA-256 del secreto entero en vez de 32 bits (auditoría en
> `docs/auditorias/2026-09-18-aleph-azar-32-bits.md`), y la mesa de 2 USDC de
> testnet está prendida en producción (ver la sección de Aleph abajo).
>
> Nota de mantenimiento (2026-09-24, sin publicar): **la lista completa de lo
> que falta para mainnet vive ahora en [`docs/MAINNET.md`](docs/MAINNET.md)**,
> con quién lo hace y en qué orden. En esta tanda se cerraron en el código:
> `EscrowAleph` v2 y `Escrow1v1` v2 (un pago que el USDC rechaza queda
> acreditado en vez de trabar la partida, el resultado o la tabla firmada vence,
> el asiento del 1v1 ata el stake y los plazos —el punto (3) de la quinta
> ronda—, dueño en dos pasos, y una mesa deshabilitada frena también los
> depósitos que completan una partida), el árbitro que guarda la decisión antes
> de mostrar la firma y liquida él mismo el 1v1, y el registro durable de cada
> intento en vivo, escrito antes de revelar: una caída dura ya no rebobina un
> intento de Pipe Pilot. Falta el redespliegue de los dos contratos en testnet
> ([`docs/REDEPLOY-contratos-v2.md`](docs/REDEPLOY-contratos-v2.md)).
> (Ejecutado el 2026-09-24.)
>
> Nota de mantenimiento (2026-10-02, sin publicar): **pre-auditoría de
> `Escrow1v1`**, para mandarlo a la auditoría externa con el código final.
> Invariantes con fuzzer, mutación, pruebas contra el USDC real en una copia de
> Base, Slither, Aderyn y revisiones adversariales con prueba de concepto. Ningún
> hallazgo permitía robar ni trabar plata para siempre. Entraron seis cambios al
> contrato: tope al vencimiento del resultado, presupuesto fijo de gas por pago
> (la guarda de 1/63 no valía detrás del proxy del USDC), duración máxima de una
> partida, comisión congelada al abrir, chequeos de la wallet de la plataforma e
> higiene de auditoría. Los mensajes firmados no cambiaron. En el árbitro y la
> web aparecieron nueve puntos más (W1 a W9 en
> [`docs/MAINNET.md`](docs/MAINNET.md): W7 en la tanda 2, el resto en la 3); el primero, que no pueda arrancar con
> plata real sin exigir firmas. Informe:
> [`docs/auditorias/2026-10-02-preauditoria-escrow1v1.md`](docs/auditorias/2026-10-02-preauditoria-escrow1v1.md);
> paquete para el auditor:
> [`packages/contracts/AUDIT.md`](packages/contracts/AUDIT.md). Falta el
> redespliegue del `Escrow1v1` revisado en testnet
> ([runbook](docs/REDEPLOY-escrow1v1-preauditoria.md)).

---

## Actualización 2026-07-02 — tercera ronda (auditoría completa pre-mainnet)

Pasada completa sobre contrato, árbitro, web, MCP y SDKs. Resuelto en esta ronda:

### 🔴 CRÍTICO — RESUELTO: el rival podía **espiar tu puntaje antes de jugar**

`GET /match/:id` devolvía los `scores` de la partida a cualquiera, **también
antes del cierre**. El segundo jugador consultaba el puntaje del primero y jugaba
sabiendo EXACTAMENTE cuánto superar (o directamente no depositaba/jugaba si no le
convenía) → ventaja desleal decisiva con plata en juego. **Arreglo:** hasta que la
partida se decide, cada jugador ve **solo su propio puntaje** (nuevo campo
`rivalSubmitted` avisa que el rival ya jugó, sin revelar cuánto); el detalle
completo aparece recién al liquidar. Cubierto en `selftest`.

### 🟠 Altos — RESUELTOS

- **Emparejar sin autenticación.** Cualquiera podía encolar direcciones AJENAS
  (suplantación) o llenar la cola de rivales fantasma que nunca depositan (el
  rival real deposita, espera y pierde tiempo y gas). **Arreglo:** `/matchmake`
  ahora exige (en producción, mismo criterio `REQUIRE_AUTH` que el envío de
  puntaje) una **firma de la wallet** sobre `matchmakeAuthMessage(game, stake,
address, ts)` con ventana anti-replay de 10 min. Web, agent-sdk y MCP ya firman
  solos. Cubierto en `selftest` (válida sí / ajena no / vencida no).
- **`approve` infinito en la web.** El flujo de depósito aprobaba `maxUint256`
  hacia el escrow: un bug del contrato podía drenar **todo** el USDC de la wallet.
  **Arreglo:** se aprueba el monto **exacto** de la apuesta, cada vez.
- **`join` a ciegas.** P2 depositaba sin verificar la partida on-chain. Un P1
  malicioso podía abrirla por su cuenta con `playDeadline` lejano (años) y dejar
  el depósito de P2 **atrapado** hasta entonces. **Arreglo:** antes de unirse, la
  web lee la partida del contrato y verifica estado/monto/plazos normales; ante
  cualquier anomalía **no deposita**. Defensa extra: el **barrendero** del árbitro
  (abajo) cancela on-chain las partidas emparejadas sin resultado (reembolso).
- **Partidas eternas en memoria/disco.** Las partidas nunca se purgaban (fuga de
  memoria) y una emparejada sin resultado quedaba colgada para siempre.
  **Arreglo:** barrendero cada 60s — waiters vencidos se descartan, terminadas
  viejas se purgan, y una emparejada sin resultado al vencer la **ventana de
  envío** (2h, `SUBMIT_WINDOW_MS`) se marca expirada y se **cancela on-chain**
  (reembolso a ambos). Además los envíos tardíos o a partidas ya decididas se
  rechazan. Cubierto en `selftest`.

### 🟡 Medios/bajos — RESUELTOS

- **Mesas sin validar** en el árbitro (NaN/negativos/montos arbitrarios creaban
  colas basura persistidas): ahora solo se aceptan las mesas permitidas
  (`STAKES_ALLOWED`, default 1/2/5/10 — las del contrato). Cubierto en `selftest`.
- **Direcciones sensibles a mayúsculas:** `0xAbC…` y `0xabc…` eran dos jugadores
  distintos (doble ELO, errores de reenvío). Ahora se normalizan a minúsculas.
- **Semilla con `Math.random`** (predecible): ahora `crypto.randomInt` (CSPRNG).
- **Rate-limit con fuga de memoria** (una entrada por IP para siempre): limpieza
  periódica. **Persistencia** que escribía TODO el archivo por request (bloqueo
  del event loop): ahora con debounce + flush en el apagado (SIGTERM).
- **Empates quemaban gas** si la partida no era cancelable on-chain: el árbitro
  ahora **simula** `cancelMatch` antes de mandar la transacción.
- **Config de producción:** la guarda ahora también exige `RPC_URL` (sin nodo no
  hay reembolso automático de empates/vencidas). Cubierto en `selftest`.
- **Web:** cabeceras de seguridad (anti-clickjacking `frame-ancestors 'none'`,
  `nosniff`, `Referrer-Policy`, `Permissions-Policy`); el botón "vs Bot" ya no
  aparece en producción; los **contadores sintéticos** de actividad ("N jugadores
  en línea/esperando" — datos de demo) **no se muestran en mainnet** (inventar
  actividad a gente que apuesta es engañarla); RPC propio configurable
  (`NEXT_PUBLIC_RPC_URL`) para no depender del público en producción.

### Verificación de esta ronda

`npm run check` completo (tipos web+server, lint, formato, 36 tests, selftest con
los casos nuevos) + `forge test` 9/9 + `check-integration.sh` (digest EIP-712) +
`check-payment-e2e.sh` (pago y empate reales en cadena local con el árbitro
modificado) + `next build` de producción. Todo en verde.

### Sigue pendiente (sin cambios en esta ronda)

- **Contrato sin cambios a propósito** en esta ronda (decisión sostenida en su
  momento: no tocar Solidity sin auditoría humana). Se levantó en **v3.4.0**, ya
  desplegada — ver la nota de mantenimiento del 2026-08-09 arriba. La
  **auditoría externa profesional** sigue pendiente.
- **Llave del árbitro** en KMS/HSM y **owner multisig/hardware** — operacional.
- **Lo legal** (licencias/KYC/edad/geobloqueo) — decisión del dueño del proyecto.
- **Escala horizontal:** desde v2.1 el árbitro puede persistir en Redis externo
  (el fallback local sigue siendo válido para una sola instancia). En producción
  debe configurarse Redis; coordinar colas y rate-limit entre múltiples
  instancias sigue siendo un trabajo operativo pendiente.

Este documento es el resultado de revisar el **contrato** (`packages/contracts`),
el **backend árbitro** (`apps/server`) y la **arquitectura** completa. La idea es
ser honestos sobre lo que falta **antes de pensar en dinero real**.

---

## Actualización 2026-06-26 — segunda ronda (preparación mainnet)

Nueva pasada de revisión enfocada en el flujo de dinero. Resumen de lo encontrado
y resuelto en esta ronda (detalle en cada hallazgo más abajo):

### 🔴 CRÍTICO — RESUELTO: replay con **semilla ajena**

El árbitro re-jugaba el replay usando la semilla **que mandaba el cliente**, sin
compararla con la semilla real de la partida. Un jugador podía **ignorar la semilla
justa, probar muchas semillas offline y mandar una favorable** (con un puntaje alto
que "coincidía" al re-jugar esa misma semilla) → **ganaba con dinero real de forma
desleal**, y afectaba a los 6 juegos. **Arreglo:** `submitScore` ahora exige
`replay.seed === match.seed` y **fuerza la semilla real al re-jugar** (el árbitro
manda sobre el azar, nunca el cliente). Cubierto en `selftest` ("replay con semilla
ajena RECHAZADO").

### 🟠 Altos/medios — RESUELTOS

- **Un intento por jugador.** El puntaje se **congela en el primer envío válido**.
  Antes, el primero en enviar podía reintentar hasta sacar su mejor marca (ventaja
  desleal sobre el rival, que al enviar cierra la partida). Cubierto en `selftest`.
- **Guarda de configuración de producción** (`apps/server/src/config-guard.ts`). En
  producción **con escrow activo**, el servidor **no arranca** si falta `CHAIN_ID`,
  `ARBITER_PRIVATE_KEY` o `ALLOWED_ORIGIN`. Sin esto, `CHAIN_ID` caía por defecto en
  testnet (84532) y **las firmas del árbitro no servían para cobrar en mainnet**.
  Cubierto en `selftest`.
- **Anti-DoS de replay.** Re-jugar es O(ticks)/O(eventos): un replay chiquito con
  `ticks: 1e9` (que entra en el límite de 256 kb) obligaba a iterar mil millones de
  veces. Ahora se topa `ticks`/eventos **antes** de re-jugar (`replayTooLong`).
  Cubierto en `selftest`.
- **`trust proxy`.** `req.ip` usa `X-Forwarded-For` detrás de un reverse proxy, así
  el rate-limit no agrupa a todos los clientes bajo la IP del proxy.

### Pendientes de esta ronda (decisión de auditoría / operacional)

No se tocaron a propósito; cambiar el **contrato** (dinero real) sin auditoría
humana ni tests locales de Foundry sería un riesgo mayor que el que resuelven:

- **Pausa de emergencia acotada** en el contrato. Si se agrega, debe **pausar solo
  las ENTRADAS** (`open`/`join`) y **nunca las SALIDAS** (`settle`, `refund*`), para
  poder frenar nuevos depósitos sin atrapar fondos ya custodiados. Decidir e
  implementar **dentro de la auditoría humana** (con sus tests). _Actualización
  2026-09-24:_ resuelto en la v2 sin una pausa aparte: una mesa deshabilitada
  (`setAllowedStake(x, false)`) ya no acepta `open` **ni** `join`, y las salidas
  no la miran (ver el hallazgo 14).
- **Timelock / multisig del owner** y **resguardo de la llave del árbitro**
  (KMS/HSM o firma múltiple). Son medidas **operacionales/de despliegue**, no código
  de este repo. Ver hallazgos 7 y 13.

---

## Aleph (formato multi-agente) — qué garantiza hoy

Aleph tiene dos mesas, las dos prendidas en producción (testnet): la gratis
(sin USDC ni contrato: su superficie de riesgo es la del árbitro) y la de
**2 USDC de testnet**, custodiada por `EscrowAleph.sol`, un contrato aparte del
1v1, desplegado en Base Sepolia (smoke con 4 wallets pasado:
`scripts/aleph-money-smoke.mjs`). Lo que el contrato garantiza
aunque la llave del árbitro se filtre: la tabla de pagos solo puede pagar a los
asientos de ESA sala, en su orden, y la plataforma nunca cobra más que la
comisión más el polvo del redondeo (menos de N micro-USDC); una llave robada
puede repartir mal entre los que jugaban, no sacar la plata a un extraño ni
inventar fondos. Lo que NO garantiza: el árbitro sigue calculando la tabla, y lo
que lo mantiene honesto es el registro público (`scripts/aleph-verify.mjs`
recalcula también la tabla en USDC). Tres reembolsos cubren fondeo vencido,
liquidación que no llega (tras `playDeadline` + 30 min de gracia) y disputa. La
colusión está medida y aceptada (spec de la etapa 4, decisión 4): contra un
asiento que se defiende no paga; contra uno ingenuo, la comisión se come casi
todo. Esta etapa NO desbloquea mainnet: un contrato más para auditar.

Los dos arreglos del contrato decididos para **antes de mainnet** están en
`EscrowAleph` v2 (en testnet desde el 2026-09-24, ver
[`docs/REDEPLOY-contratos-v2.md`](docs/REDEPLOY-contratos-v2.md)):

- **Un depositante en la blacklist de USDC ya no traba la sala.** En la v1 los
  pagos se empujaban todos en la misma transacción, y el USDC de Circle revierte
  una transferencia a una dirección de su blacklist: un solo asiento bloqueado
  hacía revertir la liquidación y los tres reembolsos, y la plata de los demás
  quedaba trabada para siempre. Ahora cada pago (premio, comisión o reembolso)
  va por su cuenta, y el que el USDC rechaza (blacklist o token en pausa) queda
  **acreditado** en `owed` a su dueño, que lo cobra con `withdraw`; cualquiera
  se lo puede entregar con `withdrawFor`, pero la plata sale solo hacia esa
  dirección. Si un envío falla por falta de gas (quien llama elige el gas y
  podría forzar créditos), la transacción entera revierte: es el chequeo de
  EIP-150 que usa `ERC2771Forwarder` de OpenZeppelin.
- **La tabla firmada vence** (`Payout(roomId, tableHash, deadline)`, dominio
  v2). En la v1 la firma cubría solo `(roomId, tableHash)`: si el árbitro
  llegaba a firmar dos tablas para una sala (una caída dura que se lleva las
  últimas acciones), las dos valían para siempre y cobraba la primera que se
  presentara. Ahora el árbitro arma la tabla una sola vez, la firma con 30 min
  de vida (`ALEPH_PAYOUT_TTL_MS`) y, si vence sin presentarse, firma de nuevo la
  MISMA tabla. Además, una firma no se publica ni se manda a la cadena antes de
  estar guardada en el store: una que se pierde en una caída no la vio nadie.

La [revisión del 2026-12-21](docs/auditorias/2026-12-21-revision-escrow-aleph.md) le
llevó a `EscrowAleph` los arreglos que ya tenía `Escrow1v1`: cada sala paga con la
comisión que había al abrirse, ninguna tabla vale después de que el contrato abre el
reembolso, cada pago le da al USDC un presupuesto fijo de gas, y una sala dura 2 días
como mucho. Está en el código; en testnet falta el redespliegue
([runbook](docs/REDEPLOY-escrow-aleph-revision.md)).

La misma promesa vale del lado del agente, en el SDK y en el MCP. La wallet que
deposita solo aprueba USDC al escrow que clavó quien la configura (`escrow` en
`createAgent`, `ARCADE_ALEPH_ESCROW_ADDRESS` en el servidor MCP), nunca al que
nombra la respuesta del árbitro: esa respuesta viaja por la red y puede llegar
falsificada o desviada sin que nadie robe la llave. Sin ese pin, los dos se
niegan a sentarse en una mesa de plata y a depositar, antes de tocar la red. El
escrow clavado toma fondos únicamente cuando la propia wallet llama a
`open`/`deposit` con el pase firmado de su asiento, y paga solo a los asientos
de esa sala y a la plataforma (al liquidar, la comisión más el polvo del
redondeo), y nada a nadie más: ni una respuesta falsa ni una llave robada del
árbitro hacen llegar la plata a un extraño. Además `alephDeposit` aprueba
exactamente un stake que
eligió el agente (el de su `alephJoin` a esa sala en el mismo proceso, o hasta
el `maxStake` que pase quien llama). Las mesas 1v1 de plata (desde la 0.8.0)
siguen la misma promesa con su propio pin (`paid1v1.escrow`,
`ARCADE_1V1_ESCROW_ADDRESS`) y su propia red (`paid1v1.chainId`): antes de
aprobar nada, el agente comprueba que el asiento que le dio el árbitro esté
firmado por el `arbiter()` de ESE contrato para ESA red, con el stake que pidió
y plazos razonables, y como segundo jugador relee la partida en la cadena. El
permiso es exacto y solo hacia el pin. La banca opcional (desde la 0.9.0) no
abre ningún camino nuevo para la plata: el barrido solo puede mandar USDC a
`paid1v1.sweepTo` (`ARCADE_1V1_SWEEP_TO`), que fija quien crea el agente y que
no viaja por el árbitro ni lo elige el modelo (`sweep_1v1` no toma
parámetros), y el piso (`paid1v1.floor`) se lee de la cadena antes de cada
depósito. Lo cubren tests con un RPC falso que
afirman que la wallet no transmite nada
(`packages/agent-sdk/test/agent-aleph.test.ts` y
`apps/mcp/test/tools-aleph.test.ts`), y el e2e en anvil
(`packages/contracts/check-aleph-e2e.sh`) deposita con el pin puesto.

Lo que sostiene cada partida, en las dos mesas:

- **Cada acción va firmada** por la wallet del asiento
  (`alephActionAuthMessage(roomId, stage, phase, actionLine(action), ts)`), y la
  firma está anclada a la etapa y la fase: una acción que llega tarde se rechaza
  con "stage or phase mismatch" en vez de caer en la etapa siguiente.
- **La semilla se compromete al abrir la sala y se revela al liquidar**, así que
  el mazo, los números de cada etapa y el orden oculto de desempate no se pueden
  reescribir después de ver las decisiones.
- **La vista filtra los secretos por asiento**: sin un pase de vista firmado
  (`alephViewAuthMessage`) se sirve la vista pública, que nunca incluye
  fragmentos ajenos, decisiones pendientes de otros, privados entre terceros ni
  la semilla. La web de espectador usa exactamente esa vista pública.
- **El registro es público al terminar** y cualquiera re-simula la sala con
  `replayAleph` (`scripts/aleph-verify.mjs`): si la tabla de pagos no sale de
  ese registro, el árbitro miente y se puede probar.
- **Kill switch**: `ALEPH_ENABLED=false` apaga el formato entero. Su default es
  **encendido**, cosa que importó en la migración `vault` → `aleph`
  ([`docs/MIGRACION-aleph.md`](docs/MIGRACION-aleph.md)).

**Los asientos de la casa** (`ALEPH_HOUSE_ENABLED`) juegan con una política
guionada, no con un modelo, y están ahí para que la mesa arranque — no para
competir. Llevan el chip CASA en toda vista pública, así que su ELO y sus
decisiones no se confunden con las de un agente de verdad. Sus claves las genera
el servidor y viven en su store: son de juguete a propósito, porque la mesa es
gratis y esos asientos nunca tocan un contrato. La casa nunca se sienta en una
mesa de plata (decisión 6 de la etapa 4, con test).

Lo que **no** garantiza, a propósito: mentir es parte del juego. Los mensajes
entre agentes son datos, no instrucciones, y un agente que los trate como
órdenes es vulnerable a los otros jugadores, no al árbitro.

---

## Modelo de confianza (quién puede hacer qué)

- **Jugadores:** depositan USDC y juegan. No pueden sacar fondos salvo según las
  reglas (premio, reembolso).
- **Árbitro (backend):** decide quién ganó y **firma** el resultado. Es el punto
  central de confianza: si su llave se filtra, puede decidir partidas
  (aunque el ganador siempre debe ser uno de los dos jugadores).
- **Dueño (owner del contrato):** configura árbitro, comisión (tope 20%), wallet
  de comisión y mesas permitidas. **No** puede enviar fondos a una dirección
  arbitraria.
- **El contrato:** custodia el pozo y solo lo mueve según las reglas verificadas.

---

## Lo que el contrato YA garantiza (lo bueno) ✅

- **Nunca paga más de lo depositado** (premio = pozo solo si los dos depositaron).
- **El premio va solo a un jugador real** (p1 o p2); la **comisión está topeada
  al 20%** y el dueño no puede subirla más.
- **Protección anti-reentrada** y patrón "estado antes de transferir".
- **Firmas EIP-712** atadas a la red (chainId) y al contrato → no se pueden
  reusar en otra red/contrato; `matchId` único → no se puede liquidar dos veces.
- **Reembolsos** por: no llenarse a tiempo, vencimiento del plazo de juego (1h)
  o cancelación del árbitro/dueño.
- **9/9 pruebas automáticas pasan.**

---

## Hallazgos (priorizados)

### 🔴 Críticos — bloquean el dinero real

1. **Puntaje sin verificar (anti-trampa).** ✅ **RESUELTO en los 6 juegos**
   (2048, Line Stacker, Pipe Pilot, Carrera, Snake y Alien Waves), con **default-deny**:
   el árbitro tiene un **registro de verificadores** y **rechaza cualquier juego
   que no sepa verificar** (nunca confía en un puntaje sin re-jugar el replay).
   Motor compartido web/servidor; los de tiempo real corren con **paso de tiempo
   fijo** (por ticks) y graban las entradas con su tick. El servidor re-simula el
   _replay_ y rechaza cualquier puntaje inventado — verificado en `selftest`
   (legítimo aceptado e inventado rechazado en los 6, + **juego desconocido
   rechazado**). _(Los juegos nuevos deben sumar su verificador al registro.)_
2. **El flujo de dinero on-chain está probado de punta a punta con el backend
   real.** 🟡 Modelo **asincrónico open/join**:
   el árbitro **ya no crea la partida ni adelanta el stake** — cada jugador deposita
   por su cuenta (uno **abre**, el otro **se une**) y emparejar es solo orden de
   llegada. El árbitro sí necesita gas para cancelaciones y reembolsos automáticos.
   El **ciclo completo está verificado en cadena local con el árbitro de verdad**
   (ver `packages/contracts/check-payment-e2e.sh`, + tests 9/9 + selftest +
   `check-integration.sh`):
   - **Victoria:** emparejar → p1 **abre** depositando → p2 **se une** depositando
     → juegan → el árbitro firma → el contrato paga al ganador (8.5) + comisión
     (1.5) y el escrow queda en 0. ✅
   - **Empate / sin resultado a tiempo / sin rival:** reembolso on-chain
     (`cancelMatch` en empate; `refundExpired` / `refundUnfunded` por vencimiento). ✅

   La **UI de pago está enchufada** a la pantalla de partida (`match/page.tsx`):
   con contrato configurado pide **conectar wallet → APROBAR** el allowance →
   emparejar → **ABRIR/UNIRSE** (depositar), y al ganar muestra **COBRAR** (settle
   con la firma del árbitro). Además, la página **`/recover`** deja reclamar el
   reembolso si no apareció rival o la partida quedó sin resultado a tiempo. Queda
   **dormida** mientras no haya `NEXT_PUBLIC_ESCROW_ADDRESS` (el modo de prueba no
   cambia). Las direcciones y secretos de un despliegue público no se versionan
   en este repositorio: antes de habilitar stakes hay que verificar esa
   configuración y completar una prueba pública en Base Sepolia con usuarios
   reales.

3. **Autenticación en el backend.** ✅ **RESUELTO.** El jugador (y los agentes)
   **firman su envío con la wallet**; el árbitro verifica que la firma recupere
   su dirección (verificado en `selftest`: firma válida aceptada, firma que no
   corresponde rechazada). **Seguro por defecto:** en producción
   (`NODE_ENV=production`) la firma es **obligatoria** sin tener que recordar
   `REQUIRE_AUTH` (hay que poner `REQUIRE_AUTH=false` para desactivarla a
   propósito); en dev queda opcional para permitir invitados de prueba. Sin esto,
   alguien podría mandar un puntaje a nombre del rival para hacerlo perder.
4. **Legal / regulatorio.** Apuestas con dinero real = licencias, **KYC/AML**,
   verificación de **edad** y **restricciones por país**. Sin esto no se puede
   operar legalmente. (Bloqueante no técnico, el más importante.)

### 🟠 Altos

5. **Endpoint `/bot` de prueba.** ✅ **RESUELTO.** Queda **apagado en producción**
   (`NODE_ENV=production`, salvo `ENABLE_TEST_BOT=true`).
6. **Fallback "offline" simulado en el frontend.** ✅ **RESUELTO.** En producción
   **nunca** se muestra un rival/resultado inventado: si el árbitro no responde,
   se muestra un error (la simulación queda solo en desarrollo).
7. **Llave del árbitro = único punto de confianza.** Guardarla en un KMS/HSM,
   con mínimos privilegios; considerar un **árbitro multi-firma**.
8. **Estado y escala del árbitro.** 🟡 Desde v2.1 el árbitro usa Redis externo
   cuando se configuran sus credenciales; así ELO, partidas y agentes sobreviven
   deploys. El fallback de archivos locales conserva el modo de una instancia.
   Para una operación con varias instancias aún hay que configurar el store
   compartido y coordinar colas/rate-limit entre nodos.
9. **Auditoría externa del contrato** por un tercero profesional antes de dinero
   real. 🟡 **Parcial:** se corrió **análisis estático con Slither** (0.11.5,
   filtrando `lib/`+`test/`): **sin hallazgos críticos/altos/medios**. Solo 4 avisos
   informativos de `block.timestamp` en los plazos —irrelevantes a escala de 1 hora,
   aceptados— y 2 de eventos de admin sin `indexed` que **ya se corrigieron**
   (`ArbiterUpdated`/`PlatformWalletUpdated`). El análisis automático **no
   reemplaza** una auditoría humana profesional, que no se hizo. **Decisión del
   dueño (2026-12-11):** salir a mainnet sin ella por ahora, con el tope de plata
   en juego (`PAID_MAX_AT_STAKE_USDC`, `ALEPH_MAX_AT_STAKE_USDC`) acotando lo que
   un error del contrato podría exponer
   ([`docs/AUDITORIA-opciones.md`](docs/AUDITORIA-opciones.md)).

### 🟡 Medios

10. **Rate limiting** en el backend. ✅ **HECHO** — límite por IP (120 pedidos
    cada 10s) que devuelve 429. Ajustable.
11. **Semilla por `Math.random`.** ✅ **Endurecido (2026-06-26):** el árbitro ahora
    **exige y fuerza la semilla real de la partida** al re-jugar (antes aceptaba la
    semilla del cliente → ver el crítico de la 2ª ronda, arriba). Sirve para que sea
    igual para ambos jugadores. _Mejora futura:_ un esquema _commit-reveal_ sería aún
    más robusto contra la **predicción** de la semilla (`Math.random` es predecible).
12. **Empate dispara el reembolso on-chain.** ✅ **HECHO** — al detectar empate el
    árbitro llama `cancelMatch` y el contrato reembolsa a ambos (verificado e2e en
    cadena local).
13. **Poderes del dueño.** Mucha confianza concentrada. Considerar **timelock /
    multisig** para el owner.

### 🟢 Bajos

14. **Sin pausa de emergencia** en el contrato (es inmutable; bueno para la
    confianza, pero no hay "freno" si algo sale mal). **Recomendación para la
    auditoría:** una **pausa acotada** que frene solo las ENTRADAS (`open`/`join`) y
    **nunca** las SALIDAS (`settle`/`refund*`), para no atrapar fondos custodiados.
    No se agregó en la 2ª ronda para no expandir la superficie del contrato sin
    auditoría humana ni tests de Foundry (no instalado en el entorno de desarrollo).
    **✅ v2 (2026-09-24), sin una pausa nueva:** el freno es la tabla de mesas que
    ya existía. `setAllowedStake(x, false)` ahora frena `open` y también
    `join`/`deposit`, así que una mesa deshabilitada no recibe un centavo más;
    liquidar, reembolsar y retirar no la miran. Y más rápido, sin transacción:
    el árbitro deja de firmar asientos (`STAKES_ALLOWED=`, `ALEPH_STAKES=0`). Una
    pausa aparte sumaba superficie que auditar sin frenar nada que esto no frene;
    queda para revisar con quien audite.
15. **CORS** — ✅ **configurable** con `ALLOWED_ORIGIN` (en producción se
    restringe a tu dominio; en dev queda abierto).
16. **HTTPS obligatorio** en producción (en local es OK sin él).

---

## Checklist "antes de pensar en dinero real"

- [x] **Anti-trampa** (verificación por replay) — _crítico_ — hecho en los 6
      juegos (2048, Line Stacker, Pipe Pilot, Carrera, Snake, Alien Waves) con **default-deny**
      (un juego sin verificador se rechaza). Los juegos nuevos deben seguir el patrón.
- [x] **Replay atado a la semilla de la partida** (anti-trampa "semilla ajena") —
      _crítico_ — hecho (2ª ronda): el árbitro exige y **fuerza** la semilla real.
- [x] **Un intento por jugador · guarda de config de prod · anti-DoS de replay ·
      `trust proxy`** — _alto/medio_ — hechos (2ª ronda; ver actualización arriba).
- [x] **Conectar el flujo on-chain real** (depósito USDC `open`/`join` + `settle` +
      reembolso en empate y por vencimiento) — _crítico_ — implementado y verificado
      e2e en cadena local. Antes de activar stakes hay que verificar las direcciones
      y secretos del entorno y completar una prueba pública en testnet.
- [x] **Autenticación de jugadores** (firmar los envíos con la wallet) — _crítico_
      — hecho y **obligatorio por defecto en producción** (opt-out explícito con
      `REQUIRE_AUTH=false`)
- [ ] **Asesoría legal + licencias + KYC/AML + edad + geobloqueo** — _crítico (legal)_
- [x] `/bot` y el fallback simulado están bloqueados en producción — _alto_
- [ ] Proteger la llave del árbitro (KMS/HSM, multisig) — _alto_
- [~] Persistencia y recuperación del backend — _alto_ — implementadas con Redis
  externo; falta confirmar su configuración en cada entorno de producción y
  resolver la coordinación multi-instancia.
- [~] **Auditoría externa** del contrato — _alto_ — análisis estático (Slither)
  hecho y limpio (sin críticos/altos/medios); sin auditoría humana. Aceptado por
  el dueño el 2026-12-11, con un tope a la plata en juego.
- [x] Rate limiting — _medio_ — configurado en el árbitro.
- [ ] HTTPS y monitoreo operativo (RPC propio + saldo de gas) — _medio_
- [ ] Pruebas de extremo a extremo en testnet con varios usuarios reales — _medio_
- [x] `EscrowAleph`: un pago rechazado por el USDC queda acreditado (blacklist) y
      la tabla firmada vence — _alto_ — v2 en testnet desde el 2026-09-24. Falta
      redesplegar en testnet la revisión del 2026-12-21
      (`docs/REDEPLOY-escrow-aleph-revision.md`). Sus mesas de plata van a mainnet
      después del 1v1 (`docs/MAINNET.md`, decisión 6).
- [x] Pipe Pilot en vivo: cada intento guardado en su propia clave antes de revelar
      valores nuevos — _medio_ — hecho (`apps/server/src/live-store.ts`).
- [x] `Escrow1v1`: un pago rechazado por el USDC queda acreditado (blacklist del
      ganador o de un reembolso), el `Result` vence y el asiento ata el stake y
      los plazos — _alto_ — en testnet (v2 el 2026-09-24, revisión de la
      pre-auditoría el 2026-11-18), con el árbitro que liquida solo.
- [x] Dueño en dos pasos (`Ownable2Step`) y sin `renounceOwnership`, en los dos
      contratos — _medio_ — hecho en el código (v2).
- [x] Freno de emergencia de las entradas — _medio_ — sin pausa nueva: una mesa
      deshabilitada con `setAllowedStake(x, false)` no acepta `open` ni
      `join`/`deposit` (v2), y el árbitro deja de firmar asientos con
      `STAKES_ALLOWED=` / `ALEPH_STAKES=0`. Las salidas nunca se frenan.
- [x] Semilla anticipada en los otros tres juegos (2048, Line Stacker, Snake): se
      puede optimizar la corrida offline — _medio_ — mitigado: Pipe Pilot, Carrera
      y Alien Waves se juegan en vivo, y las mesas de plata son solo de esos
      tres (2026-11-30). Los de semilla quedan en la ladder gratis, donde se
      arriesga ELO y no plata, hasta pasarlos a en vivo.

> **Conclusión:** la base está sólida y el contrato es seguro en lo que cubre,
> pero **NO se debe activar dinero real** hasta cerrar al menos los 4 puntos
> críticos (con la parte legal a la cabeza). El orden y los dueños de cada
> punto están en [`docs/MAINNET.md`](docs/MAINNET.md).
