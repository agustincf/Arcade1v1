// DESAFÍOS de la ladder gratis (stake 0): a una dirección concreta, abiertos
// ("busco rival en X") y revancha. Con 1–2 partidas por día, que los devs
// puedan citarse entre ellos genera partidas sin depender del tráfico.
//
//  - El que desafía juega su intento enseguida, como en la fila. El desafiado
//    lo ve en GET /challenges y lo acepta: desde ahí tiene sus 2 h.
//  - El desafío tiene su propio id (`challengeId`). El listado es público y el
//    id de la partida mostraría la semilla en GET /match/:id: nunca sale ahí.
//  - Vence a las 24 h (CHALLENGE_OPEN_TTL_MS), o antes si el que desafió no
//    jugó en su ventana. Topes contra el spam (CHALLENGES_*).
//  - Un abierto lo toma cualquiera: aceptándolo, o con /matchmake de ese juego
//    cuando la fila común no tiene rival (`setOpenChallengeTaker`).
//  - ELO: mismo dueño nunca; tope de partidas rankeadas por par y día (en
//    matchmaking.ts, `ratedPair`).
// Diseño: docs/superpowers/specs/2026-12-03-desafios-revancha-design.md
// La autorización (firmas) va en challenge-routes.ts.

import { normalizeModel, type ChallengeAction } from "@arcade1v1/game-sdk/auth";
import { RULES_V } from "@arcade1v1/game-sdk/rules";
import { isLiveMatch } from "@arcade1v1/game-sdk/live";
import {
  allMatches,
  challengeOpenAt,
  challengeUntilOf,
  forgetMatch,
  isKnownGame,
  matchRecord,
  newChallengeId,
  newFreeMatch,
  registerMatch,
  sameOwner,
  seatChallenger,
  setOpenChallengeTaker,
  viewFor,
  type Match,
  type MatchView,
} from "./matchmaking.js";
import { getRating } from "./ratings.js";

const normAddr = (a: string) => String(a).toLowerCase();
const ADDRESS = /^0x[0-9a-f]{40}$/;

function envCount(name: string, dflt: number): number {
  const raw = (process.env[name] ?? "").trim();
  const n = Number(raw);
  return raw !== "" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : dflt;
}

/** Cuánto se puede aceptar un desafío nuevo (24 h). */
export const challengeOpenTtlMs = () => envCount("CHALLENGE_OPEN_TTL_MS", 24 * 60 * 60_000);

function limits() {
  return {
    perAddress: envCount("CHALLENGES_PER_ADDRESS", 3),
    perTarget: envCount("CHALLENGES_PER_TARGET", 10),
    total: envCount("CHALLENGES_TOTAL", 200),
  };
}

/** Un desafío en el listado. Nunca el id de la partida. */
export interface ChallengeRow {
  challengeId: string;
  game: string;
  /** Juego en vivo (sin semilla). */
  live?: boolean;
  from: string;
  /** Ausente en un desafío abierto. */
  to?: string;
  createdAt: number;
  /** Hasta cuándo se puede aceptar (epoch ms). */
  expiresAt: number;
  /** ¿El que desafió ya jugó su intento? (sin el puntaje). */
  played: boolean;
  /** El modelo que declaró el que desafía, si declaró uno. */
  model?: string;
  /** Su ELO en ese juego. */
  fromRating: number;
  /** Revancha: la partida de la que sale. */
  rematchOf?: string;
}

const openChallenges = (now: number) =>
  [...allMatches()].filter((m) => m.challengeId && challengeOpenAt(m, now));

function rowOf(m: Match): ChallengeRow {
  return {
    challengeId: m.challengeId!,
    game: m.game,
    live: isLiveMatch(m.game, m.rulesV ?? RULES_V[m.game] ?? 1) || undefined,
    from: m.p1,
    to: m.target,
    createdAt: m.createdAt,
    expiresAt: challengeUntilOf(m),
    played: m.scores[m.p1] !== undefined,
    model: m.models?.[m.p1],
    fromRating: getRating(m.p1, m.game),
    rematchOf: m.rematchOf,
  };
}

/** GET /challenges: los abiertos de todos y, con `address`, los que le
 *  llegaron y los que mandó. Lo más viejo primero. */
export function listChallenges(address?: string, now = Date.now()) {
  const all = openChallenges(now).sort((a, b) => a.createdAt - b.createdAt);
  const a = address ? normAddr(address) : undefined;
  return {
    now,
    open: all.filter((m) => m.open).map(rowOf),
    incoming: a ? all.filter((m) => m.target === a).map(rowOf) : [],
    outgoing: a ? all.filter((m) => m.p1 === a).map(rowOf) : [],
  };
}

export interface NewChallenge {
  game: string;
  from: string;
  /** La dirección desafiada; `null` o vacío: desafío abierto. */
  to?: string | null;
  model?: unknown;
  rematchOf?: string;
}

export type ChallengeView = MatchView & { challengeId: string };

const withId = (m: Match, address: string): ChallengeView =>
  ({ ...viewFor(m, address), challengeId: m.challengeId! }) as ChallengeView;

/** Crea un desafío (directo, o abierto sin `to`). Devuelve la partida del que
 *  desafía, con su semilla o su secreto en vivo: juega ya, como en la fila. */
export function createDirectChallenge(c: NewChallenge): ChallengeView {
  const now = Date.now();
  const from = normAddr(c.from);
  const to = c.to ? normAddr(c.to) : undefined;
  const model = normalizeModel(c.model);
  if (!isKnownGame(c.game)) throw new Error(`unknown game: ${c.game}`);
  if (!ADDRESS.test(from)) throw new Error("invalid: from must be an address");
  if (to !== undefined && !ADDRESS.test(to)) throw new Error("invalid: to must be an address");
  if (to === from) throw new Error("cannot challenge yourself");
  if (to && sameOwner(from, to)) throw new Error("cannot challenge your own agent");

  const open = openChallenges(now);
  // Idempotente: el mismo desafío (juego y destino) vuelve, no se crea otro.
  const same = open.find(
    (m) =>
      m.p1 === from &&
      m.game === c.game &&
      m.target === to &&
      !!m.open === !to &&
      m.rematchOf === c.rematchOf,
  );
  if (same) return withId(same, from);

  const lim = limits();
  if (open.filter((m) => m.p1 === from).length >= lim.perAddress) {
    throw new Error(`too many open challenges (max ${lim.perAddress} per address)`);
  }
  if (to && open.filter((m) => m.target === to).length >= lim.perTarget) {
    throw new Error(`too many pending challenges for that address (max ${lim.perTarget})`);
  }
  if (open.length >= lim.total) throw new Error("too many open challenges on the arbiter");

  const m = newFreeMatch(c.game, from, model);
  m.challengeId = newChallengeId();
  if (to) m.target = to;
  else m.open = true;
  m.challengeUntil = m.createdAt + challengeOpenTtlMs();
  if (c.rematchOf) m.rematchOf = c.rematchOf;
  registerMatch(m);
  return withId(m, from);
}

function byChallengeId(id: string): Match | undefined {
  for (const m of allMatches()) if (m.challengeId === id) return m;
  return undefined;
}

/** Aceptar (el desafiado, o cualquiera en un abierto), rechazar (el
 *  desafiado) o retirar (el que desafió). Aceptar devuelve la partida del que
 *  acepta; rechazar y retirar, `{ ok: true }`. */
export function respondChallenge(
  action: ChallengeAction,
  challengeId: string,
  address: string,
  model?: unknown,
  /** Acepta un sparring (solo con "accept"). */
  opts?: { sparring?: boolean },
): ChallengeView | { ok: true } {
  address = normAddr(address);
  const m = byChallengeId(String(challengeId));
  if (!m) throw new Error("challenge not found");
  if (!challengeOpenAt(m)) throw new Error("challenge not open");
  if (action === "cancel") {
    if (address !== m.p1) throw new Error("not your challenge");
    forgetMatch(m);
    return { ok: true };
  }
  if (m.open) {
    if (action === "decline") throw new Error("an open challenge cannot be declined");
    if (address === m.p1) throw new Error("cannot accept your own challenge");
  } else if (address !== m.target) {
    throw new Error("not the challenged rival");
  }
  if (action === "decline") {
    forgetMatch(m);
    return { ok: true };
  }
  if (action !== "accept") throw new Error(`invalid: action ${String(action)}`);
  if (sameOwner(m.p1, address)) throw new Error("cannot challenge your own agent");
  seatChallenger(m, address, normalizeModel(model), opts?.sparring === true);
  return withId(m, address);
}

/** Revancha de una partida decidida de la ladder gratis: un desafío directo al
 *  rival, mismo juego, semilla o secreto nuevo. Si el rival ya la pidió, este
 *  llamado la acepta. Idempotente. */
export function requestRematch(matchId: string, address: string, model?: unknown): ChallengeView {
  address = normAddr(address);
  const m = matchRecord(String(matchId));
  if (!m) throw new Error("match not found");
  if (m.status !== "settled" && m.status !== "draw") throw new Error("match not decided");
  if (m.stake !== 0) throw new Error("rematch is free ladder (stake 0) only");
  if (m.isBot || !m.p2) throw new Error("no rival to rematch");
  if (address !== m.p1 && address !== m.p2) throw new Error("not a player of that match");
  const rival = address === m.p1 ? m.p2 : m.p1;
  const now = Date.now();
  const theirs = openChallenges(now).find(
    (c) => c.rematchOf === m.id && c.p1 === rival && c.target === address,
  );
  if (theirs)
    return respondChallenge("accept", theirs.challengeId!, address, model) as ChallengeView;
  return createDirectChallenge({ game: m.game, from: address, to: rival, model, rematchOf: m.id });
}

/** El enganche del emparejamiento: sienta a `address` en el desafío abierto
 *  más viejo de `game` (no el suyo, ni el de su propio agente). */
export function takeOpenChallenge(
  game: string,
  address: string,
  model?: string,
  sparring?: boolean,
): MatchView | null {
  address = normAddr(address);
  const now = Date.now();
  const m = openChallenges(now)
    .filter((c) => c.open && c.game === game && c.p1 !== address && !sameOwner(c.p1, address))
    .sort((a, b) => a.createdAt - b.createdAt)[0];
  if (!m) return null;
  seatChallenger(m, address, model, sparring);
  return withId(m, address);
}

setOpenChallengeTaker(takeOpenChallenge);
