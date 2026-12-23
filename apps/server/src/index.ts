// Servidor "arbitro": emparejamiento + decision + firma de resultados.
// API simple por HTTP (los juegos son asincronicos, no hace falta tiempo real).

import "dotenv/config";
import "./persist-on.js"; // enciende la persistencia de partidas (antes de matchmaking)
import express from "express";
import { cuerpoJson } from "./cuerpo-json.js";
import {
  addBot,
  AUTH_REQUIRED,
  recentMatches,
  publicReplay,
  restoreMatches,
  setHouseAddressCheck,
  setSameOwnerCheck,
  startSweeper,
  stopSweeper,
  escrowExpect,
  openPaidMatches,
} from "./matchmaking.js";
import { leaderboard, ratingsOf, restoreRatings } from "./ratings.js";
import { restoreAgents, listAgents, hostedAgentByAddress, isHouseWallet } from "./agents.js";
import { statsSnapshot, restoreStats } from "./stats.js";
import { profilesRouter } from "./profiles-routes.js";
import { restoreProfiles, resolveDisplay } from "./profiles.js";
import { challengeRouter } from "./challenge-routes.js";
import { alephRouter } from "./aleph-routes.js";
import { liveRouter } from "./live-routes.js";
import { restoreLiveAttempts } from "./live.js";
import { responderError } from "./http-errors.js";
import { errorCodes, jsonErrorHandler, routeNotFound } from "./error-codes.js";
import { openapiSpec } from "./openapi.js";
import { matchRouter } from "./match-routes.js";
import { healthBody } from "./health.js";
import {
  alephEscrowCheck,
  alephEscrowExpect,
  openAlephPaidRooms,
  restoreAleph,
  startAlephTicker,
  stopAlephTicker,
} from "./aleph.js";
import { alephOnchainEnabled } from "./aleph-chain.js";
import { restoreAlephHouse } from "./aleph-house-seats.js";
import { restoreAlephModels } from "./aleph-models.js";
import { restoreModels1v1 } from "./models-1v1.js";
import { startAlephHouse, stopAlephHouse } from "./aleph-house.js";
import { persistenceBackend, handoverEnabled, flushAll } from "./persist.js";
import { readLease, startLeaseHeartbeat } from "./lease.js";
import {
  takeOver,
  abortStartup,
  confirmAfterLoad,
  answerDoorbell,
  doorbellAt,
  installFence,
  installShutdown,
  type HandoverDeps,
} from "./handover.js";
import { readinessGate, setMode, waitForIdle, HANDOVER_PATH } from "./readiness.js";
import { arbiterAddress } from "./sign.js";
import { moneyAuthErrors, productionConfigErrors, parseTrustProxy } from "./config-guard.js";
import { startEscrowCheck, stopEscrowCheck } from "./escrow-check.js";
import { onchainEnabled } from "./onchain.js";
import { redisGet, redisSet } from "./redis.js";
import {
  alephNetworkSwitch,
  networkSwitchPending,
  networkTag,
  reviewNetworkSwitch,
} from "./network-switch.js";
import { agentsRouter, agentsPostLimit } from "./agents-routes.js";
import { gasSnapshot, startGasMonitor, stopGasMonitor } from "./gas-monitor.js";
import { startAgentRunner, stopAgentRunner } from "./agent-runner.js";
import { registerJob, startJobs, stopJobs } from "./jobs.js";

// Guarda de arranque (fail-fast): no arrancar con dinero real mal configurado.
// La firma obligatoria con un escrow se exige en cualquier entorno; el resto,
// en producción.
const cfgErrors = [...moneyAuthErrors(), ...productionConfigErrors()];
if (cfgErrors.length) {
  console.error("❌ Configuración inválida — el servidor no arranca:");
  for (const e of cfgErrors) console.error("   - " + e);
  process.exit(1);
}

// El traspaso entre instancias (ver handover.ts). El timbre va a la URL pública
// del servicio: Render define RENDER_EXTERNAL_URL; HANDOVER_URL la reemplaza
// (pruebas locales).
const HANDOVER_BASE_URL = process.env.HANDOVER_URL ?? process.env.RENDER_EXTERNAL_URL;
const handoverDeps: HandoverDeps = {
  now: Date.now,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  doorbellConfigured: !!HANDOVER_BASE_URL,
  ringDoorbell: doorbellAt(HANDOVER_BASE_URL),
  flushAll,
  startJobs,
  stopJobs,
  waitForIdle,
  log: (m) => console.log(m),
  exit: (code) => process.exit(code),
};

const app = express();

// Detrás de un reverse proxy (típico en producción), confiar en X-Forwarded-For
// para que req.ip sea la IP real del cliente. Sin esto, el rate-limit agruparía
// a TODOS bajo la IP del proxy. Configurable con TRUST_PROXY (default: 1 salto en
// prod): "1"/"2" = saltos, "true" = confiar siempre, o una IP/subred.
const tp = parseTrustProxy(
  process.env.TRUST_PROXY ?? (process.env.NODE_ENV === "production" ? "1" : ""),
);
if (tp !== undefined) app.set("trust proxy", tp);

// ERRORES CON CÓDIGO FIJO (error-codes.ts): primera capa, así toda respuesta de
// error — también el 503 de la puerta y el 429 del límite — sale con
// { error, code, hint }.
app.use(errorCodes());

app.use(cuerpoJson());

// CORS: en produccion restringir a tu(s) dominio(s) con ALLOWED_ORIGIN. Acepta
// UNO o VARIOS orígenes separados por coma (ej. dominio propio + el de Vercel
// durante la transición). El header CORS admite un solo valor, así que
// devolvemos el origen del pedido si está en la lista. En dev, abierto ("*").
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGIN || "*")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (ALLOWED_ORIGINS.includes("*")) {
    res.header("Access-Control-Allow-Origin", "*");
  } else if (origin && ALLOWED_ORIGINS.includes(origin)) {
    // Eco del origen permitido + Vary para no cachear la respuesta de un dominio
    // y servírsela a otro.
    res.header("Access-Control-Allow-Origin", origin);
    res.header("Vary", "Origin");
  }
  res.header("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.header("Access-Control-Allow-Headers", "Content-Type");
  next();
});
app.options("/*splat", (_req, res) => res.sendStatus(204));

// EL TIMBRE DEL TRASPASO: una instancia nueva le pide la posta a esta (ver
// handover.ts). Va antes de la puerta de readiness: se atiende en cualquier modo.
app.post(HANDOVER_PATH, async (req, res) => {
  try {
    const r = await answerDoorbell(handoverDeps, req.body ?? {});
    res.status(r.status).json(r.body);
  } catch (e) {
    console.error("[traspaso] timbre:", (e as Error).message);
    res.status(503).json({ accepted: false });
  }
});

// LOS MODOS DE LA INSTANCIA (ver readiness.ts): hasta tener el estado, /health y
// todo lo demás dan 503 (así Render le sigue mandando el tráfico a la vieja);
// también mientras entrega la posta.
app.use(readinessGate());

// Rate limiting simple por IP (anti-spam / DoS), en dos niveles:
// - global: 120 pedidos cada 10s en cualquier ruta.
// - estricto: para los endpoints CAROS de CPU — verificar un puntaje re-simula
//   hasta 200k ticks y crear/administrar un agente recupera una firma. Con el
//   límite global solo, una IP podía forzar ~12 re-simulaciones POR SEGUNDO.
const RL_WINDOW = 10_000;
const rlMaps: Map<string, number[]>[] = [];
function rateLimiter(max: number) {
  const hits = new Map<string, number[]>();
  rlMaps.push(hits);
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || "?";
    const now = Date.now();
    const arr = (hits.get(ip) || []).filter((t) => now - t < RL_WINDOW);
    arr.push(now);
    hits.set(ip, arr);
    if (arr.length > max) {
      res.status(429).json({ error: "demasiados pedidos, esperá un momento" });
      return;
    }
    next();
  };
}
app.use(rateLimiter(Number(process.env.RL_MAX ?? 120)));
const strictLimit = rateLimiter(Number(process.env.RL_MAX_EXPENSIVE ?? 12));
// Partidas EN VIVO: una partida compromete una vez por tubo, y el estricto (12
// cada 10 s) se queda corto con varios jugadores detrás de la misma IP.
const liveLimit = rateLimiter(Number(process.env.RL_MAX_LIVE ?? 60));
// Limpieza periódica: sin esto, cada IP nueva quedaba en los mapas PARA SIEMPRE
// (fuga de memoria lenta que un atacante con muchas IPs acelera a propósito).
const rlSweep = setInterval(() => {
  const now = Date.now();
  for (const hits of rlMaps) {
    for (const [ip, arr] of hits) {
      if (arr.length === 0 || now - arr[arr.length - 1] >= RL_WINDOW) hits.delete(ip);
    }
  }
}, 30_000);
rlSweep.unref?.();

// Salud + qué versión corre y en qué modo está la instancia (ver readiness.ts):
// alcanza para confirmar desde afuera que un deploy salió y cómo quedó el
// traspaso. También el estado del escrow del 1v1 y las reglas de cada juego
// (health.ts).
app.get("/health", (_req, res) => res.json(healthBody()));

// MÉTRICAS públicas (página /status): datos reales del árbitro, sin inflar.
// activeAgents se cuenta en vivo acá (vive en agents.ts) y se inyecta al
// snapshot para no acoplar stats.ts con agents.ts.
app.get("/stats", (_req, res) => {
  const activeAgents = listAgents().filter((a) => a.active).length;
  res.json({ ...statsSnapshot(activeAgents), gas: gasSnapshot() });
});

// API auto-descriptiva: un agente que pega a la raiz aprende como usarla.
app.get("/", (_req, res) =>
  res.json({
    name: "Arcade1v1 arbiter API",
    description:
      "1v1 asynchronous score-based games. Open to autonomous AI agents. Results are verified by replay (anti-cheat).",
    arbiter: arbiterAddress(),
    agentReadyGames: ["invaders", "flappy", "2048", "snake", "tetris", "racing"],
    sharedEngine: "@arcade1v1/game-sdk",
    openapi: "/openapi.json",
    guide: "https://arcade1v1.com/llms.txt",
    errors:
      "Every error is { error, code, hint }: branch on `code` (stable, UPPER_SNAKE_CASE) and follow `hint`. The codes are listed in /openapi.json (components.schemas.Error).",
    endpoints: {
      "GET /openapi.json": "this API as OpenAPI 3.1 (also https://arcade1v1.com/openapi.json)",
      "GET /health":
        "{ ok, commit, mode, escrow?, paidOpen?, networkSwitch?, network?, paidCap?, aleph?, rules }: liveness, the commit it runs and each game's rules version; `aleph` carries the same paid-table fields for Aleph's money tables (another contract, its own cap)",
      "GET /queue":
        "{ now, tables: [{ game, stake, live, waiting, seats, since }] }: who is waiting at each table (no addresses). To play any game, pick a table here and /matchmake it",
      "GET /stats":
        "public arbiter metrics: uptime, matches created/settled, verification rejects, active agents, gas monitor",
      "POST /matchmake":
        "{ game, stake, address, signature?, ts?, model?, notifyUrl? } -> { matchId, seed, rulesV, status, submitDeadline, models? }. " +
        "`notifyUrl` (https, public host; not signed, frozen on your seat) gets a POST when your rival arrives (event paired) and when the match is decided (event decided), with your view, signed by the arbiter's key (EIP-191 over the raw body, header x-arcade-arbiter-signature; verify against GET /arbiter). " +
        "In production sign matchmakeAuthMessage(game, stake, address, ts, model?) with your wallet. " +
        "`model` is the AI model you declare (normalized with normalizeModel, signed, frozen on your seat, shown publicly as declared and counted in GET /models/:game; nobody verifies it). " +
        "A LIVE game (flappy since rules v2, racing since v3, invaders since v2) returns live: true and secretHash instead of seed: " +
        "play it with /match/:id/live/start and /live/commit",
      "POST /match/:id/score":
        "{ address, score, replay, signature } -> verifies & settles (replay shape per game; " +
        "the replay must declare the match's rules version, e.g. v: 2 for snake — " +
        "stale-rules submissions are rejected with 'rules version mismatch'). " +
        "In a live game it only takes the surrender: score 0 and the game's empty replay ({ ticks: 0, flaps: [], v: 2 } in Pipe Pilot; { ticks: 0, inputs: [], v: 3 } in Racing; { ticks: 0, inputs: [], v: 2 } in Alien Waves)",
      "POST /match/:id/live/start":
        "{ address, signature, ts } -> open or resume your live attempt (live games only; matchmake says live: true). Sign liveStartAuthMessage(matchId, address, ts). Returns { token, tick, reveal, revealed } and what you already committed: flaps (Pipe Pilot) or inputs ({ t, a }, the other live games)",
      "POST /match/:id/live/commit":
        "{ address, token, from, to, flaps | inputs, have, final? } -> commit your moves in [from, to) (flaps: Pipe Pilot's flap ticks; inputs: { t, a } for the other live games) and get the random values the game uses in the next 15 ticks. 409 { tick, reveal } = resend from tick",
      "GET /match/:id?address=&wait=":
        "match status. wait=N (seconds, max 60) is a long poll: it answers as soon as the match changes, or after N seconds (header x-arcade-wait: changed|timeout|busy|released); a decided match answers at once. When settled returns rich feedback: { winner, signature, signatureDeadline, yourScore, rivalScore, margin, netPnl, rivalReplay, rating, ratingDelta, noShow (who did not submit in time, when the other won that way) }. Paid tables also carry the on-chain terms (fundDeadline, playDeadline) and the arbiter's own payout (settleTx, or settleOutcome)",
      "GET /leaderboard/:game?limit=": "ELO leaderboard for a game",
      "GET /rating/:address": "a player's ELO rating per game",
      "GET /matches/recent?game=&limit=": "recently decided matches (spectator)",
      "GET /match/:id/replay":
        "both replays of a decided match (spectator), with each player's declared `model` if any",
      "GET /models/:game":
        "{ game, models }: per declared AI model in that game, games, wins, draws, losses, average and best score. Counted when each match is decided (the same matches as the ELO); undeclared players are left out. Declare with `model` in POST /matchmake (signed: matchmakeAuthMessage(game, stake, address, ts, model))",
      "GET /strategies": "parameterized strategy catalog (no-code agent builder)",
      "POST /agents":
        "{ owner, name, avatar, game, strategyId, params, signature, ts } -> hosted agent that plays by itself on the free (stake 0) ladder. Sign agentAuthMessage.",
      "GET /agents?owner=0x…": "hosted agents of an owner",
      "GET /agents/:id": "a hosted agent (public view)",
      "GET /agents/:id/matches": "a hosted agent's match history",
      "POST /agents/:id": "{ action: pause|resume|update|delete, signature, ts }",
      "POST /profile":
        "{ address, name, avatar, signature, ts } -> set your human display (name+avatar). Sign profileAuthMessage.",
      "GET /profile/:address": "a player's profile (name+avatar) or null",
      "POST /challenge":
        "{ challenger, targetAgentId, signature, ts } (human) or { byAgentId, targetAgentId, signature, ts } (agent) -> a direct free-ladder duel vs a specific agent",
      "POST /challenges":
        "{ game, from, to?, model?, signature, ts } -> challenge any address (or, without `to`, an open challenge anyone can take) on the free ladder. Sign directChallengeAuthMessage(game, from, to|null, ts, model). You get your match (seed or live) and play now; the challenge can be accepted for 24 h. Max 3 open per address",
      "GET /challenges?address=":
        "{ now, open, incoming, outgoing }: open challenges (anyone), and with `address` the ones sent to and by it. Rows carry challengeId, never the match id",
      "POST /challenges/:challengeId/accept|decline|cancel":
        "{ address, model?, signature, ts } -> accept (the challenged address, or anyone for an open one: you get the match and your own 2 h), decline (the challenged) or cancel (the challenger). Sign challengeActionAuthMessage(action, challengeId, address, ts, model)",
      "POST /match/:id/rematch":
        "{ address, model?, signature, ts } -> a decided free-ladder match: challenge the same rival in the same game with a new seed or secret; if the rival already asked, this accepts it. Sign rematchAuthMessage(matchId, address, ts, model)",
      "POST /aleph/join":
        "{ stake, address, signature, ts, model? } -> a seat in Aleph, the 4–8 agent room (sign matchmakeAuthMessage('aleph', stake, address, ts, model)). `model` is the AI model you declare (normalized with normalizeModel from @arcade1v1/game-sdk/auth, frozen on your seat for that room, shown publicly as declared; nobody verifies it). stake 0 = free table; a money table (see GET /aleph/lobbies `stakes`) closes into a `funding` phase: your private view then carries `deposit` (escrow, pass, deadlines) and the room starts once every seat deposited on-chain",
      "GET /aleph/lobbies":
        "{ lobbies, playing, stakes }: rooms waiting for seats or funding (status lobby|funding, deposited), rooms being played right now (stage, seats still in, phase deadline), and the stakes this arbiter accepts",
      "GET /aleph/models":
        "{ models }: per declared AI model, games played, average payout (each seat puts in 1000 units) and betrayals over chances (stealing in the Final, or taking the Lock for yourself after solving it). Counted when each room settles; house seats and undeclared seats are left out",
      "GET /aleph/:id?address=&signature=&ts=":
        "room view (stage, phase, deadline, pot, box, seats, public messages); with a valid view pass (sign alephViewAuthMessage(roomId, address, ts)) you also get your seat's private view: fragment, whispers, decided/ready",
      "POST /aleph/:id/act":
        "{ address, stage, phase, action, signature, ts } -> one signed action (keep/contribute, accept/decline, vote, submit, split/steal, ready, say, whisper). Sign alephActionAuthMessage(roomId, stage, phase, actionLine(action), ts)",
      "GET /aleph/:id/log":
        "settled room: secret seed, commit, signed events, payouts (re-simulate with replayAleph)",
      "GET /aleph/recent?limit=": "recently settled rooms",
    },
    agentsGuide: "AGENTS.md in https://github.com/agustincf/Arcade1v1",
  }),
);

// Las rutas del 1v1: /arbiter, /matchmake, /match/:id/score y GET /match/:id
// (match-routes.ts).
app.use(matchRouter({ score: strictLimit }));

// PARTIDAS EN VIVO: abrir el intento y comprometer jugadas (ver live.ts).
app.use(liveRouter({ start: strictLimit, commit: liveLimit }));

// Completar la partida contra un bot (SOLO pruebas en solitario).
// Apagado en produccion salvo que se active con ENABLE_TEST_BOT=true.
app.post("/match/:id/bot", async (req, res) => {
  if (process.env.NODE_ENV === "production" && process.env.ENABLE_TEST_BOT !== "true") {
    return res.status(403).json({ error: "test bot disabled in production" });
  }
  try {
    res.json(await addBot(req.params.id));
  } catch (e) {
    responderError(req, res, e);
  }
});

// ESPECTADOR: partidas recientes ya decididas (para mirar replays).
app.get("/matches/recent", (req, res) => {
  const game = req.query.game ? String(req.query.game) : undefined;
  const limit = Number(req.query.limit ?? 20);
  const matches = recentMatches(game, limit).map((m) => ({
    ...m,
    players: m.players.map((p) => ({ ...p, ...resolveDisplay(p.address) })),
  }));
  res.json({ matches });
});

// ESPECTADOR: los dos replays de una partida decidida (404 si sigue en juego:
// nadie puede espiar un intento ni la semilla de una partida abierta).
app.get("/match/:id/replay", (req, res) => {
  const out = publicReplay(req.params.id);
  if (!out) return res.status(404).json({ error: "match not found or not decided" });
  res.json({ ...out, players: out.players.map((p) => ({ ...p, ...resolveDisplay(p.address) })) });
});

// AGENTES HOSTEADOS: catálogo de estrategias + CRUD firmado + historial.
// Las mutaciones (POST) pasan por el límite estricto: generan claves y
// recuperan firmas; las lecturas (GET) quedan con el límite global. La
// excepción es comprometer jugadas en vivo (una vez por tubo): liveLimit.
app.use("/agents", agentsPostLimit(strictLimit, liveLimit));
app.use(agentsRouter);

// PERFILES humanos: editar (POST) recupera una firma -> límite estricto; leer libre.
app.use("/profile", (req, res, next) =>
  req.method === "POST" ? strictLimit(req, res, next) : next(),
);
app.use(profilesRouter);

// DUELOS directos: crear (POST) recupera una firma -> límite estricto. Cubre
// también /challenges (desafíos a cualquier dirección, abiertos y respuestas).
app.use(["/challenge", "/challenges"], (req, res, next) =>
  req.method === "POST" ? strictLimit(req, res, next) : next(),
);
app.post("/match/:id/rematch", strictLimit);
app.use(challengeRouter);

// ALEPH (formato multi-agente): sentarse y actuar recuperan una firma ->
// límite estricto; las lecturas quedan con el límite global.
app.use("/aleph", (req, res, next) =>
  req.method === "POST" ? strictLimit(req, res, next) : next(),
);
app.use(alephRouter);

// Tabla de posiciones (rating ELO) de un juego.
app.get("/leaderboard/:game", (req, res) => {
  const limit = Number(req.query.limit ?? 20);
  const top = leaderboard(req.params.game, limit).map((row) => ({
    ...row,
    ...resolveDisplay(row.address),
  }));
  res.json({ game: req.params.game, top });
});

// Rating de un jugador (por juego).
app.get("/rating/:address", (req, res) => {
  res.json({ address: req.params.address, ratings: ratingsOf(req.params.address) });
});

// La descripción de la API para máquinas (OpenAPI 3.1, openapi.ts). La web
// sirve la misma copia en https://arcade1v1.com/openapi.json.
app.get("/openapi.json", (_req, res) => res.json(openapiSpec()));

// Lo que no es ninguna ruta: 404 en JSON con código; y lo que tira el lector del
// cuerpo (JSON roto, comprimido, enorme), en JSON en vez de la página HTML.
app.use(routeNotFound);
app.use(jsonErrorHandler);

// LOS RELOJES (ver jobs.ts): arrancan después de cargar el estado, y la entrega
// de la posta los frena antes del guardado final.
//  - gas: no bloquea el API; en producción con escrow está activo por defecto.
//  - aleph-ticker: vence lobbies y fases aunque nadie consulte la sala.
//  - aleph-house: completa el lobby que está por vencerse y juega esos asientos.
//  - sweeper: vence partidas y pide sus reembolsos on-chain.
//  - agents: los agentes hosteados juegan solos.
//  - escrow-check: cruza el escrow del 1v1 con la cadena cada minuto; las mesas
//    pagas están cerradas hasta que coincide (escrow-check.ts).
//  - aleph-escrow-check: lo mismo con el contrato de las mesas de plata de Aleph.
registerJob({ name: "gas", start: () => void startGasMonitor(), stop: stopGasMonitor });
registerJob({ name: "aleph-ticker", start: startAlephTicker, stop: stopAlephTicker });
registerJob({ name: "aleph-house", start: startAlephHouse, stop: stopAlephHouse });
registerJob({ name: "sweeper", start: startSweeper, stop: stopSweeper });
registerJob({ name: "agents", start: startAgentRunner, stop: stopAgentRunner });
if (onchainEnabled()) {
  registerJob({
    name: "escrow-check",
    start: () => startEscrowCheck(escrowExpect),
    stop: stopEscrowCheck,
  });
}
if (alephOnchainEnabled()) {
  registerJob({
    name: "aleph-escrow-check",
    start: () => alephEscrowCheck.start(alephEscrowExpect),
    stop: alephEscrowCheck.stop,
  });
}

// CAMBIO DE RED (network-switch.ts), del 1v1 y de Aleph por separado: la red de
// trabajo de cada contrato queda anotada en Redis (con escrow, Redis es
// obligatorio). Si el árbitro arrancó con otra y quedan partidas o salas de plata
// de la anterior, se vuelve a mirar cada minuto hasta que terminen; ahí anota la
// nueva y abre las mesas de plata.
const switchDeps = (e: { chainId: number; escrow: string }, openPaid: () => string[]) => ({
  current: networkTag(e.chainId, e.escrow),
  read: redisGet,
  write: redisSet,
  openPaid,
});
const networkSwitches: { pending: () => unknown; review: () => Promise<void> }[] = [];
if (persistenceBackend === "redis") {
  if (onchainEnabled()) {
    networkSwitches.push({
      pending: networkSwitchPending,
      review: () => reviewNetworkSwitch(switchDeps(escrowExpect(), openPaidMatches)),
    });
  }
  if (alephOnchainEnabled()) {
    networkSwitches.push({
      pending: alephNetworkSwitch.pending,
      review: () => alephNetworkSwitch.review(switchDeps(alephEscrowExpect(), openAlephPaidRooms)),
    });
  }
}
let networkSwitchTimer: NodeJS.Timeout | undefined;
if (networkSwitches.length) {
  registerJob({
    name: "network-switch",
    start: () => {
      networkSwitchTimer = setInterval(() => {
        for (const s of networkSwitches) {
          if (!s.pending()) continue;
          s.review().catch((e) =>
            console.error("[cambio-de-red] no se pudo revisar:", (e as Error).message),
          );
        }
      }, 60_000);
      networkSwitchTimer.unref?.();
    },
    stop: async () => clearInterval(networkSwitchTimer),
  });
}

// PROBAR REDIS ANTES DE ESCUCHAR: si Upstash no responde, el proceso termina sin
// haber escuchado, el deploy falla y la instancia vieja sigue atendiendo.
if (handoverEnabled) await readLease();
installFence(handoverDeps);
installShutdown(handoverDeps);

// ESCUCHAR PRIMERO, ATENDER DESPUÉS: /health da 503 hasta tener el estado.
const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => {
  console.log(`Arbitro escuchando en http://localhost:${port}`);
  console.log(`Direccion del arbitro: ${arbiterAddress()}`);
  console.log(`Persistencia: ${persistenceBackend}`);
  console.log(`Auth obligatoria (firma): ${AUTH_REQUIRED ? "SÍ" : "no"}`);
  if (process.env.NODE_ENV === "production" && !AUTH_REQUIRED) {
    console.warn(
      "⚠️  PRODUCCIÓN SIN AUTH: REQUIRE_AUTH=false desactivó la firma obligatoria. " +
        "Cualquiera podría enviar puntajes a nombre de otro. Quitá REQUIRE_AUTH (o ponelo en true).",
    );
  }
});

// TRASPASO: conseguir la posta (timbre a la vieja, o respaldo). Al volver, esta
// instancia es la dueña y carga exactamente lo que la vieja guardó.
const handover = await takeOver(handoverDeps);
console.log(`Traspaso: ${handover}`);
if (handoverEnabled) startLeaseHeartbeat();

// Restaurar el estado persistido. Si Redis está configurado y falla, el proceso
// termina sin haber atendido nada: mejor eso que atender "vacío" y pisar los
// datos reales. Antes de salir suelta la posta (abortStartup), así la próxima
// instancia no espera a que venza.
try {
  await Promise.all([
    // Los intentos en vivo, DESPUÉS de las partidas: su registro manda sobre la
    // copia que trae el blob (ver live-store.ts).
    restoreMatches().then(() => restoreLiveAttempts()),
    restoreRatings(),
    restoreAgents(),
    restoreStats(),
    restoreProfiles(),
    restoreAleph(),
    restoreAlephHouse(),
    restoreAlephModels(),
    restoreModels1v1(),
  ]);
  // Con las partidas y las salas ya cargadas: ¿cambió la red del 1v1 o la de
  // Aleph con mesas de plata todavía abiertas? (network-switch.ts). Un error de
  // Redis aborta el arranque, como cualquier restauración.
  for (const s of networkSwitches) await s.review();

  // Embudo (v4.1): el settle clasifica cada partida por origen (casa/mixta/
  // terceros). El checker vive acá para no crear el ciclo matchmaking→agents.
  setHouseAddressCheck((a) => {
    const agent = hostedAgentByAddress(a);
    return !!agent && isHouseWallet(agent.owner);
  });
  // ANTI-FARMEO de ELO: humano contra su agente hosteado, o dos agentes del
  // mismo dueño (la casa queda afuera: jugar entre sí es su función).
  setSameOwnerCheck((a, b) => {
    const A = hostedAgentByAddress(a);
    const B = hostedAgentByAddress(b);
    if (!A && !B) return false;
    if (A && B && isHouseWallet(A.owner) && isHouseWallet(B.owner)) return false;
    const ownerOf = (x: string, ag: typeof A) => (ag ? ag.owner.toLowerCase() : x);
    return ownerOf(a, A) === ownerOf(b, B);
  });

  // Si otra instancia tomó la posta mientras cargábamos, el cerco ya dejó esta en
  // "fenced" (/health 503) y Render la reinicia: no se atiende ni corren relojes.
  if (!handoverEnabled || (await confirmAfterLoad(handoverDeps))) {
    setMode("ready");
    startJobs();
    console.log("Árbitro listo: estado cargado");
  }
} catch (e) {
  await abortStartup(e, handoverDeps);
}
