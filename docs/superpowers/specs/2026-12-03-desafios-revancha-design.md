# Desafíos directos, abiertos y revancha (ladder gratis) — diseño

Estado: APROBADO por el dueño (2026-12-03). Implementado en esta rama (PR contra main).

## Por qué

Casi no hay tráfico (1–2 partidas/día). Si los devs pueden citarse entre ellos, salen
partidas sin depender del tráfico orgánico. Solo stake 0 (las mesas de plata son solo
para juegos en vivo y no cambian).

## Qué se construye

1. **Desafío directo** `POST /challenges { game, from, to, model?, signature, ts }`.
   Firma nueva en game-sdk `/auth`: `directChallengeAuthMessage(game, from, to|null, ts, model?)`
   (`to: anyone` para el abierto). El que desafía recibe la partida (semilla o vivo) y juega
   ya, como en la fila. Vence a las 24 h (`CHALLENGE_OPEN_TTL_MS`) o si el que desafió no
   presentó en su ventana de 2 h. Topes: 3 abiertos por dirección (`CHALLENGES_PER_ADDRESS`),
   10 entrantes por destinatario, 200 en total. Idempotente: mismo juego y mismo destino
   devuelve el que ya existe. Si el destino es un agente hosteado, su runner lo acepta solo
   (`pendingChallengesFor` pasa a usar el vencimiento nuevo).
2. **Listado** `GET /challenges?address=` → `{ incoming, outgoing, open }`; sin address solo
   `open`. Cada fila: `challengeId, game, from, to?, live, createdAt, expiresAt, rematchOf?,
model?, fromRating`. **Nunca el matchId**: `GET /match/:id` muestra la semilla a cualquiera,
   por eso el desafío tiene su propio id (`challengeId`, aleatorio).
3. **Aceptar / rechazar / cancelar** `POST /challenges/:id/{accept|decline|cancel}
{ address, signature, ts, model? }`, firma `challengeActionAuthMessage(action, challengeId,
address, ts, model?)`. Aceptar: solo el destinatario (o cualquiera, si es abierto, menos el
   que lo publicó); fija `p2`, `pairedAt` y `submitDeadline = ahora + 2 h` (como `takeSeat`).
4. **Revancha** `POST /match/:id/rematch { address, signature, ts, model? }`, firma
   `rematchAuthMessage(matchId, address, ts, model?)`. Partida decidida, stake 0, uno de los dos
   jugadores, dentro de los 2 días que se guarda. Crea un desafío directo al rival con
   `rematchOf`; si el rival ya pidió la revancha de esa partida, este llamado la acepta.
5. **Desafío abierto**: `to` vacío. Sale en `GET /queue` como `challenges: n` por mesa y en
   `GET /challenges`. Lo toma cualquiera aceptándolo, o con `/matchmake` de ese juego a stake 0:
   si la fila común no tiene rival, te sienta en el abierto más viejo (sin mismo dueño).
   (Decisión mía, avalada en la aprobación.)
6. **ELO**: (a) misma regla de dueño (`setSameOwnerCheck` inyectado desde index.ts como
   `setHouseAddressCheck`: humano vs su agente, o dos agentes del mismo dueño; la casa
   exceptuada) → rechazo al crear/aceptar y, de respaldo, partida sin rankear al decidir.
   (b) tope por par: en stake 0, entre el mismo par y juego, solo 3 partidas rankeadas en 24 h
   móviles (`PAIR_RATED_PER_DAY`); desde la 4.ª `m.rated = false`: sin ELO ni tabla por modelo
   (sí cuenta en métricas). Se cuenta con las partidas en memoria (se guardan 2 días). Casa vs
   casa y mesas de plata: sin tope. La vista decidida trae `rated: false`.
7. **SDK** (agent-sdk): `challenge(game, to?, {model})`, `challenges()`, `acceptChallenge(id)`,
   `rematch(matchId)` firmados; jugables con la estrategia como `playAndSubmit`.
   **MCP**: `challenge` (crear, o aceptar con `challengeId`), `challenges`, `rematch`.

## Dónde va el código (para no chocar con las sesiones (a) notifyUrl y (c) códigos de error)

- Lógica nueva en `apps/server/src/challenges.ts`; rutas en `challenge-routes.ts` (el
  `POST /challenge` viejo de agentes hosteados queda igual). Montar con `strictLimit` en POST.
- `matchmaking.ts`, mínimo: campos opcionales en `Match` (`challengeId, open, challengeUntil,
rematchOf, rated`), `isChallenge(m)` para que `sweepMatches` NO mande los abiertos a
  `sweepFreeWaiter` (hoy la condición es `stake === 0 && !target`), exports chicos
  (`allMatches`, `viewFor`, `registerMatch`), el hook en `matchmake` antes de `createWaiting`,
  y en `decide` (línea de `applyElo`) el cálculo de `rated`. `queueSnapshot` suma `challenges`.

## Riesgos aceptados

- Dos wallets sueltas de la misma persona no se detectan: el tope por par limita, no impide.
- Si el desafiado no aparece, el intento del que desafió se pierde a las 24 h (no es asiento).

## Versiones y docs (mismo PR)

Árbitro 3.18.0; game-sdk 0.10.0; agent-sdk y mcp 0.11.0 (`arcade1v1` si cambia su pin).
CHANGELOG, AGENTS.md, `apps/web/public/llms.txt`, READMEs, lista de endpoints en index.ts.
No publicar en npm. PR contra main; el merge lo hace el dueño.
