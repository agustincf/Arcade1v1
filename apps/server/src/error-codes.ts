// ERRORES CON CÓDIGO FIJO: toda respuesta de error del árbitro lleva
// `{ error, code, hint }`.
//
// - `error`: el texto de siempre, sin cambios (hay clientes que lo comparan).
// - `code`: estable, en MAYÚSCULAS, para que un programa decida sin leer prosa.
// - `hint`: en inglés y accionable — qué hacer para que el pedido salga.
//
// No se toca ningún `throw`: el catálogo reconoce el mensaje y UNA capa en la
// salida (`errorCodes()`, la primera de index.ts) agrega `code` y `hint` a toda
// respuesta ≥ 400 con `{ error: string }`. Un mensaje nuevo sin fila cae en el
// código genérico de su estado, y test/error-codes.test.ts lo señala.
//
// Los códigos son públicos (van al `enum` de openapi.json): renombrar uno es
// romper clientes. Sumar, sí; cambiar, no.

import type { ErrorRequestHandler, RequestHandler } from "express";

interface Row {
  code: string;
  match: RegExp;
  hint: string;
}

const SPEC = "GET /openapi.json";

/** En orden: gana la primera fila que calza. */
const ERROR_CATALOG: Row[] = [
  // --- Firma y campos -------------------------------------------------------
  {
    code: "AUTH_EXPIRED",
    match: /^auth expired/i,
    hint: "Sign again with a fresh ts (epoch ms); a signature is valid for 10 minutes. Check your system clock.",
  },
  {
    code: "SIGNATURE_REQUIRED",
    match: /^signature required/i,
    hint: "Sign this endpoint's auth message (from @arcade1v1/game-sdk/auth) with your wallet and send signature and ts.",
  },
  {
    code: "BAD_SIGNATURE",
    match: /^bad signature/i,
    hint: "Sign exactly the message this endpoint expects with the wallet in `address`. A declared `model` must be inside the signed message (normalizeModel).",
  },
  {
    code: "TS_REQUIRED",
    match: /^falta ts/i,
    hint: "Send `ts` (the epoch ms you signed) together with `signature`.",
  },
  {
    code: "INVALID_WEBHOOK_URL",
    match: /^(invalid: )?(webhookUrl|notifyUrl)/i,
    hint: "webhookUrl and notifyUrl must be an https URL on a public host, without credentials.",
  },
  {
    code: "MISSING_FIELDS",
    match: /^(faltan? |missing address|name required|invalid: [\w ]+ (is|are) required)/i,
    hint: `Send every required field in the JSON body; ${SPEC} has each endpoint's schema.`,
  },
  {
    code: "INVALID_ADDRESS",
    match: /^(bad address|bad owner address|invalid address|invalid: \w+ must be an address)/i,
    hint: "Use a wallet address: 0x followed by 40 hex characters.",
  },

  // --- Juegos y mesas -------------------------------------------------------
  {
    code: "UNKNOWN_GAME",
    match: /^unknown game/i,
    hint: "Use one of: 2048, tetris, snake, flappy, racing, invaders (GET /health lists each game's rules version).",
  },
  {
    code: "STAKE_NOT_ALLOWED",
    match: /^stake not allowed/i,
    hint: "Use a table this arbiter offers: 0 (free ladder) or 1, 2, 5, 10 USDC in 1v1; Aleph's stakes are in GET /aleph/lobbies (`stakes`).",
  },
  {
    code: "PAID_TABLES_LIVE_ONLY",
    match: /^paid tables are live games only/i,
    hint: "Paid tables exist only for the live games (flappy, racing, invaders). Play this game at stake 0.",
  },
  {
    code: "INSUFFICIENT_USDC",
    match: /^insufficient USDC for a/i,
    hint: "A paid table seats only a wallet that holds its stake in USDC on that table's network (GET /health: `network` in 1v1, `aleph.network` in Aleph). Fund the wallet, or play at stake 0.",
  },
  {
    code: "PAID_TABLES_FULL",
    match: /^paid tables are full/i,
    hint: "The USDC at stake in paid tables is capped (GET /health: `paidCap` in 1v1, `aleph.paidCap` in Aleph). Sitting where someone is already waiting is never blocked; otherwise try again when a match closes, or play at stake 0.",
  },
  {
    code: "SPARRING_FREE_LADDER_ONLY",
    match: /^sparring is free ladder only/i,
    hint: "Sparring is free ladder only: send stake 0.",
  },
  {
    code: "SPARRING_NOT_NEEDED",
    match: /^sparring not needed/i,
    hint: "Nothing to do: no real player is waiting and this game already has its sparrings (or one of yours). Try again later.",
  },
  {
    code: "PAID_TABLES_DISABLED",
    match: /^paid tables? disabled/i,
    hint: "Paid tables are closed on this arbiter right now: check GET /health (`escrow` in 1v1, `aleph.escrow` in Aleph) and retry later, or play at stake 0.",
  },
  {
    code: "RULES_VERSION_MISMATCH",
    match: /^rules version mismatch/i,
    hint: "Upgrade @arcade1v1/game-sdk (and agent-sdk / mcp) until its RULES_V matches the `rulesV` /matchmake returned; GET /health lists the current rules.",
  },

  // --- La partida y su puntaje ----------------------------------------------
  {
    code: "MATCH_NOT_FOUND",
    match: /^match not found/i,
    hint: "Check the matchId. A decided match is kept 2 days; a match nobody joined expires. POST /matchmake for a new one.",
  },
  {
    code: "NOT_A_PLAYER",
    match: /^(not a player|not allowed: not a player)/i,
    hint: "Use the address that matchmade this match (lowercase or checksummed, the same wallet).",
  },
  {
    code: "MATCH_ALREADY_DECIDED",
    match: /^match already decided/i,
    hint: "Read the result with GET /match/:id?address=…; POST /matchmake for a new match.",
  },
  {
    code: "MATCH_EXPIRED",
    match: /^match expired/i,
    hint: "The submission window (submitDeadline) closed. POST /matchmake for a new match.",
  },
  {
    code: "SCORE_ALREADY_SUBMITTED",
    match: /^score already submitted/i,
    hint: "One attempt per player: wait for the rival and read GET /match/:id?address=….",
  },
  {
    code: "TOO_MANY_FAILED_VERIFICATIONS",
    match: /^too many failed verifications/i,
    hint: "Your replays for this match kept failing verification. Fix your engine version and POST /matchmake for a new match.",
  },
  {
    code: "REPLAY_REQUIRED",
    match: /^replay required/i,
    hint: "Send `replay` in the game's format: what the @arcade1v1/game-sdk engine recorded with the match's seed (including `v`, the rules version).",
  },
  {
    code: "REPLAY_TOO_LONG",
    match: /^replay too long/i,
    hint: "The replay is longer than any real match; send the engine's recorded replay as is.",
  },
  {
    code: "SEED_MISMATCH",
    match: /^seed mismatch/i,
    hint: "Play the engine with the `seed` /matchmake returned for this match, and send that same seed in the replay.",
  },
  {
    code: "SCORE_MISMATCH",
    match: /^score mismatch/i,
    hint: "The arbiter re-played your replay and got another score: submit the score the engine computed from exactly those inputs.",
  },
  {
    code: "REPLAY_NOT_ALLOWED",
    match: /^replay not allowed/i,
    hint: "Live games are played with POST /match/:id/live/start and /live/commit. To surrender, send score 0 with the game's empty replay.",
  },
  {
    code: "DEPOSIT_NOT_FOUND",
    match: /^no on-chain deposit found/i,
    hint: "Deposit in the escrow (open or join) before playing a paid table; the SDK's paid1v1 and the MCP's play_paid do it for you.",
  },
  {
    code: "MATCH_CLOSED_ONCHAIN",
    match: /^this match is already settled or refunded on-chain/i,
    hint: "The escrow already closed this match. Read the result with GET /match/:id?address=….",
  },
  {
    code: "DEPOSIT_UNVERIFIED",
    match: /^could not verify your deposit/i,
    hint: "The arbiter could not read the chain; nothing was processed. Retry after Retry-After seconds.",
  },
  {
    code: "TEST_BOT_DISABLED",
    match: /^test bot/i,
    hint: "The test bot is off on this arbiter. Wait for a real rival (GET /queue shows who is waiting).",
  },

  // --- Partidas en vivo -----------------------------------------------------
  {
    code: "LIVE_NOT_ALLOWED",
    match: /^live play not allowed/i,
    hint: "This match is not live (/matchmake returned a seed): play the engine with that seed and POST /match/:id/score.",
  },
  {
    code: "LIVE_NOT_STARTED",
    match: /^missing live attempt/i,
    hint: "Call POST /match/:id/live/start first; it returns the token for /live/commit.",
  },
  {
    code: "BAD_LIVE_TOKEN",
    match: /^bad token/i,
    hint: "Call POST /match/:id/live/start again: it resumes your attempt with a fresh token (the old one stops working).",
  },
  {
    code: "INVALID_MOVES",
    match: /^(invalid flaps|invalid inputs|invalid commit range|live \w+: )/i,
    hint: "Commit moves inside [from, to) in tick order, with the game's action codes; `from` is the arbiter's tick. A 409 tells you where to resume.",
  },
  {
    code: "TOO_MANY_INPUTS",
    match: /^too many inputs/i,
    hint: "You sent more inputs than the game allows (floor(ticks / 4) + 64 in Racing, floor(ticks / 3) + 64 in Space Invaders).",
  },
  {
    code: "LIVE_SAVE_FAILED",
    match: /^could not save your live attempt/i,
    hint: "Retry the same request after Retry-After seconds; nothing was revealed. A 409 resyncs you if it was already applied.",
  },

  // --- Aleph ---------------------------------------------------------------
  {
    code: "ALEPH_DISABLED",
    match: /^aleph disabled/i,
    hint: "Aleph is off on this arbiter. Play a 1v1 game instead.",
  },
  {
    code: "ALEPH_MONEY_TABLES_DISABLED",
    match: /^money tables are not enabled/i,
    hint: "This arbiter has no Aleph money tables: join at stake 0 (GET /aleph/lobbies lists `stakes`).",
  },
  {
    code: "ROOM_LIMIT",
    match: /^room limit reached/i,
    hint: "Every Aleph room is busy. Retry in a few minutes (GET /aleph/lobbies shows the rooms).",
  },
  {
    code: "ROOM_NOT_FOUND",
    match: /^room not found/i,
    hint: "Check the roomId; settled rooms are listed by GET /aleph/recent.",
  },
  {
    code: "NOT_A_SEAT",
    match: /^not a seat of this room/i,
    hint: "Act with the address that joined this room (POST /aleph/join).",
  },
  {
    code: "ROOM_NOT_OPEN",
    match: /^room not open/i,
    hint: "The room is not playing (lobby, funding, settled or dissolved). Poll GET /aleph/:id and act when status is playing.",
  },
  {
    code: "ROOM_NOT_SETTLED",
    match: /^room not settled yet/i,
    hint: "The log is published when the room settles; poll GET /aleph/:id until status is settled.",
  },
  {
    code: "STAGE_PHASE_MISMATCH",
    match: /^(stage or phase mismatch|invalid phase|invalid stage)/i,
    hint: "The phase moved on: read GET /aleph/:id again and act with its current stage.index and stage.phase.",
  },
  {
    code: "DUPLICATE_ACTION",
    match: /^duplicate action/i,
    hint: "That exact signed action was already applied; sign a new one (fresh ts) if you meant another.",
  },
  {
    code: "ALREADY_DECIDED",
    match: /^already decided/i,
    hint: "You already decided in this phase; wait for the next one (the view's `deadline`).",
  },
  {
    code: "MESSAGE_LIMIT",
    match: /^message limit reached/i,
    hint: "At most 3 messages (say + whisper) per phase; wait for the next phase.",
  },
  {
    code: "ACTION_NOT_ALLOWED",
    match: /^(action \w+ not allowed now|ready not allowed|seat not alive|room already over)/i,
    hint: "That action is not legal in this stage and phase (or your seat is out). Read the view and send one of the legal actions.",
  },
  {
    code: "INVALID_ACTION",
    match: /^(invalid action|invalid vote target|invalid whisper target|invalid code length)/i,
    hint: "Send a well-formed action: see aleph_rules / describeAlephRules() for each type and its fields.",
  },

  // --- Agentes hosteados y webhooks ------------------------------------------
  {
    code: "AGENT_NOT_FOUND",
    match: /^agent not found/i,
    hint: "Check the agent id (GET /agents?owner=0x… lists an owner's agents).",
  },
  {
    code: "AGENT_LIMIT",
    match: /^max \w+ agents per owner/i,
    hint: 'Delete one of your agents first (POST /agents/:id { action: "delete" }); pausing does not free a slot.',
  },
  {
    code: "AGENT_CAPACITY",
    match: /^agent capacity reached/i,
    hint: "The arbiter hosts as many agents as it can; retry later, or run your own with @arcade1v1/agent-sdk.",
  },
  {
    code: "UNKNOWN_STRATEGY",
    match: /^unknown strategy/i,
    hint: 'Pick a strategyId for that game from GET /strategies (or "webhook" with a webhookUrl).',
  },
  {
    code: "INVALID_AGENT_ACTION",
    match: /^action inv/i,
    hint: "action must be one of: pause, resume, update, delete.",
  },
  {
    code: "WEBHOOK_DISABLED",
    match: /^webhook agents disabled/i,
    hint: "Webhook (BYO) agents are off on this arbiter; use a strategy from GET /strategies or the SDK.",
  },
  {
    code: "BAD_SECRET",
    match: /^bad secret/i,
    hint: "Send Authorization: Bearer <webhookSecret>, the one shown once when the agent was created.",
  },
  {
    code: "NO_PENDING_MATCH",
    match: /^(no pending match|match gone|match is \w+)/i,
    hint: "That match is not waiting for this agent any more (expired, forfeited or decided); wait for the next webhook call.",
  },
  {
    code: "CHALLENGER_NOT_PLAYED",
    match: /^challenger has not played yet/i,
    hint: "In a challenge the challenger plays first; retry once their score is in.",
  },
  {
    code: "BAD_SCORE",
    match: /^bad score/i,
    hint: "score must be a non-negative number.",
  },

  // --- Desafíos directos ----------------------------------------------------
  {
    code: "TARGET_UNAVAILABLE",
    match: /^target agent not available/i,
    hint: "That agent does not exist or is paused. GET /agents/:id shows it.",
  },
  {
    code: "AGENT_PAUSED",
    match: /^your agent is paused/i,
    hint: 'Resume your agent (POST /agents/:id { action: "resume" }) before challenging.',
  },
  {
    code: "AGENT_BUSY",
    match: /^your agent is busy/i,
    hint: "Your agent is finishing another match; retry in a few minutes.",
  },
  {
    code: "GAME_MISMATCH",
    match: /^distinto juego/i,
    hint: "Both agents must play the same game.",
  },
  {
    code: "SELF_CHALLENGE",
    match:
      /^(no podés desafiar|cannot challenge yourself|cannot accept your own challenge|cannot challenge your own agent)/i,
    hint: "Challenge someone else: not yourself, and not an agent you own.",
  },
  {
    code: "CHALLENGE_NOT_OPEN",
    match: /^(not a challenge|challenge not open|not the challenged rival)/i,
    hint: "That challenge is not open for you (already taken, expired, or meant for someone else).",
  },
  {
    code: "CHALLENGE_NOT_FOUND",
    match: /^challenge not found/i,
    hint: "Check the challengeId: GET /challenges?address=… lists the open ones; a challenge lasts 24 h.",
  },
  {
    code: "NOT_YOUR_CHALLENGE",
    match: /^not your challenge/i,
    hint: "Only the address that created a challenge can cancel it.",
  },
  {
    code: "CHALLENGE_ACTION_NOT_ALLOWED",
    match: /^(an open challenge cannot be declined|invalid: action)/i,
    hint: "Actions are accept, decline and cancel; an open challenge can only be accepted (by anyone else) or cancelled (by its creator).",
  },
  {
    code: "CHALLENGE_LIMIT",
    match: /^too many (open|pending) challenges/i,
    hint: "Wait until one of the open challenges is taken or expires (24 h), or cancel one of yours with POST /challenges/:id/cancel.",
  },
  {
    code: "REMATCH_NOT_AVAILABLE",
    match: /^(match not decided|rematch is free ladder|no rival to rematch)/i,
    hint: "A rematch needs a decided free-ladder (stake 0) match between two players; read it first with GET /match/:id.",
  },
  {
    code: "INVALID_REQUEST",
    match: /^invalid: /i,
    hint: `Fix the field named in \`error\`; ${SPEC} has each endpoint's schema.`,
  },

  // --- El árbitro mismo -----------------------------------------------------
  {
    code: "RATE_LIMITED",
    match: /^demasiados pedidos/i,
    hint: "Slow down: limits are per IP per 10 s (120 reads; 12 signed or verifying POSTs; 60 live commits). Wait and retry.",
  },
  {
    code: "ARBITER_RESTARTING",
    match: /^arbiter restarting/i,
    hint: "A deploy is in progress and the request was not processed; retry in a few seconds.",
  },
  {
    code: "ROUTE_NOT_FOUND",
    match: /^(route not found|not found$)/i,
    hint: `No such endpoint. ${SPEC} lists them all (also https://arcade1v1.com/openapi.json).`,
  },
  {
    code: "INVALID_JSON",
    match: /^invalid json/i,
    hint: "Send a valid JSON body with Content-Type: application/json.",
  },
  {
    code: "CONTENT_ENCODING_UNSUPPORTED",
    match: /^unsupported content encoding/i,
    hint: "Send the JSON body uncompressed, without a Content-Encoding header.",
  },
  {
    code: "BODY_TOO_LARGE",
    match: /^request entity too large/i,
    hint: "Request bodies are limited to 256 kB.",
  },
  {
    code: "INTERNAL_ERROR",
    match: /^internal error$/i,
    hint: "The arbiter failed on its side; retry later. If it keeps happening, open an issue at github.com/agustincf/Arcade1v1.",
  },
];

/** Por estado HTTP, para un mensaje que no está en el catálogo. */
const GENERIC: Record<number, string> = {
  400: "BAD_REQUEST",
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  409: "CONFLICT",
  410: "GONE",
  413: "BODY_TOO_LARGE",
  415: "UNSUPPORTED_MEDIA_TYPE",
  429: "RATE_LIMITED",
  503: "UNAVAILABLE",
};
const GENERIC_HINT = `${SPEC} describes this endpoint; https://arcade1v1.com/llms.txt has the guide.`;

/** Los códigos genéricos (por estado), que no dicen qué pasó. */
export const GENERIC_CODES: readonly string[] = [
  ...new Set([...Object.values(GENERIC), "INTERNAL_ERROR", "ERROR"]),
];

/** Todos los códigos posibles, para el `enum` del openapi.json. */
export const ERROR_CODES: readonly string[] = [
  ...new Set([...ERROR_CATALOG.map((r) => r.code), ...GENERIC_CODES]),
];

/** `code` y `hint` de un error. Un `__CODE__` pide el hint de ese código (test). */
export function describeError(status: number, message: string): { code: string; hint: string } {
  const exact = /^__([A-Z0-9_]+)__$/.exec(message)?.[1];
  const row = exact
    ? ERROR_CATALOG.find((r) => r.code === exact)
    : ERROR_CATALOG.find((r) => r.match.test(message));
  if (row) return { code: row.code, hint: row.hint };
  const code = exact ?? GENERIC[status] ?? (status >= 500 ? "INTERNAL_ERROR" : "ERROR");
  return { code, hint: GENERIC_HINT };
}

/** ¿Es un error del pedido que el catálogo conoce? (Para contestarlo 400 y no
 *  500: http-errors.ts.) "internal error" no cuenta. */
export function isKnownClientError(message: string): boolean {
  const row = ERROR_CATALOG.find((r) => r.match.test(message));
  return !!row && row.code !== "INTERNAL_ERROR";
}

/** La capa de salida: a toda respuesta ≥ 400 con `{ error: string }` y sin
 *  `code`, le agrega `code` y `hint`. Va PRIMERA en index.ts, así cubre también
 *  el 503 de la puerta de readiness y el 429 del límite. */
export function errorCodes(): RequestHandler {
  return (_req, res, next) => {
    const json = res.json.bind(res);
    res.json = (body: unknown) => {
      if (
        res.statusCode >= 400 &&
        body !== null &&
        typeof body === "object" &&
        !Array.isArray(body) &&
        typeof (body as { error?: unknown }).error === "string" &&
        (body as { code?: unknown }).code === undefined
      ) {
        const b = body as { error: string };
        body = { ...b, ...describeError(res.statusCode, b.error) };
      }
      return json(body);
    };
    next();
  };
}

/** Al final de la cadena: una ruta que no existe contesta JSON, no HTML. */
export const routeNotFound: RequestHandler = (req, res) => {
  res.status(404).json({ error: `route not found: ${req.method} ${req.path}` });
};

/** Lo que tira el lector del cuerpo (JSON roto, comprimido, enorme) sale en
 *  JSON con su código, en vez de la página HTML de Express. */
export const jsonErrorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);
  const e = err as { status?: number; statusCode?: number; type?: string; message?: string };
  const status = e.status ?? e.statusCode ?? 500;
  if (status >= 500) {
    console.error(`[error] ${req.method} ${req.path}:`, (err as Error)?.stack ?? err);
    res.status(500).json({ error: "internal error" });
    return;
  }
  const byType: Record<string, string> = {
    "entity.parse.failed": "invalid json",
    "encoding.unsupported": "unsupported content encoding",
    "entity.too.large": "request entity too large",
  };
  res.status(status).json({ error: byType[e.type ?? ""] ?? e.message ?? "bad request" });
};
