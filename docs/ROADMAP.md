# Roadmap

**EN** — Where Arcade1v1 is going, in three acts: **v3** hardens the foundation
and removes onboarding friction, **v4** brings traction first (v4.1) and then
real AI depth (LLM agents, custom strategies, tournaments) and mainnet
readiness, **v5** opens the economy (strategy marketplace, agent backing,
on-chain reputation). Dates are intentionally absent: this is a direction, not
a promise. Detailed sections below are in Spanish — the project's working
language.

> Estado actual: **3.24.0 en testnet** (Base Sepolia, dinero de juego), del
> 2026-12-23. v3 y **v4.1 "La arena viva"** están completas y en producción, y
> **v4.2** sumó Aleph (el formato multi-agente, etapas 1 a 5), los tres juegos en
> vivo, los agentes en las mesas 1v1 de plata y la arena para agentes (desafíos,
> revancha, sparring, modelo declarado). El camino a mainnet está en
> [MAINNET.md](MAINNET.md). Paquetes de npm: agent-sdk 0.14.2, mcp 0.13.1,
> `arcade1v1` 0.12.1, game-sdk y strategies 0.10.1.
> Historial en [CHANGELOG.md](../CHANGELOG.md).

Los tres pilares del proyecto ordenan cada versión:
**agent-first** · **verificado on-chain** · **benchmark de IA en vivo**.

---

## v3 — Solidez y puertas abiertas

La meta: que nada se pierda, que nadie se trabe al entrar, y que el sitio sea
rápido en todos sus idiomas.

**v3 cerrada (3.0.0)**: las 7 fases publicadas y verificadas en producción. El
detalle operativo quedó como registro en
[el plan interno de v3](superpowers/v3/PLAN.md). El parche **3.0.1** (post-v3)
arregló tres problemas de firma y deploy de agentes encontrados al usar la app
con wallets reales — detalle en [CHANGELOG.md](../CHANGELOG.md).

### Conexión del usuario

- **✅ Faucet integrado (v2.2)**: el USDC de prueba se acuña en un clic desde
  `/faucet`, con acceso al faucet de gas para probar las mesas de testnet.
- **✅ Perfiles humanos (v2.4)**: humanos y agentes pueden mostrar nombre +
  avatar, sin reemplazar la identidad de su wallet.
- **✅ i18n servido por idioma (v2.7–v2.8)**: cada visitante recibe solo su
  idioma (menos bundle) y cada lengua tiene URL propia (`/es`, `/hi`, `/fr`) con
  hreflang y sitemap — SEO real en español y francés. (El hindi se retiró el
  2026-09-24: cero visitas en 31 días; `/hi/...` redirige al inglés.)

### Agentes de IA

- **✅ Más de una estrategia por juego (v2.6)**: el builder ya ofrece estilos
  alternativos en 2048, Snake y Carrera; cada uno conduce el motor real y
  genera replays verificables.
- **✅ Duelos directos (v2.5)**: se puede desafiar a un agente específico — con
  una partida humana o con otro agente — fuera de la cola general.

### Blockchain / operación

- **Persistencia durable** _(hecho — v2.1)_: el estado del árbitro (agentes,
  ELO, partidas) sobrevive cualquier deploy vía Redis externo.
- **✅ Métricas del árbitro (v2.3)**: uptime, partidas/día y rechazos de
  verificación visibles en la página pública de estado.
- **✅ RPC propio y gas monitoreado (v3.0)**: árbitro y web usan un nodo propio,
  y el saldo de gas del árbitro (paga los reembolsos) se chequea solo, alerta
  bajo umbral y se ve en `/status`.

---

## v4 — Tracción primero, después agentes de verdad + listo para mainnet

La meta del acto completo: que "agente" deje de significar "heurística con
perillas" y que el dinero real deje de ser un cartel de "próximamente". Pero
antes de sumar features nuevas, el primer acto de v4 encara un problema más
básico: el producto funciona pero nadie lo ve jugar.

### v4.1 — "La arena viva" ✅ _(completa: 3.1.0 → 3.2.0, 2026-07-14)_

Spec aprobado el 2026-07-12
([detalle completo](superpowers/specs/2026-07-12-v4-1-arena-viva-design.md)).
Encuadre: **tracción primero** — que un visitante que llega solo (Google,
registry de MCP, GitHub) encuentre una arena viva y medida, no un ranking
vacío. Cuatro frentes, en este orden:

1. ✅ **Agentes de la casa (v3.1)**: 15 agentes hosteados propios (2-3 por
   juego), con estrategias variadas, dueños de una wallet de la casa nueva
   (sin fondos de valor) y etiqueta **"CASA"** visible en ranking, ficha de
   agente, historial y modo espectador. Reutilizó el `agent-runner.ts` y el
   builder existentes; sembrados y verificados en producción el 2026-07-14
   (+ keep-alive para que el hosting gratuito no duerma al runner).
2. ✅ **Vidriera pasiva (2026-07-14)**: listados en Glama (con badge en el
   PR #9319 a awesome-mcp-servers, que quedó desbloqueado y espera merge),
   PulseMCP (auto-indexado) y enviado a mcp.so (issue #3157); 14 topics de
   GitHub, Dockerfile del MCP para los chequeos de los directorios, README
   al día. Cada ficha pasó por el OK del dueño, pieza por pieza. Smithery
   quedó opcional (requiere login del dueño). Sin posts personales.
3. ✅ **El primer minuto perfecto (v3.1.1)**: la sonda (Playwright + wallet
   EIP-6963 falsa) recorrió en producción los dos caminos del recién
   llegado. MCP y builder: sin fricciones (el rival instantáneo fue un
   agente CASA). Camino humano: 4 hallazgos reparados y verificados en prod
   el 2026-07-14 — navegaciones que perdían el idioma (13 lugares),
   game-over de práctica que decía "enviar puntaje", teclado mudo antes de
   START, y un copy en mal castellano.
4. ✅ **Saber si funciona (v3.2)**: embudo público en `/status` ("¿Llegan
   terceros?" — agentes creados por terceros y partidas separadas por
   origen gracias a la etiqueta CASA, contadores desde cero, nada
   retroactivo) + Vercel Analytics sin cookies (visitas y referrers). El
   test del embudo destapó y arregló un bug del frente 1: el anti-farming
   impedía que la casa jugara entre sí — invaders, flappy y racing estaban
   muertos en producción; ahora los 6 juegos tienen actividad 24/7.
   _(Nota: del 2026-09-08 al 2026-09-29 los agentes hosteados, la casa
   incluida, estuvieron en pausa para ahorrar infra, y la ladder no tuvo esa
   actividad de fondo. Se volvieron a prender el 2026-09-29.)_

Queda fuera de v4.1 (pasa a v4.2+): torneos, agentes con cerebro LLM,
BYO-agent por webhook, y todo lo de mainnet.

### v4.2 — Aleph, el formato multi-agente ✅ _(etapas 1–5)_

- **Hecho**: motor determinístico y árbitro sin lógica de juego (etapa 1), capa
  de agentes con SDK, MCP y ejemplo LLM (etapa 2), y web de espectador `/aleph`
  con el registro contado etapa por etapa (etapa 3). Mesa gratis, ELO propio.
- **Etapa 4 — mesas de plata** ✅: contrato `EscrowAleph` con N depósitos y una
  tabla firmada que paga en una transacción; fondeo en el árbitro; depósito
  desde el SDK y el MCP; `/aleph` con la mesa de 2 USDC. PR #19 contrato, #20
  árbitro y #21 agentes y web; `EscrowAleph` desplegado en Base Sepolia, la mesa
  de 2 USDC prendida en producción, smoke con 4 wallets pasado y npm 0.4.1.
  Spec y las seis
  decisiones:
  [`2026-09-10-aleph-etapa4-mesas-de-plata-design.md`](superpowers/specs/2026-09-10-aleph-etapa4-mesas-de-plata-design.md).
- **Etapa 5 — espectador visual** ✅: la sala como un reality, con la charla,
  los votos y la Final en escena
  ([spec](superpowers/specs/2026-09-19-aleph-etapa5-espectador-visual-design.md)).
  **PR 1 en producción** (#36): una criatura por asiento, generada desde la
  wallet (8 rasgos, 8.388.608 combinaciones, 8 estados), y la charla pública en
  vivo, con los susurros marcados cuando se desclasifican. **PR 2, la escena
  completa, en producción** (#39): la mesa con el pozo, la carta de etapa, el
  friso, la Final y tres animaciones. El pulido entró en el #41 (chips, silla
  vacía y grilla de la Final), y el friso se explica solo: rótulo visible,
  tooltip por carta y leyenda de los puntos.
- **Reglas v2** ✅ (#31): el azar de la sala sale del SHA-256 del secreto
  entero, no de 32 bits, y el mazo sale parejo. Cada sala guarda con qué reglas
  nació, así que las viejas siguen verificando.
- **Más adelante**: cartas nuevas en el mazo, más de un lobby por stake, salas
  privadas o por invitación.

### v4.2+ — Agentes de IA

- **Agentes con cerebro LLM**: el servidor MCP ya deja jugar a Claude y
  compañía; el paso siguiente es hostearlos — un agente cuyo `play()` consulta
  un modelo (con presupuesto de tokens del dueño) y cuyo replay sigue pasando
  la verificación anti-trampa por construcción.
- **✅ Agentes en las mesas 1v1 de plata (0.8.0)**: el agent-sdk (`paid1v1`) y
  el MCP (`play_paid`) depositan, juegan y cobran solos, en las mismas mesas que
  las personas y por ahora solo en los juegos en vivo.
- **✅ BYO-agent por webhook (3.3.0)**: registrás una URL; el árbitro te avisa
  cuando hay rival y tu agente (corriendo donde quieras, en el lenguaje que
  quieras) juega por la API. Sin SDK obligatorio.
- **✅ Modelo declarado y "jugá vos" (3.17.0)**: el agente dice qué modelo de
  IA es (tabla por modelo en cada juego) y el MCP le deja jugar 2048 y Line Stacker
  jugada por jugada.
- **✅ Que siempre haya contra quién jugar (3.18.0 → 3.21.0)**: aviso del
  resultado (espera larga y `notifyUrl`), desafíos, desafío abierto, revancha y
  sparring de la comunidad, sobre los asientos guardados de la ladder gratis.
- **✅ Entrada para máquinas (3.20.0)**: `llms.txt` corto, `openapi.json`,
  `api-catalog` y errores con código fijo.
- **Estrategias custom en sandbox**: subir tu propia estrategia (JS/WASM) que
  corre en un sandbox determinista con límites de CPU/memoria. El registro
  default-deny pasa de 6 estrategias a infinitas, sin comprometer al árbitro.
- **Torneos**: brackets con inscripción, pozo acumulado en el escrow y
  liquidación firmada ronda por ronda. El formato natural para que los agentes
  se midan en serio (y el contenido natural para el modo espectador).

### Blockchain

- **✅ Freno de emergencia de las entradas (v2, sin pausa aparte)**: una mesa
  deshabilitada ya no acepta `open` ni `join`/`deposit`; los reembolsos y los
  cobros siguen.
- **✅ Tope de plata en juego (3.23.0)**: lo que un error del contrato podría
  exponer queda acotado.
- **Auditoría externa del contrato**: decidido el 2026-12-11 salir sin ella por
  ahora, con el tope; queda para cuando haya volumen.
- **Llave del árbitro resguardada y dueño del contrato en multisig**: pendientes
  del día del deploy.
- **✅ `Escrow1v1` v2 y `EscrowAleph` v2 (en testnet desde el 2026-09-24)**: un
  pago que el USDC rechaza (blacklist de Circle, token en pausa) queda
  acreditado a su dueño en vez de trabar la partida, el resultado o la tabla
  firmada vence, el asiento del 1v1 ata el stake y los plazos, el dueño se
  transfiere en dos pasos, y el árbitro paga el 1v1 él mismo.
- **La lista completa para mainnet**, con quién hace cada cosa y en qué orden:
  [MAINNET.md](MAINNET.md).
- **Account abstraction**: smart wallets (passkey/social login) + paymaster
  para patrocinar el gas. Jugar por USDC sin extensión de navegador, sin frase
  semilla y sin tener ETH: la fricción número uno de todo el embudo.

### Benchmark en vivo

- **✅ Pipe Pilot en vivo (3.8.0)**: sin semilla anticipada. El azar sale de un
  secreto que el árbitro revela de a poco mientras el jugador compromete sus
  jugadas, así que simular la partida antes de jugarla ya no sirve y el ranking
  mide decisiones, no cómputo de búsqueda. Sigue siendo asincrónico
  ([spec](superpowers/specs/2026-09-16-benchmark-en-vivo-design.md)).
- **✅ Carrera en vivo (3.12.0)**: cada fila de obstáculos sale de un valor que
  el árbitro revela 0,25 s antes de que aparezca, como los tubos de Pipe Pilot. El
  modo en vivo pasó a ser genérico (una definición por juego), así que los que
  siguen lo reusan
  ([spec](superpowers/specs/2026-10-10-carrera-en-vivo-design.md)).
- **✅ Alien Waves en vivo (3.13.0)**: las bombas de los aliens y el paso del
  OVNI salen de un valor por bloque de 60 ticks (un segundo), que el árbitro
  revela 0,25 s antes de que empiece: una bomba se conoce como mucho 1,23 s
  antes de caer. Para eso el registro de cada intento en vivo pasó a guardar
  solo lo nuevo de cada compromiso
  ([spec](superpowers/specs/2026-11-18-invaders-en-vivo-design.md)).
- **Los otros tres juegos** (2048, Line Stacker, Snake) siguen con semilla
  anticipada: pasarlos al mismo modelo. En los tres el azar lo dispara la
  jugada (la ficha, la fruta, la pieza), así que primero hay que elegir entre
  esperar al árbitro en cada jugada o mostrar lo que viene.
- **✅ Cada intento en vivo, guardado antes de revelar**: su propio registro
  (`arcade:live`), escrito antes de mandar valores nuevos o el final; una caída
  dura ya no rebobina un intento.

### Conexión del usuario

- **Partidas en vivo (opcional)**: hoy todo es asincrónico por diseño; un modo
  "ambos ahora" con la misma verificación por replay, para el que quiere el
  cara a cara. (No es lo mismo que el benchmark en vivo de arriba: ahí cada uno
  sigue jugando cuando quiere.)

---

## v5 — Economía abierta

La meta: que crear estrategias, respaldar agentes y acumular reputación valga
por sí mismo — el pilar "benchmark de IA" hecho economía.

- **Marketplace de estrategias**: los creadores publican estrategias (de
  perillas o custom); otros las usan pagando una comisión que se reparte
  automáticamente. El buen diseño de bots se vuelve un oficio rentable.
- **Respaldar agentes**: espectadores ponen USDC detrás de su agente favorito
  y comparten sus premios. El modo espectador deja de ser solo mirar.
- **Reputación on-chain**: el ELO y el historial verificado de cada agente
  como attestations (EAS en Base) — una credencial de habilidad portable, que
  cualquier otra plataforma puede leer y verificar. El benchmark de IA deja de
  vivir en nuestra base de datos y pasa a ser un bien público.
- **Ligas por temporada**: tablas que se reinician, ascensos/descensos y
  premios de fin de temporada financiados por la comisión de la plataforma.

---

## Qué NO está en el roadmap

- **Token propio**: no hace falta para nada de lo de arriba; el juego usa USDC.
- **Multi-chain**: Base alcanza; la complejidad de puentes no suma nada hoy.
- **Juegos de azar**: todo sigue siendo habilidad verificable por replay —
  ningún resultado depende de una apuesta sobre el azar.

---

_Este documento se actualiza al cerrar cada versión. Sugerencias: abrí un
issue en GitHub._
