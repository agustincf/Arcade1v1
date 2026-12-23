// Emparejamiento por orden de llegada + decision del resultado + firma.
// Modelo asincronico: el 2do en llegar se empareja con el 1ro; cada uno juega
// su intento (misma semilla) y al tener los dos puntajes se decide y se firma.

import { randomBytes, randomInt } from "node:crypto";
import { recoverMessageAddress, type Hex } from "viem";
import { arbiterAddress, resultSignedByArbiter, signResult, signSeat } from "./sign.js";
import { verify2048, type Replay2048 } from "@arcade1v1/game-sdk/g2048";
import { verifyTetris, type ReplayTetris } from "@arcade1v1/game-sdk/tetris";
import { verifyFlappy, type ReplayFlappy } from "@arcade1v1/game-sdk/flappy";
import { verifyRacing, type ReplayRacing } from "@arcade1v1/game-sdk/racing";
import { verifySnake, type ReplaySnake } from "@arcade1v1/game-sdk/snake";
import { verifyInvaders, type ReplayInvaders } from "@arcade1v1/game-sdk/invaders";
import { RULES_V } from "@arcade1v1/game-sdk/rules";
import {
  encodeLiveInputs,
  isLiveMatch,
  liveSecretHash,
  type LiveInput,
} from "@arcade1v1/game-sdk/live";
import { liveGameFor } from "@arcade1v1/game-sdk/live-games";
import {
  scoreAuthMessage,
  matchmakeAuthMessage,
  normalizeModel,
  MATCHMAKE_AUTH_TTL_MS,
} from "@arcade1v1/game-sdk/auth";
import {
  onchainEnabled,
  escrowAddress,
  chain,
  escrowChain,
  razonRechazoDeposito,
  DepositUnverifiedError,
  ONCHAIN_STATUS,
  ESCROW_REFUND_GRACE_S,
  type OnchainMatch,
} from "./onchain.js";
import { applyResult as applyElo, type RatingUpdate } from "./ratings.js";
import { recordMatchModels } from "./models-1v1.js";
import { emitMatchesChanged, onMatchesChanged } from "./match-events.js";
import { deliverNotice, validateNotifyUrl } from "./match-notify.js";
import { jsonMapStore } from "./persist.js";
import { authRequiredFor } from "./config-guard.js";
import { paidTableClosed, type EscrowExpect } from "./escrow-check.js";
import { chainIdFromEnv } from "./env.js";
import { forgetLiveAttempts, saveLiveAttempt, withLiveLock } from "./live-store.js";
import { recordMatchCreated, recordMatchSettled, recordVerificationRejected } from "./stats.js";

type Status = "waiting" | "ready" | "settled" | "draw";

// ANTI-TRAMPA: registro de verificadores por juego. Cada entrada sabe validar la
// forma del replay y RE-JUGARLO de forma determinística para obtener el puntaje
// real. Es la ÚNICA lista de juegos válidos del árbitro: si un juego no está acá,
// no se acepta (default-deny) -> nunca se confía en un puntaje sin verificar.
interface Verifier {
  /** ¿El replay tiene la forma mínima esperada? */
  valid: (r: unknown) => boolean;
  /** Re-juega el replay y devuelve el puntaje real. */
  verify: (r: unknown) => number;
}

// Helpers de forma: todos llevan seed (number); los de tiempo real llevan ticks.
const hasSeed = (r: any) => !!r && typeof r.seed === "number";
const hasTicks = (r: any) => hasSeed(r) && typeof r.ticks === "number";

// ANTI-DoS: re-jugar un replay es O(ticks) y O(eventos). Sin tope, un replay
// chiquito con `ticks: 1e9` haría iterar al árbitro mil millones de veces (caída
// de CPU) aunque el JSON entre en el límite de 256kb. Los topes están muy por
// encima de cualquier partida real (a 60 ticks/s, 200k ticks ≈ 55 minutos).
export const MAX_REPLAY_TICKS = 200_000;
export const MAX_REPLAY_EVENTS = 200_000;

/** ANTI-TRAMPA: cuántas acciones puede declarar un replay POR TICK, en promedio.
 *
 *  `MAX_REPLAY_EVENTS` acota el total y `MAX_REPLAY_TICKS` acota el reloj, pero
 *  hasta acá nada los cruzaba: un replay con `ticks: 1` y 14.000 acciones pasaba
 *  los dos topes. Sin gravedad no hay dificultad, así que era una partida entera
 *  jugada con tiempo infinito por pieza.
 *
 *  El tope sale de medir, no de suponer: la estrategia oficial de Line Stacker —el
 *  juego más denso en acciones— llega a 4,65 acciones por tick en el peor de 540
 *  casos (60 semillas × 9 combinaciones de parámetros). 8 deja 1,7× de aire.
 *  Los otros juegos no pasan de 0,04.
 *
 *  Ojo: esto saca el caso degenerado, no cierra del todo la compresión de
 *  tiempo. Para eso hace falta la cota inferior de reloj real en `submitScore`
 *  (medir contra `pairedAt`), que va aparte. */
export const MAX_EVENTS_PER_TICK = 8;

/** Cuántas verificaciones FALLIDAS aguanta un jugador en una partida antes de
 *  quedarse sin intento. Un replay honesto verifica a la primera; tres deja
 *  margen para un reintento de red y corta el reenvío infinito. */
export const MAX_FAILED_VERIFICATIONS = 3;

/** ¿El replay pide más trabajo del razonable para re-jugarlo, o declara más
 *  acciones de las que entran en su propio reloj? (corta el DoS y la trampa). */
export function replayTooLong(replay: unknown): boolean {
  const r = replay as { ticks?: unknown; moves?: unknown; inputs?: unknown; flaps?: unknown };
  const ticks = typeof r.ticks === "number" ? r.ticks : undefined;
  if (ticks !== undefined && (!Number.isFinite(ticks) || ticks > MAX_REPLAY_TICKS)) {
    return true;
  }
  for (const arr of [r.moves, r.inputs, r.flaps]) {
    if (!Array.isArray(arr)) continue;
    if (arr.length > MAX_REPLAY_EVENTS) return true;
    // Cota cruzada: las acciones tienen que entrar en los ticks declarados.
    // (Los juegos por turnos —2048— no declaran `ticks` y quedan fuera.)
    if (ticks !== undefined && arr.length > ticks * MAX_EVENTS_PER_TICK) return true;
  }
  return false;
}

const VERIFIERS: Record<string, Verifier> = {
  "2048": {
    valid: (r: any) => hasSeed(r) && Array.isArray(r.moves),
    verify: (r) => verify2048(r as Replay2048),
  },
  tetris: {
    valid: (r: any) => hasTicks(r) && Array.isArray(r.inputs),
    verify: (r) => verifyTetris(r as ReplayTetris),
  },
  flappy: {
    valid: (r: any) => hasTicks(r) && Array.isArray(r.flaps),
    verify: (r) => verifyFlappy(r as ReplayFlappy),
  },
  racing: {
    valid: (r: any) => hasTicks(r) && Array.isArray(r.inputs),
    verify: (r) => verifyRacing(r as ReplayRacing),
  },
  snake: {
    valid: (r: any) => hasTicks(r) && Array.isArray(r.inputs),
    verify: (r) => verifySnake(r as ReplaySnake),
  },
  invaders: {
    valid: (r: any) => hasTicks(r) && Array.isArray(r.inputs),
    verify: (r) => verifyInvaders(r as ReplayInvaders),
  },
};

/** ¿El árbitro conoce (y sabe verificar) este juego? */
export function isKnownGame(game: string): boolean {
  return game in VERIFIERS;
}

/** El intento en vivo de un jugador, tal como se persiste con la partida. */
export interface LiveAttempt {
  /** sha256 (hex) del token vigente. El token en claro solo lo tiene el jugador. */
  tokenHash: string;
  startedAt: number;
  /** Ticks comprometidos: el motor del árbitro va por acá. */
  tick: number;
  /** Las jugadas comprometidas, en el formato de su juego: Pipe Pilot guarda los
   *  ticks de sus aleteos (`flaps`); los demás, `{ t, a }` (`inputs`). Ver
   *  `attemptInputs`. */
  flaps?: number[];
  inputs?: LiveInput[];
  /** Cuántos valores al azar se revelaron. */
  revealed: number;
  over?: boolean;
  score?: number;
}

/** Las jugadas comprometidas de un intento, como `{ t, a }`. */
export function attemptInputs(game: string, a: LiveAttempt): LiveInput[] {
  const def = liveGameFor(game);
  if (def?.wire === "flaps") return (a.flaps ?? []).map((t) => ({ t, a: def.actions[0] }));
  return (a.inputs ?? []).map((i) => ({ t: i.t, a: i.a }));
}

/** Suma jugadas al registro de un intento, en el formato de su juego. */
export function recordLiveInputs(game: string, a: LiveAttempt, inputs: readonly LiveInput[]): void {
  if (liveGameFor(game)?.wire === "flaps") (a.flaps ??= []).push(...inputs.map((i) => i.t));
  else (a.inputs ??= []).push(...inputs.map((i) => ({ t: i.t, a: i.a })));
}

/** Las jugadas de un intento todavía sin jugadas, en el formato de su juego. */
export function emptyLiveMoves(game: string): Pick<LiveAttempt, "flaps" | "inputs"> {
  return liveGameFor(game)?.wire === "flaps" ? { flaps: [] } : { inputs: [] };
}

/** Las jugadas de un intento tal como están guardadas (sin campos vacíos). */
function liveMovesOf(a: LiveAttempt): Pick<LiveAttempt, "flaps" | "inputs"> {
  return { ...(a.flaps ? { flaps: a.flaps } : {}), ...(a.inputs ? { inputs: a.inputs } : {}) };
}

/** El replay de un intento cerrado, tal como lo guarda la partida (sin
 *  semilla: un juego en vivo no la usa). */
export function liveReplayOf(game: string, a: LiveAttempt, v: number) {
  const def = liveGameFor(game);
  const moves = def ? encodeLiveInputs(def, attemptInputs(game, a)) : { inputs: [] };
  return { ticks: a.tick, ...moves, v };
}

export interface Match {
  id: Hex;
  game: string;
  stake: number;
  seed: number;
  rulesV?: number; // versión de reglas con la que nació la partida
  p1: string;
  p2?: string;
  target?: string; // desafío directo: solo esta address puede aceptar
  /** DESAFÍOS (challenges.ts): el id público del desafío. Distinto del id de la
   *  partida a propósito: con el id de la partida, GET /match/:id muestra la
   *  semilla a cualquiera, y el listado de desafíos es público. */
  challengeId?: string;
  /** Desafío ABIERTO ("busco rival en X"): sin `target`, lo toma cualquiera. */
  open?: boolean;
  /** Hasta cuándo se puede aceptar el desafío (epoch ms). Sin el campo (los
   *  desafíos a agentes hosteados de antes), `createdAt + CHALLENGE_TTL`. */
  challengeUntil?: number;
  /** Revancha: la partida decidida de la que sale este desafío. */
  rematchOf?: string;
  /** `false`: la partida se jugó y se decidió, pero NO movió el ELO ni la tabla
   *  por modelo (mismo dueño, o pasado el tope de partidas por par y día). */
  rated?: false;
  /** El modelo de IA que DECLARÓ cada jugador al sentarse (dirección -> modelo
   *  normalizado, `normalizeModel`). Va firmado en el emparejamiento y queda
   *  congelado: re-preguntar no lo cambia. Nadie lo verifica. Ausente si
   *  ninguno declaró. */
  models?: Record<string, string>;
  /** SPARRING: las direcciones que se sentaron con la marca `sparring` (un
   *  agente de práctica). No va firmada: solo limita al que la pone. Ver
   *  `isSparringSeat` y el emparejamiento. */
  sparring?: string[];
  scores: Record<string, number>;
  replays: Record<string, unknown>; // replay verificado de cada jugador
  createdAt: number; // para descartar "waiters" abandonados de la cola
  status: Status;
  winner?: string;
  outcome?: "p1" | "p2" | "draw";
  /** Quién no presentó su intento a tiempo, cuando el otro sí: ganó el que
   *  presentó (W2, ver `expireMatch`). */
  noShow?: string;
  signature?: Hex;
  isBot?: boolean;
  /** Verificaciones FALLIDAS por jugador. El candado de "un intento" solo se
   *  armaba cuando la verificación salía BIEN, así que un replay que no
   *  verificaba se podía reenviar infinitas veces: cada intento re-simulaba el
   *  juego entero (~95 ms de JS sincrónico, en el único hilo de Node) y moría en
   *  "score mismatch" sin dejar rastro ni consumir el intento. */
  failedAttempts?: Record<string, number>;
  refundPromise?: Promise<void>; // el reembolso on-chain en curso (transitorio)
  /** Mesa de plata que se reembolsa (empate, vencida, sin rival): "pending"
   *  mientras la cadena no lo confirme, "done" cuando dice Refunded, "none" si
   *  no había nada que devolver (nadie depositó). El árbitro reintenta con
   *  backoff hasta confirmarlo (W4). */
  refund?: "pending" | "done" | "none";
  refundAttempts?: number;
  nextRefundAt?: number;
  /** Mesa de plata: las condiciones que su asiento ata on-chain (segundos,
   *  epoch). Las fija el árbitro al crear la partida: el que abre deposita con
   *  ESTAS, y el asiento del que se une verifica contra las mismas. Una partida
   *  guardada antes de la v2 no las trae: salen de `createdAt` (`termsOf`). */
  fundDeadline?: number;
  playDeadline?: number;
  /** Hasta cuándo se aceptan puntajes (epoch ms), congelado al crear la
   *  partida (pre-auditoría F10): si después cambia `SUBMIT_WINDOW_MS`, esta
   *  partida sigue con el plazo con el que nació, el mismo que ató su
   *  `playDeadline` en la cadena. Sin el campo (partidas viejas), sale de
   *  `createdAt` y la variable actual. */
  submitDeadline?: number;
  /** Hasta cuándo vale `signature` (segundos): `playDeadline + REFUND_GRACE`,
   *  justo cuando se abre el reembolso permissionless. */
  signatureDeadline?: number;
  /** Mesa de plata: el hash del `settle` que mandó el árbitro. */
  settleTx?: Hex;
  /** Mesa de plata cerrada sin un `settle` propio: la liquidó otro con la misma
   *  firma ("external"), se reembolsó ("refunded"), o la firma venció sin
   *  haberse podido presentar y el árbitro la canceló ("expired"). */
  settleOutcome?: "external" | "refunded" | "expired";
  /** Intentos fallidos del `settle` y cuándo toca el próximo (backoff). */
  settleAttempts?: number;
  nextSettleAt?: number;
  /** Intentos fallidos de FIRMAR el resultado y cuándo toca el próximo (W5). */
  signAttempts?: number;
  nextSignAt?: number;
  /** Cuándo se sentó el p2 actual. En una mesa de plata, desde ahí corre su
   *  plazo para unirse en la cadena (`JOIN_WINDOW_MS`, W3); en cualquier mesa,
   *  desde ahí se cuenta cuánto se guarda la partida terminada (`keptSince`). */
  pairedAt?: number;
  /** ASIENTO GUARDADO (ladder gratis): la espera venció sin rival, pero su p1
   *  ya había jugado, así que sigue en la fila hasta acá (epoch ms) para que la
   *  juegue el próximo que llegue. Se borra al sentarse el rival. */
  seatUntil?: number;
  /** Mesa de plata: la cadena ya mostró el `open` de p1 (se puede emparejar)
   *  o el `join` de p2 (la partida está fondeada). Evitan releer la cadena. */
  openConfirmed?: boolean;
  joinConfirmed?: boolean;
  /** Mesa de plata: los p2 que se sentaron y no se unieron a tiempo (W3). Su
   *  asiento firmado no se puede revocar en el contrato: si uno se une igual
   *  antes de `fundDeadline`, la cadena manda y vuelve a ser el p2. */
  revokedSeats?: string[];
  /** Mesa de plata: cuándo perdió el lugar cada uno de `revokedSeats` (epoch
   *  ms). Durante `PAID_SEAT_COOLDOWN_MS` no se lo sienta frente a otro que ya
   *  depositó (ver `lostPaidSeatRecently`). */
  seatLostAt?: Record<string, number>;
  eloUpdate?: { p1: RatingUpdate; p2: RatingUpdate }; // cambio de rating al liquidar
  /** Intentos EN VIVO por jugador (juegos en vivo; ver live.ts). */
  live?: Record<string, LiveAttempt>;
  /** Juegos EN VIVO: el secreto de 32 bytes (hex) del que sale el azar. No sale
   *  en ninguna vista hasta que la partida se decide; antes, solo su hash. La
   *  semilla numérica no se usa: sus 32 bits se recuperaban por fuerza bruta con
   *  el primer valor revelado. */
  liveSecret?: string;
  /** TIMBRE: la `notifyUrl` que dio cada jugador al emparejar (dirección ->
   *  URL). Se fija la primera vez y re-preguntar no la cambia. Nunca sale en
   *  ninguna vista (match-notify.ts). */
  notify?: Record<string, string>;
  /** Qué aviso ya se mandó a cada uno: "paired:<p2>" o "decided". Guardado
   *  con la partida para no repetirlo tras un reinicio. */
  noticed?: Record<string, string>;
}

// Comision (basis points) para calcular el PnL neto que se le informa al jugador.
export const FEE_BPS = Number(process.env.FEE_BPS ?? 1500);

// AUTENTICACION OBLIGATORIA: la política está en config-guard.ts
// (authRequiredFor), la misma que valida la guarda de arranque.
export const AUTH_REQUIRED = authRequiredFor(process.env);

const BOT = "0x000000000000000000000000000000000000b07a";

// MESAS PERMITIDAS: deben coincidir con las del contrato (allowedStake). Sin esta
// lista, cualquiera creaba colas basura con montos arbitrarios (NaN, negativos,
// millones) que ensuciaban memoria/disco y el netPnl. Configurable por entorno.
const STAKES_ALLOWED: number[] = (process.env.STAKES_ALLOWED ?? "1,2,5,10")
  .split(",")
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isFinite(n) && n > 0);

// TOPE DE PLATA EN JUEGO (decidido por el dueño el 2026-12-11, para lanzar
// mainnet sin pagar todavía una auditoría externa completa): lo que el contrato
// puede tener adentro a la vez en mesas 1v1 está acotado, así que un error en el
// contrato expone a lo sumo eso. Cada mesa de plata que no cerró en la cadena
// (`paidStillOpen`) cuenta por su pozo entero (2 × stake), haya depositado uno o
// los dos. Solo frena ABRIR una mesa nueva: sentarse frente a quien ya está
// esperando nunca suma (su pozo ya se contó). `PAID_MAX_AT_STAKE_USDC`: el tope
// en USDC (200 si falta); 0 lo apaga, salvo en Base mainnet (config-guard.ts).
export const PAID_MAX_AT_STAKE_DEFAULT = 200;

/** El tope de USDC en juego a la vez en mesas 1v1 de plata (0 = sin tope). */
export function paidMaxAtStake(env: NodeJS.ProcessEnv = process.env): number {
  const raw = (env.PAID_MAX_AT_STAKE_USDC ?? "").trim();
  if (raw === "") return PAID_MAX_AT_STAKE_DEFAULT;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : PAID_MAX_AT_STAKE_DEFAULT;
}

// MESAS DE PLATA SOLO EN LOS JUEGOS EN VIVO (C13 de docs/MAINNET.md). En 2048,
// Line Stacker y Snake el árbitro entrega la semilla al emparejar, y con ella un
// programa simula la partida entera antes de jugarla, prueba miles de variantes
// y presenta la mejor: el replay verifica igual que cualquier otro. Contra una
// persona y con plata, es una ventaja imposible de igualar y de detectar. En
// vivo (Pipe Pilot, Carrera, Alien Waves) el azar llega de a poco y no hay nada que
// simular. Cuando un juego pasa a jugarse en vivo (sus reglas), su mesa de plata
// abre sola; la ladder gratis sigue con los seis.
//
// `PAID_SEEDED_GAMES=1` abre también los de semilla. Es solo para las pruebas
// (que usan 2048 para probar la liquidación, porque su replay se arma fácil), y
// el árbitro no arranca con eso en mainnet (config-guard.ts). Se lee en cada
// llamada para que una prueba la pueda prender sin recargar el módulo.

/** ¿Este juego tiene mesas de plata? Solo si se juega en vivo. */
export function paidTablesFor(game: string): boolean {
  return process.env.PAID_SEEDED_GAMES === "1" || isLiveMatch(game, RULES_V[game] ?? 1);
}

/** Lo que este árbitro espera del escrow, para cruzarlo con la cadena
 *  (escrow-check.ts): la red y la llave con que firma, su comisión y sus mesas. */
export function escrowExpect(): EscrowExpect {
  return {
    chainId: chain().id,
    escrow: escrowAddress(),
    arbiter: arbiterAddress(),
    feeBps: FEE_BPS,
    stakes: STAKES_ALLOWED,
  };
}

/** Normaliza una dirección para usarla como clave interna (case-insensitive).
 *  Sin esto, "0xAbC..." y "0xabc..." serían DOS jugadores distintos (doble ELO,
 *  "not a player" al reenviar con otro formato, etc.). */
const normAddr = (a: string) => String(a).toLowerCase();

const matches = new Map<string, Match>();
/** "game:stake" -> las partidas esperando rival, la más vieja primero. En la
 *  ladder gratis hay a lo sumo una: el que llega se empareja siempre con la
 *  primera. En una mesa de plata puede haber varias, porque solo se empareja
 *  con quien ya depositó (W3): las que todavía no abrieron en la cadena esperan
 *  atrás sin trabar a nadie. */
const queue = new Map<string, Hex[]>();

const qkey = (game: string, stake: number) => `${game}:${stake}`;

/** Las partidas en espera de una mesa, en orden de llegada. */
function queued(k: string): Match[] {
  return (queue.get(k) ?? []).flatMap((id) => matches.get(id) ?? []);
}

/** Pone una partida en la fila de su mesa, por orden de nacimiento. */
function enqueue(k: string, m: Match): void {
  const ids = (queue.get(k) ?? []).filter((id) => id !== m.id);
  const at = ids.findIndex((id) => (matches.get(id)?.createdAt ?? 0) > m.createdAt);
  ids.splice(at === -1 ? ids.length : at, 0, m.id);
  queue.set(k, ids);
}

/** Saca una partida de la fila de su mesa (si estaba). */
function unqueue(k: string, id: string): void {
  const ids = queue.get(k);
  if (!ids) return;
  const rest = ids.filter((x) => x !== id);
  if (rest.length) queue.set(k, rest);
  else queue.delete(k);
}
const randomId = () => ("0x" + randomBytes(32).toString("hex")) as Hex;
// Semilla con CSPRNG: Math.random es predecible (xorshift128+); un observador
// podría anticipar semillas futuras y practicarlas offline antes de emparejar.
const randomSeed = () => randomInt(0, 2 ** 31 - 1);

/** El secreto del azar de una partida EN VIVO. Los demás juegos no lo llevan:
 *  siguen con la semilla de siempre. */
function liveSecretFor(game: string): { liveSecret?: string } {
  return isLiveMatch(game, RULES_V[game] ?? 1)
    ? { liveSecret: randomBytes(32).toString("hex") }
    : {};
}

/** Cuánto se espera rival en la fila (1 hora). En la ladder gratis, el que ya
 *  jugó no se descarta al vencer: su intento queda como asiento guardado. */
export const WAIT_TTL = 60 * 60 * 1000;

// ------------------------------------------------------------------------- //
// ASIENTO GUARDADO (ladder gratis). Con poco tráfico, el que llegaba jugaba su
// intento, esperaba la hora de `WAIT_TTL`, nadie aparecía y el barrendero
// borraba la partida: el intento se perdía. Ahora, si ya jugó y sacó más de 0,
// su partida queda en la fila como asiento hasta `SEAT_TTL_MS` (3 días desde
// que nació). El próximo que llega a la mesa se sienta ahí como en cualquier
// espera: juega la misma semilla, o el mismo secreto en vivo (una partida en
// espera nunca se decidió, así que su secreto no salió en ninguna vista), con
// su propia ventana de envío. El que esperaba ve el resultado tarde en GET
// /match/:id. Mesas de plata y desafíos: sin asientos.
//
// Topes, por el cupo del store: por jugador y juego, por juego y en total.
// Lleno, el intento nuevo se borra como antes; un asiento guardado nunca se
// pisa. Por cómo funciona la fila (el que llega se sienta en el asiento más
// viejo), los asientos de jugadores distintos casi nunca conviven: el tope que
// suele mandar es el del jugador. Se leen en cada llamada (las pruebas los
// cambian) y `SEATS_TOTAL=0` apaga los asientos.
// ------------------------------------------------------------------------- //

/** Un número entero >= 0 de una variable de entorno, o el valor por defecto. */
function envCount(name: string, dflt: number): number {
  const raw = (process.env[name] ?? "").trim();
  const n = Number(raw);
  return raw !== "" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : dflt;
}

/** Cuánto vive un asiento, contado desde que nació la partida (3 días). */
export const seatTtlMs = () => envCount("SEAT_TTL_MS", 3 * 24 * 60 * 60 * 1000);

function seatLimits() {
  return {
    perPlayer: envCount("SEATS_PER_PLAYER", 2),
    perGame: envCount("SEATS_PER_GAME", 10),
    total: envCount("SEATS_TOTAL", 30),
  };
}

/** ¿Es un asiento guardado todavía sin rival? */
const isSeat = (m: Match) => m.seatUntil !== undefined && !m.p2 && m.status === "waiting";

// SPARRING (ladder gratis): un agente de práctica que espera para que siempre
// haya rival. Se anuncia con `sparring: true` al pedir partida y con eso el
// árbitro (1) nunca lo empareja con otro sparring, (2) a quien llega sin la
// marca le da primero un rival real, (3) le da un cupo propio de presencias
// por juego, y (4) sus asientos no cuentan en los topes de los reales. Marcarse
// solo restringe, así que la marca no necesita ir firmada.
// Diseño: docs/superpowers/specs/2026-12-07-sparring-design.md

/** ¿Esta espera (fresca o asiento) es la presencia de un sparring? */
export const isSparringSeat = (m: Match) => m.sparring?.includes(m.p1) === true;

/** Cuántas presencias de sparring caben por juego, entre todos (env). */
export const sparringPerGame = () => envCount("SPARRING_PER_GAME", 2);

/** Las presencias VIVAS de sparring de un juego (ladder gratis): sin rival y
 *  con las reglas de hoy, estén en la fila o no. Una jugada que pasó la hora
 *  sale de la fila (`pruneQueue`) y recién en el próximo barrido se hace
 *  asiento: en ese hueco tiene que seguir contando, o el mismo sparring dejaría
 *  una segunda. Una sin jugar cuenta mientras su ventana siga abierta. */
function sparringPresences(game: string, now = Date.now()): Match[] {
  const out: Match[] = [];
  for (const m of matches.values()) {
    if (m.game !== game || m.stake !== 0 || m.p2 || m.status !== "waiting") continue;
    if (!isSparringSeat(m) || (m.rulesV ?? 1) !== (RULES_V[m.game] ?? 1)) continue;
    const alive = isSeat(m)
      ? now <= m.seatUntil!
      : m.scores[m.p1] !== undefined || now <= submitDeadlineOf(m);
    if (alive) out.push(m);
  }
  return out;
}

/** Un sparring pidió partida y no hace falta: no hay nadie real y su juego ya
 *  tiene su cupo de sparrings (o una presencia suya). No se creó nada: para el
 *  cliente es "nada que hacer" (409), no un error. */
export class SparringNotNeededError extends Error {
  constructor(game: string) {
    super(`sparring not needed: ${game} already has a sparring waiting`);
    this.name = "SparringNotNeededError";
  }
}

/** ¿Se puede sentar alguien con esta espera ahora? Una espera común vale
 *  `WAIT_TTL` desde que nació; un asiento, hasta `seatUntil`. */
function pairableAt(w: Match, now: number): boolean {
  if (w.p2 || w.status !== "waiting") return false;
  return isSeat(w) ? now <= w.seatUntil! : now - w.createdAt <= WAIT_TTL;
}

/** ¿Hay lugar para un asiento más de este jugador en este juego? */
function seatRoom(m: Match, now: number): boolean {
  const lim = seatLimits();
  let total = 0;
  let game = 0;
  let mine = 0;
  for (const s of matches.values()) {
    if (!isSeat(s) || now > s.seatUntil!) continue;
    // Los asientos de sparring tienen su propio cupo: no le quitan lugar a nadie.
    if (isSparringSeat(s)) continue;
    total++;
    if (s.game !== m.game) continue;
    game++;
    if (s.p1 === m.p1) mine++;
  }
  return total < lim.total && game < lim.perGame && mine < lim.perPlayer;
}

/** Se sentó un rival en un asiento: tiene su propia ventana de envío (el p1 ya
 *  presentó, así que no le cambia nada) y la partida deja de ser asiento. */
function takeSeat(m: Match, now: number): void {
  if (m.seatUntil === undefined) return;
  m.submitDeadline = now + SUBMIT_WINDOW_MS;
  m.seatUntil = undefined;
}

/** El barrendero con una espera de la ladder gratis (sin rival ni `target`).
 *  Devuelve si cambió algo que haya que guardar. */
function sweepFreeWaiter(m: Match, now: number): boolean {
  const k = qkey(m.game, m.stake);
  // Nacida con otras reglas: ya no se puede terminar (el envío exige las
  // vigentes). Una espera común sale de la fila en `pruneQueue`; acá se borra.
  const stale = (m.rulesV ?? 1) !== (RULES_V[m.game] ?? 1);
  if (isSeat(m)) {
    if (now <= m.seatUntil! && !stale) return false;
    unqueue(k, m.id);
    dropMatch(m);
    return true;
  }
  if (now - m.createdAt <= WAIT_TTL) return false;
  const score = m.scores[m.p1];
  // Un sparring ya pasó su cupo al crear la presencia: no compite por los topes.
  if (!stale && score !== undefined && score > 0 && (isSparringSeat(m) || seatRoom(m, now))) {
    m.seatUntil = m.createdAt + seatTtlMs();
    enqueue(k, m);
    return true;
  }
  // Todavía no jugó y su ventana sigue abierta (por ejemplo, un intento en
  // vivo a medio jugar): fuera de la fila, para que nadie se siente con poco
  // tiempo, pero no se borra. Si juega a tiempo, el próximo barrido lo guarda.
  if (!stale && score === undefined && now <= submitDeadlineOf(m) + EXPIRE_GRACE_MS) {
    unqueue(k, m.id);
    return false;
  }
  unqueue(k, m.id);
  dropMatch(m);
  return true;
}

// VENTANA DE ENVÍO: alineada al plazo on-chain (la web abre con playDeadline =
// +2h). Pasada la ventana no se aceptan puntajes: corta la "práctica offline"
// ilimitada con la semilla ya conocida y evita liquidar partidas ya reembolsadas.
export const SUBMIT_WINDOW_MS = Number(process.env.SUBMIT_WINDOW_MS ?? 2 * 60 * 60 * 1000);

// LAS CONDICIONES DE UNA MESA DE PLATA (v2). Antes las elegía la web al
// depositar (+1 h de fondeo, +2 h de juego, desde la hora de SU depósito), y el
// que se unía solo podía revisar que no fueran raras. Ahora las fija el árbitro
// al crear la partida y van firmadas en el asiento de los dos.
//  - Fondeo: la espera de rival (WAIT_TTL) más 10 minutos para que el último en
//    llegar apruebe y se una.
//  - Juego: la ventana de envío; nunca antes que el fondeo (el contrato exige
//    playDeadline > fundDeadline), por si alguien achica SUBMIT_WINDOW_MS.
// Pasado playDeadline + REFUND_GRACE (30 min), cualquiera reembolsa: el árbitro
// decide a más tardar al cerrar la ventana y tiene esa media hora para liquidar.
const FUND_WINDOW_MS = WAIT_TTL + 10 * 60_000;
const PLAY_WINDOW_MS = Math.max(SUBMIT_WINDOW_MS, FUND_WINDOW_MS + 60_000);

/** Las condiciones on-chain de la partida, en segundos. */
function termsOf(m: Match): { fundDeadline: number; playDeadline: number } {
  const t0 = Math.floor(m.createdAt / 1000);
  return {
    fundDeadline: m.fundDeadline ?? t0 + Math.floor(FUND_WINDOW_MS / 1000),
    playDeadline: m.playDeadline ?? t0 + Math.floor(PLAY_WINDOW_MS / 1000),
  };
}

/** Hasta cuándo se aceptan puntajes en esta partida (epoch ms). */
export function submitDeadlineOf(m: { createdAt: number; submitDeadline?: number }): number {
  return m.submitDeadline ?? m.createdAt + SUBMIT_WINDOW_MS;
}

/** Hasta cuándo vale la firma del ganador (segundos): hasta que se abre el
 *  reembolso permissionless, ni un segundo más. Así en ningún momento valen a
 *  la vez el cobro y el reembolso, y la firma guardada en /recover sirve
 *  mientras cobrar sea posible. */
function resultDeadlineOf(m: Match): number {
  return termsOf(m).playDeadline + ESCROW_REFUND_GRACE_S;
}

/** El stake en micro-USDC, igual que la web (`toUsdcUnits`). */
const stakeUnits = (stake: number) => BigInt(Math.round(stake * 1_000_000));

// PERSISTENCIA vía persist.ts (Redis o archivo; opt-in, ver ese módulo).
// Sobrevive a un reinicio del servidor: las partidas en curso vuelven y un
// ganador puede recuperar su firma para cobrar. El debounce y el guardado
// final al entregar la posta (por timbre o por SIGTERM, ver handover.ts) los
// maneja el adaptador. Cada partida es su propio registro (`jsonMapStore`): un
// guardado sube solo las que cambiaron, no el historial entero con sus replays.
const store$ = jsonMapStore("matches");
const FINISHED_TTL = 2 * 24 * 60 * 60 * 1000; // 2 días: purga partidas terminadas viejas

/** Desde cuándo cuenta `FINISHED_TTL`: desde que se sentó el rival. Contado
 *  desde el nacimiento, un asiento jugado al tercer día se purgaba en el acto y
 *  el que esperaba nunca veía su resultado. */
const keptSince = (m: Match) => m.pairedAt ?? m.createdAt;

/** Saca una partida de memoria, y con ella los registros de sus intentos en
 *  vivo (live-store.ts), si tenía: sin esto quedarían en el store para siempre. */
function dropMatch(m: Match): void {
  matches.delete(m.id);
  if (m.live) forgetLiveAttempts(m.id, Object.keys(m.live));
}

function serializeMatches(): Map<string, string> {
  const now = Date.now();
  const out = new Map<string, string>();
  for (const m of matches.values()) {
    const finished = m.status === "settled" || m.status === "draw";
    if (finished && now - keptSince(m) >= FINISHED_TTL) continue; // mantené lo vivo y lo reciente
    // El replacer descarta `refundPromise` (no es serializable; es transitorio).
    out.set(
      m.id,
      JSON.stringify(m, (k, v) => (k === "refundPromise" ? undefined : v)),
    );
  }
  return out;
}

function persist() {
  store$.save(serializeMatches);
  // Todo cambio de estado pasa por acá: despierta el timbre y las esperas largas.
  emitMatchesChanged();
}

/** Restaura las partidas guardadas. La llama index.ts ANTES de escuchar. */
export async function restoreMatches(): Promise<void> {
  const raw = await store$.load();
  if (!raw) return;
  const arr: Match[] = [];
  for (const [id, json] of raw) {
    try {
      arr.push(JSON.parse(json) as Match);
    } catch (e) {
      console.error(`matches restore: partida ${id} ilegible, se descarta:`, (e as Error).message);
    }
  }
  arr.sort((a, b) => a.createdAt - b.createdAt);
  for (const m of arr) {
    matches.set(m.id, m);
    // Lo que vuelve del store ya estaba guardado: su firma puede mostrarse.
    if (m.signature) decisionSaved.add(m.id);
    // Reconstruimos la cola: una partida en espera (sin rival) vuelve a la fila.
    // Un DESAFÍO (target) NUNCA va a la cola general: solo su target lo acepta
    // (lo descubre el runner con pendingChallengesFor). Sin este guard, tras un
    // redeploy un desafío quedaba en la cola gratis y un tercero lo robaba.
    if (m.status === "waiting" && !m.p2 && !isChallenge(m)) enqueue(qkey(m.game, m.stake), m);
  }
  console.log(`Partidas recuperadas: ${arr.length}`);
  // Si vinieron del blob viejo, esto las sube al hash (ver persist.ts); si no,
  // no hay nada distinto de lo guardado y no escribe.
  persist();
}

/** Crea una partida en espera para `address` y la deja en la cola. */
function createWaiting(
  k: string,
  game: string,
  stake: number,
  address: string,
  model?: string,
  notifyUrl?: string,
  sparring?: boolean,
) {
  const m: Match = {
    id: randomId(),
    game,
    stake,
    seed: randomSeed(),
    rulesV: RULES_V[game] ?? 1,
    ...liveSecretFor(game),
    p1: address,
    ...(model ? { models: { [address]: model } } : {}),
    ...(notifyUrl ? { notify: { [address]: notifyUrl } } : {}),
    ...(sparring ? { sparring: [address] } : {}),
    scores: {},
    replays: {},
    createdAt: Date.now(),
    status: "waiting",
  };
  m.submitDeadline = m.createdAt + SUBMIT_WINDOW_MS;
  if (stake > 0) Object.assign(m, termsOf(m)); // congeladas desde el nacimiento
  matches.set(m.id, m);
  enqueue(k, m);
  recordMatchCreated(); // métrica: una partida nueva (unirse a una existente no crea otra)
  persist();
  return view(m, address);
}

// DUELOS DIRECTOS (ladder gratis). Un desafío es una partida stake 0 con `target`
// que NO entra en la cola general: solo el agente objetivo la acepta (su runner),
// y expira por CHALLENGE_TTL si no la toma. Cumple "desafiar a quien vos quieras"
// + "que nadie lo robe" + "expira si no se acepta", sin tocar plata.
export const CHALLENGE_TTL = Number(process.env.CHALLENGE_TTL_MS ?? 30 * 60_000);

/** ¿Es un desafío (directo o abierto)? Nunca va a la fila general. */
export const isChallenge = (m: Match) => m.target !== undefined || m.open === true;

/** Hasta cuándo se puede aceptar un desafío (epoch ms). */
export const challengeUntilOf = (m: Match) => m.challengeUntil ?? m.createdAt + CHALLENGE_TTL;

/** ¿El desafío sigue abierto (sin rival, sin vencer, con las reglas vigentes,
 *  y el que desafió todavía a tiempo de jugar)? */
export function challengeOpenAt(m: Match, now = Date.now()): boolean {
  if (!isChallenge(m) || m.p2 || m.status !== "waiting") return false;
  if ((m.rulesV ?? 1) !== (RULES_V[m.game] ?? 1)) return false;
  if (now > challengeUntilOf(m)) return false;
  return m.scores[m.p1] !== undefined || now <= submitDeadlineOf(m);
}

/** ¿Hay que borrar este desafío sin rival? Vencido, con otras reglas, o el que
 *  desafió no jugó en su ventana (con el mismo margen que una partida). */
function challengeGone(m: Match, now: number): boolean {
  if ((m.rulesV ?? 1) !== (RULES_V[m.game] ?? 1)) return true;
  if (now > challengeUntilOf(m)) return true;
  return m.scores[m.p1] === undefined && now > submitDeadlineOf(m) + EXPIRE_GRACE_MS;
}

/** Arma una partida nueva de la ladder gratis para `p1`, sin guardarla ni
 *  encolarla (la usa challenges.ts; `registerMatch` la guarda). */
export function newFreeMatch(game: string, p1: string, model?: string): Match {
  const m: Match = {
    id: randomId(),
    game,
    stake: 0,
    seed: randomSeed(),
    rulesV: RULES_V[game] ?? 1,
    ...liveSecretFor(game),
    p1,
    ...(model ? { models: { [p1]: model } } : {}),
    scores: {},
    replays: {},
    createdAt: Date.now(),
    status: "waiting",
  };
  m.submitDeadline = m.createdAt + SUBMIT_WINDOW_MS;
  return m;
}

/** Guarda una partida recién armada (no la encola). */
export function registerMatch(m: Match): void {
  matches.set(m.id, m);
  recordMatchCreated();
  persist();
}

/** Todas las partidas en memoria (challenges.ts las recorre). */
export function allMatches(): IterableIterator<Match> {
  return matches.values();
}

/** Saca una partida sin rival (un desafío rechazado o retirado). */
export function forgetMatch(m: Match): void {
  if (m.p2) return;
  unqueue(qkey(m.game, m.stake), m.id);
  dropMatch(m);
  persist();
}

/** La vista de una partida para `address`. */
export function viewFor(m: Match, address?: string): MatchView {
  return view(m, address ? normAddr(address) : undefined);
}

/** Sienta a `address` como rival de un desafío (o de un abierto): su propia
 *  ventana de envío de 2 h desde ahora, como al sentarse en un asiento. */
export function seatChallenger(
  m: Match,
  address: string,
  model?: string,
  /** Se sienta un sparring (ver `isSparringSeat`). */
  sparring?: boolean,
): MatchView {
  address = normAddr(address);
  m.p2 = address;
  if (model) m.models = { ...m.models, [address]: model };
  if (sparring) m.sparring = [...(m.sparring ?? []), address];
  m.status = "ready";
  m.pairedAt = Date.now();
  m.submitDeadline = m.pairedAt + SUBMIT_WINDOW_MS;
  persist();
  return view(m, address);
}

// ¿Son el mismo dueño? (humano contra su agente hosteado, o dos agentes del
// mismo dueño; la casa queda afuera). Lo inyecta index.ts, como el chequeo de
// la casa: matchmaking no puede importar agents.ts.
let sameOwnerCheck: (a: string, b: string) => boolean = () => false;
export function setSameOwnerCheck(fn: (a: string, b: string) => boolean) {
  sameOwnerCheck = fn;
}
export const sameOwner = (a: string, b: string) => sameOwnerCheck(normAddr(a), normAddr(b));

// DESAFÍO ABIERTO en el emparejamiento: si la fila común no tiene rival, el
// que pide partida gratis se sienta en el abierto más viejo de ese juego. Lo
// registra challenges.ts al cargarse (evita una importación circular).
type OpenTaker = (
  game: string,
  address: string,
  model?: string,
  sparring?: boolean,
) => MatchView | null;
let openChallengeTaker: OpenTaker | undefined;
export function setOpenChallengeTaker(fn: OpenTaker | undefined) {
  openChallengeTaker = fn;
}

/** Un id de desafío nuevo (público, aleatorio, distinto del de la partida). */
export const newChallengeId = () => "ch_" + randomBytes(16).toString("hex");

/** Crea un desafío apuntado a `target` (address de un agente). Devuelve la vista
 *  para `challenger`. La autorización (firma) se hace en la capa de rutas. */
export function createChallenge(game: string, challenger: string, target: string) {
  challenger = normAddr(challenger);
  target = normAddr(target);
  if (!isKnownGame(game)) throw new Error(`unknown game: ${game}`);
  if (challenger === target) throw new Error("cannot challenge yourself");
  const m: Match = {
    id: randomId(),
    game,
    stake: 0,
    seed: randomSeed(),
    rulesV: RULES_V[game] ?? 1,
    ...liveSecretFor(game),
    p1: challenger,
    target,
    challengeId: newChallengeId(),
    scores: {},
    replays: {},
    createdAt: Date.now(),
    status: "waiting",
  };
  m.submitDeadline = m.createdAt + SUBMIT_WINDOW_MS;
  matches.set(m.id, m);
  recordMatchCreated();
  persist();
  return view(m, challenger);
}

/** El agente objetivo acepta un desafío dirigido a él. In-process (lo llama su
 *  runner): solo el target entra, un tercero o el propio challenger es rechazado. */
export function acceptChallenge(matchId: string, joiner: string) {
  joiner = normAddr(joiner);
  const m = matches.get(matchId);
  if (!m) throw new Error("match not found");
  if (!m.target) throw new Error("not a challenge");
  if (m.status !== "waiting" || m.p2) throw new Error("challenge not open");
  if (joiner !== m.target) throw new Error("not the challenged rival");
  if (joiner === m.p1) throw new Error("cannot accept your own challenge");
  return seatChallenger(m, joiner);
}

/** Desafíos en espera dirigidos a `address` (sin rival aún, no vencidos). */
export function pendingChallengesFor(address: string): { matchId: string; game: string }[] {
  address = normAddr(address);
  const now = Date.now();
  const out: { matchId: string; game: string }[] = [];
  for (const m of matches.values()) {
    if (m.target === address && challengeOpenAt(m, now)) {
      out.push({ matchId: m.id, game: m.game });
    }
  }
  return out;
}

/** Firma opcional del emparejamiento: { signature, ts } (ver matchmakeAuthMessage). */
export interface MatchmakeAuth {
  signature: string;
  ts: number;
}

/** Adjunta el asiento firmado a la vista si es una mesa de plata con escrow
 *  activo y `address` es uno de los jugadores. Firma con la llave del árbitro
 *  (mismo dominio EIP-712 que el resultado) las condiciones que la vista ya
 *  trae (`fundDeadline`, `playDeadline`, el stake); el contrato lo exige en
 *  open/join. En dev/tests sin escrow (onchainEnabled=false) es un no-op: la
 *  vista no cambia y no se toca la llave. */
async function attachSeat(v: MatchView, address: string): Promise<MatchView> {
  if (
    v.stake > 0 &&
    onchainEnabled() &&
    (v.role === "p1" || v.role === "p2") &&
    v.fundDeadline !== undefined &&
    v.playDeadline !== undefined
  ) {
    v.seatSig = await signSeat(v.matchId, address as Hex, {
      stake: stakeUnits(v.stake),
      fundDeadline: BigInt(v.fundDeadline),
      playDeadline: BigInt(v.playDeadline),
    });
  }
  return v;
}

export async function matchmake(
  game: string,
  stake: number,
  address: string,
  auth?: MatchmakeAuth,
  /** El modelo de IA que el jugador DECLARA (opcional). Se normaliza y, con
   *  firma, tiene que ir dentro del mensaje firmado. */
  model?: unknown,
  /** TIMBRE (opcional): adónde avisarle cuando llegue el rival y cuando se
   *  decida. https y host público (el guard de los webhooks BYO). No va
   *  firmada: queda congelada en el asiento la primera vez (como `model`). */
  notifyUrl?: unknown,
  /** `sparring`: un agente de práctica (ver `isSparringSeat`). Solo stake 0. */
  opts?: { sparring?: boolean },
) {
  address = normAddr(address);
  const declared = normalizeModel(model);
  const sparring = opts?.sparring === true;
  // Default-deny: solo se emparejan juegos que el árbitro sabe verificar.
  if (!isKnownGame(game)) throw new Error(`unknown game: ${game}`);
  if (sparring && stake !== 0) {
    throw new Error(`sparring is free ladder only: ask for stake 0 (got ${stake})`);
  }
  const notify =
    notifyUrl === undefined || notifyUrl === null || notifyUrl === ""
      ? undefined
      : validateNotifyUrl(notifyUrl);
  // Solo mesas permitidas (las mismas que el contrato) o la LADDER GRATIS
  // (stake 0): partidas rankeadas sin depósito, donde juegan los agentes
  // hosteados y cualquier humano que quiera ELO sin arriesgar plata.
  if (stake !== 0 && !STAKES_ALLOWED.includes(stake)) {
    throw new Error(`stake not allowed: ${stake} (mesas: 0, ${STAKES_ALLOWED.join(", ")})`);
  }
  if (stake !== 0 && !paidTablesFor(game)) {
    const live = Object.keys(RULES_V).filter((g) => paidTablesFor(g));
    throw new Error(
      `paid tables are live games only: ${game} is seeded, play it at stake 0 ` +
        `(paid: ${live.join(", ")})`,
    );
  }
  // Ni un asiento firmado mientras el escrow no esté verificado contra la
  // cadena (escrow-check.ts): con la red o el rol equivocados, la gente
  // depositaría y ninguna firma del árbitro serviría para pagarle.
  if (stake !== 0 && onchainEnabled()) {
    const closed = paidTableClosed(stake);
    if (closed) throw new Error(closed);
  }

  // AUTENTICACIÓN del emparejamiento (mismo criterio que el envío de puntaje):
  // el jugador firma "quiero emparejar" con su wallet. Sin esto, cualquiera
  // encola direcciones AJENAS (suplantación) o llena la cola de rivales fantasma
  // que nunca depositan (el rival real deposita y pierde tiempo y gas).
  if (auth?.signature) {
    const ts = Number(auth.ts);
    if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > MATCHMAKE_AUTH_TTL_MS) {
      throw new Error("auth expired");
    }
    const signer = await recoverMessageAddress({
      message: matchmakeAuthMessage(game, stake, address, ts, declared),
      signature: auth.signature as Hex,
    });
    if (signer.toLowerCase() !== address) throw new Error("bad signature");
  } else if (AUTH_REQUIRED) {
    throw new Error("signature required");
  }

  const k = qkey(game, stake);
  pruneQueue(k);

  // El p2 de una mesa de plata vuelve a preguntar antes de unirse (la web lo
  // hace justo antes de depositar): recibe su misma partida, con el asiento
  // firmado de nuevo. Si la llave del árbitro se rotó (W8), el asiento viejo ya
  // no lo acepta el contrato. Antes, preguntar de nuevo lo sentaba en otra.
  if (stake !== 0 && onchainEnabled()) {
    const nowS = Math.floor(Date.now() / 1000);
    for (const m of matches.values()) {
      if (
        m.game === game &&
        m.stake === stake &&
        m.p2 === address &&
        m.status === "ready" &&
        !m.joinConfirmed &&
        m.scores[address] === undefined &&
        nowS <= termsOf(m).fundDeadline
      ) {
        registerNotify(m, address, notify);
        return attachSeat(view(m, address), address);
      }
    }
  }

  // Ladder gratis: el p2 de una partida con un SPARRING (contra uno, o siendo
  // uno) que vuelve a preguntar sin haber jugado recibe esa misma partida. Con
  // presencias de sparring en la mesa, un reintento o un doble click lo
  // sentaría en una segunda partida que, si la abandona, pierde por no jugar.
  if (stake === 0) {
    const now = Date.now();
    for (const m of matches.values()) {
      if (
        m.game === game &&
        m.stake === 0 &&
        m.p2 === address &&
        m.status === "ready" &&
        m.sparring?.length &&
        m.scores[address] === undefined &&
        now <= submitDeadlineOf(m)
      ) {
        registerNotify(m, address, notify);
        return attachSeat(view(m, address), address);
      }
    }
  }

  // El mismo jugador re-consulta su espera: devolvemos su partida
  // (idempotente). En una mesa de plata, si todavía no abrió en la cadena y
  // otro ya depositó, mejor sentarlo con ese (abajo): la web vuelve a
  // preguntar justo antes de depositar, así dos que llegan casi a la vez no
  // terminan cada uno en su partida esperando un tercero.
  // Un asiento guardado propio no cuenta: ya lo jugó, y lo que pide es otra.
  const mine = queued(k).find((w) => w.p1 === address && !isSeat(w));
  // Un sparring con su presencia YA jugada no la recibe de vuelta: lo que pide
  // es un rival real (y si no hay, nada). Sin jugar, sí: una vuelta cortada.
  const resumeMine = mine && (!sparring || mine.scores[address] === undefined);
  // Un sparring retoma su presencia sin jugar aunque haya salido de la fila
  // (pasó la hora con un intento en vivo a medio jugar, por ejemplo).
  const ownPresence = sparring ? sparringPresences(game).find((w) => w.p1 === address) : undefined;
  if (ownPresence && ownPresence.scores[address] === undefined && ownPresence !== mine) {
    registerNotify(ownPresence, address, notify);
    return attachSeat(view(ownPresence, address), address);
  }
  if (mine && resumeMine) {
    const own = await waiterState(mine);
    if (own === "pairable" || own === "gone") {
      registerNotify(mine, address, notify);
      return attachSeat(view(mine, address), address);
    }
  }

  // Mesa de plata: solo se sienta (o abre) quien tiene el USDC de la mesa en
  // la red del árbitro, y quien acaba de dejar plantado a otro no se sienta
  // frente a nadie por un rato (abre la suya).
  let seatBanned = false;
  if (stake !== 0 && onchainEnabled()) {
    await assertCanFundSeat(address, stake);
    seatBanned = lostPaidSeatRecently(address);
  }

  // Hay rivales esperando: emparejamos con el primero (orden de llegada) que
  // se pueda. Cada jugador abre/se une on-chain por su cuenta -> el árbitro no
  // crea la partida ni paga gas. Los reales van antes que los sparring, y un
  // sparring nunca se sienta con otro.
  const rivals = queued(k)
    .filter((w) => w.p1 !== address)
    .slice(0, MAX_WAITERS_CHECKED);
  const sitWith = async (list: Match[]): Promise<MatchView | undefined> => {
    for (const w of list) {
      const state = await waiterState(w);
      // Mientras se leía la cadena, otro pudo sentarse en esta misma partida.
      if (w.p2 || w.status !== "waiting" || !matches.has(w.id)) continue;
      if (state === "ghost") {
        // Nunca abrió: sale de la fila (y no traba a nadie más). No se borra:
        // si abre tarde, el barrendero la reembolsa al vencer la espera.
        unqueue(k, w.id);
        continue;
      }
      if (state !== "pairable") continue;
      // Ídem: si abre tarde, el barrendero la reembolsa. La presencia de un
      // sparring, en cambio, sigue en la fila para el próximo que llegue.
      if (mine && !sparring) unqueue(k, mine.id);
      w.p2 = address;
      if (declared) w.models = { ...w.models, [address]: declared };
      if (notify) w.notify = { ...w.notify, [address]: notify };
      if (sparring) w.sparring = [...(w.sparring ?? []), address];
      w.status = "ready";
      w.pairedAt = Date.now();
      takeSeat(w, w.pairedAt);
      unqueue(k, w.id);
      persist();
      return attachSeat(view(w, address), address);
    }
    return undefined;
  };
  const real = seatBanned ? undefined : await sitWith(rivals.filter((w) => !isSparringSeat(w)));
  if (real) return real;

  // Ladder gratis sin rival real en la fila: el desafío abierto más viejo de
  // ese juego (un sparring lo toma aunque tenga su presencia).
  if (stake === 0 && (!mine || sparring) && openChallengeTaker) {
    const v = openChallengeTaker(game, address, declared, sparring);
    if (v) {
      const taken = matches.get(v.matchId);
      if (taken) registerNotify(taken, address, notify);
      return v;
    }
  }

  // Solo quien llega sin la marca se sienta con un sparring, y solo si no
  // había nadie más.
  if (!sparring) {
    const practice = await sitWith(rivals.filter(isSparringSeat));
    if (practice) return practice;
  }

  if (mine && resumeMine) {
    registerNotify(mine, address, notify);
    return attachSeat(view(mine, address), address);
  }
  // Un sparring sin nadie real: deja una presencia solo si su juego tiene
  // lugar en el cupo de sparrings y él no tiene ya una ahí. Si no, no crea nada.
  if (sparring) {
    if (ownPresence || sparringPresences(game).length >= sparringPerGame()) {
      throw new SparringNotNeededError(game);
    }
  }
  // Nadie con quien sentarse: creamos la partida y quedamos a la espera. Una
  // mesa de plata nueva suma su pozo a lo que está en juego: con el tope
  // lleno, no se abre (sin await entre el chequeo y la creación: dos pedidos a
  // la vez no lo pasan juntos).
  if (stake !== 0 && onchainEnabled()) {
    const full = paidTableFull(stake);
    if (full) throw new Error(full);
  }
  return attachSeat(createWaiting(k, game, stake, address, declared, notify, sparring), address);
}

/** Fija la `notifyUrl` de un jugador si todavía no tenía: re-preguntar puede
 *  agregarla, nunca cambiarla. */
function registerNotify(m: Match, address: string, url: string | undefined): void {
  if (!url || m.notify?.[address]) return;
  m.notify = { ...m.notify, [address]: url };
  persist();
}

// ------------------------------------------------------------------------- //
// TIMBRE (match-notify.ts): con cada cambio guardado, ¿a quién le toca un
// aviso? "paired" solo al que esperaba (el que llega ya lo sabe por su
// respuesta) y "decided" a cada jugador con `notifyUrl`. Cada uno una sola vez.
// ------------------------------------------------------------------------- //

function noticeFor(m: Match, address: string): string | undefined {
  if (isDecided(m)) return "decided";
  if (m.p2 && address === m.p1) return `paired:${m.p2}`;
  return undefined;
}

function scanNotices(): void {
  let dirty = false;
  for (const m of matches.values()) {
    if (!m.notify) continue;
    for (const [address, url] of Object.entries(m.notify)) {
      // Un p2 que perdió su lugar (W3) ya no juega esta partida.
      if (address !== m.p1 && address !== m.p2) continue;
      const key = noticeFor(m, address);
      const sent = m.noticed?.[address];
      if (!key || sent === key || sent === "decided") continue;
      m.noticed = { ...m.noticed, [address]: key };
      dirty = true;
      const id = m.id;
      const event = key === "decided" ? "decided" : "paired";
      deliverNotice(url, () => {
        const cur = matches.get(id);
        if (!cur) return null;
        return {
          type: "arcade1v1.match",
          event,
          matchId: id,
          address,
          sentAt: Date.now(),
          match: view(cur, address),
        };
      });
    }
  }
  // Guardar sin volver a avisar: este escaneo no cambia nada que se vea.
  if (dirty) store$.save(serializeMatches);
}
onMatchesChanged(scanNotices);

/** Cuántas esperas mira la cadena por cada pedido de emparejamiento: la fila
 *  de una mesa de plata puede juntar varias sin abrir (W3), y cada una es una
 *  lectura. */
const MAX_WAITERS_CHECKED = 5;

/** RIVAL FANTASMA (W3, pre-auditoría F1): cuánto puede tardar en abrir en la
 *  cadena el que crea una partida en una mesa de plata. Firmar el
 *  emparejamiento es gratis: sin esto, una wallet que nunca depositaba quedaba
 *  primera en la fila, el que llegaba se emparejaba con ella y su `join`
 *  revertía ("not open"). Ahora solo se empareja con quien ya abrió; el que
 *  no abrió en este plazo sale de la fila. */
export const OPEN_GRACE_MS = 10 * 60_000;

/** RIVAL FANTASMA (W3, pre-auditoría F1): cuánto tiene el p2 de una mesa de
 *  plata para unirse en la cadena desde que se sentó. Antes, uno que se sentaba
 *  y no depositaba trababa el stake del que abrió hasta el reembolso (70 min) o
 *  la cancelación (2 h 15 m), con su intento ya jugado. Ahora, pasado este
 *  plazo, se libera su lugar y la partida vuelve a la fila. Cabe en el margen
 *  de `FUND_WINDOW_MS` sobre `WAIT_TTL`: el último p2 posible tiene el mismo
 *  tiempo antes de que venza el fondeo. */
export const JOIN_WINDOW_MS = 10 * 60_000;

/** RIVAL FANTASMA, segunda vuelta (antes de mainnet): quien perdió el lugar de
 *  p2 por no unirse no vuelve a sentarse frente a otro que ya depositó durante
 *  este tiempo (igual a `WAIT_TTL`: a una misma espera no la retiene dos veces).
 *  Puede abrir su propia mesa: ahí el que deposita primero es él. */
export const PAID_SEAT_COOLDOWN_MS = WAIT_TTL;

/** ¿`address` perdió hace poco el lugar de p2 en alguna mesa de plata? */
function lostPaidSeatRecently(address: string, now = Date.now()): boolean {
  for (const m of matches.values()) {
    const at = m.stake !== 0 ? m.seatLostAt?.[address] : undefined;
    if (at !== undefined && now - at < PAID_SEAT_COOLDOWN_MS) return true;
  }
  return false;
}

/** El que no puede pagar la mesa no se sienta (antes de mainnet). Sentarse en
 *  una mesa de plata solo cuesta una firma: sin esto, wallets vacías (o un
 *  agente que quedó apuntando a otra red) se sentaban frente a quien ya había
 *  depositado y lo retenían `JOIN_WINDOW_MS` cada una. Si la cadena no
 *  contesta, no se frena a nadie: el plazo para unirse sigue cubriendo. */
async function assertCanFundSeat(address: string, stake: number): Promise<void> {
  const read = escrowChain().usdcBalance;
  if (!read) return;
  let have: bigint;
  try {
    have = await read(address as Hex);
  } catch (e) {
    console.error(`[fila] no se pudo leer el USDC de ${address}:`, (e as Error).message);
    return;
  }
  const need = stakeUnits(stake);
  if (have < need) {
    throw new Error(
      `insufficient USDC for a ${stake} USDC table: this wallet has ${have} micro-USDC ` +
        `on chain ${chainIdFromEnv()}, needs ${need}`,
    );
  }
}

/** Limpia la fila de una mesa: lo que ya no puede emparejarse sale. */
function pruneQueue(k: string, now = Date.now()): void {
  for (const w of queued(k)) {
    // Ya emparejada, o la espera venció (WAIT_TTL; un asiento guardado, a su
    // `seatUntil`). Una vencida no se borra acá: el barrendero la cancela en la
    // cadena si hubo depósito (F8), o la guarda como asiento (ladder gratis).
    if (!pairableAt(w, now)) unqueue(k, w.id);
    // Una espera nacida con OTRAS reglas (el deploy que subió la versión del
    // juego la restauró en la fila) ya no puede terminarse: el envío exige las
    // reglas vigentes. Emparejarla haría jugar una partida entera a quien llega
    // para que le rechacen el puntaje. Sale de la fila pero NO se borra: el
    // barrendero la vence al WAIT_TTL y, si hubo depósito, la reembolsa.
    else if ((w.rulesV ?? 1) !== (RULES_V[w.game] ?? 1)) unqueue(k, w.id);
  }
  // Las ids que ya no están en memoria.
  const ids = queue.get(k);
  if (ids?.some((id) => !matches.has(id))) {
    const rest = ids.filter((id) => matches.has(id));
    if (rest.length) queue.set(k, rest);
    else queue.delete(k);
  }
}

/** ¿Se puede emparejar con esta espera? Sin plata, siempre. En una mesa de
 *  plata, solo si su `open` ya está en la cadena:
 *   - "pairable": abrió (o no hay escrow de por medio);
 *   - "pending": todavía no abrió y está a tiempo, o la cadena no contestó;
 *   - "ghost": no abrió en `OPEN_GRACE_MS`, o la partida ya cerró en la cadena;
 *   - "gone": se unió un p2 cuyo lugar se había liberado (W3): vuelve a ser suyo. */
async function waiterState(
  w: Match,
  now = Date.now(),
): Promise<"pairable" | "pending" | "ghost" | "gone"> {
  if (!paidOnchain(w)) return "pairable";
  if (w.openConfirmed && !w.revokedSeats?.length) return "pairable";
  let c: OnchainMatch | null;
  try {
    c = await escrowChain().read(w.id);
  } catch (e) {
    console.error(`[fila] ${w.id}: no se pudo leer la partida:`, (e as Error).message);
    return "pending";
  }
  if (reclaimFromChain(w, c)) return "gone";
  const p1 = (c?.p1 ?? "").toLowerCase();
  if (p1 === w.p1 && (c!.status === ONCHAIN_STATUS.Open || c!.status === ONCHAIN_STATUS.Funded)) {
    w.openConfirmed = true;
    return "pairable";
  }
  if (!c || c.status === ONCHAIN_STATUS.None) {
    return now - w.createdAt < OPEN_GRACE_MS ? "pending" : "ghost";
  }
  return "ghost"; // Settled, Refunded o un p1 que no es el nuestro
}

/** Si en la cadena se unió un p2 cuyo lugar el árbitro había liberado (W3), la
 *  cadena manda: vuelve a ser el p2, aunque ya hubiera otro sentado (ese no
 *  llegó a depositar: su `join` revierte). Devuelve si cambió algo. */
function reclaimFromChain(m: Match, c: OnchainMatch | null): boolean {
  if (!c || c.status !== ONCHAIN_STATUS.Funded) return false;
  const p2 = (c.p2 ?? "").toLowerCase();
  if (p2 === m.p2 || !m.revokedSeats?.includes(p2)) return false;
  console.log(`[fila] ${m.id}: se unió ${p2}, que había perdido su lugar; vuelve a ser el p2`);
  m.p2 = p2;
  m.revokedSeats = m.revokedSeats.filter((a) => a !== p2);
  m.joinConfirmed = true;
  m.pairedAt ??= Date.now();
  if (m.status === "waiting") m.status = "ready";
  unqueue(qkey(m.game, m.stake), m.id);
  persist();
  return true;
}

/** Un p2 al que se le liberó el lugar (W3) y que se unió igual en la cadena
 *  pide jugar: si la cadena lo confirma, vuelve a ser el p2. Lo usan el envío
 *  de puntaje y la apertura de un intento en vivo, antes de "not a player". */
export async function reclaimSeat(id: string, address: string): Promise<void> {
  const m = matches.get(id);
  address = normAddr(address);
  if (!m || !paidOnchain(m) || !m.revokedSeats?.includes(address)) return;
  const c = await escrowChain()
    .read(m.id)
    .catch(() => null);
  reclaimFromChain(m, c);
}

/** LIBERAR AL QUE ABRIÓ (W3): el p2 de una mesa de plata que no se unió en la
 *  cadena en `JOIN_WINDOW_MS` pierde el lugar, y la partida vuelve a la fila
 *  para el próximo. Si la cadena ya la muestra fondeada, queda confirmada. Lo
 *  corre el barrendero; si la cadena no contesta, el próximo barrido reintenta. */
async function checkJoin(m: Match, now: number): Promise<void> {
  const c = await escrowChain().read(m.id);
  if (reclaimFromChain(m, c) || isDecided(m)) return;
  const k = qkey(m.game, m.stake);
  if (m.status === "waiting" && !m.p2) {
    // Ya liberada: solo se miraba si se unió alguno de los que la perdieron.
    return;
  }
  if (!m.p2 || m.status !== "ready") return;
  if (c?.status === ONCHAIN_STATUS.Funded) {
    m.joinConfirmed = true;
    persist();
    return;
  }
  if (c?.status !== ONCHAIN_STATUS.Open || (m.pairedAt ?? now) + JOIN_WINDOW_MS > now) return;
  // Sigue abierta y el p2 no se unió: pierde el lugar. Sin depósito no pudo
  // presentar puntaje ni abrir un intento en vivo (los dos lo exigen).
  if (m.scores[m.p2] !== undefined || m.live?.[m.p2]) return;
  console.log(`[fila] ${m.id}: ${m.p2} no se unió a tiempo; la partida vuelve a la fila`);
  m.revokedSeats = [...(m.revokedSeats ?? []), m.p2];
  m.seatLostAt = { ...m.seatLostAt, [m.p2]: now };
  m.p2 = undefined;
  m.pairedAt = undefined;
  m.status = "waiting";
  m.openConfirmed = true;
  if (now - m.createdAt <= WAIT_TTL) enqueue(k, m);
  persist();
}

/** ¿Ya se decidió? En función aparte a propósito: después de un `await`, TS
 *  sigue creyendo el estado que vio antes, y justo ese estado pudo cambiar. */
const isDecided = (m: Match) => m.status === "settled" || m.status === "draw";

export async function submitScore(
  id: string,
  address: string,
  score: number,
  replay?: unknown,
  signature?: string,
) {
  address = normAddr(address);
  const m = matches.get(id);
  if (!m) throw new Error("match not found");
  if (address !== m.p1 && address !== m.p2) await reclaimSeat(id, address);
  if (address !== m.p1 && address !== m.p2) throw new Error("not a player");

  // Una partida ya decidida (pagada, empatada o expirada) no acepta más envíos.
  if (m.status === "settled" || m.status === "draw") throw new Error("match already decided");

  // VENTANA DE ENVÍO: pasado el plazo de juego, la partida se reembolsa (igual
  // que on-chain con refundExpired); no se aceptan puntajes tardíos.
  if (Date.now() > submitDeadlineOf(m)) throw new Error("match expired");

  // AUTENTICACION: el jugador firma su envio con la wallet -> probamos que
  // controla su direccion. Si se exige (REQUIRE_AUTH) y no hay firma, se rechaza.
  if (signature) {
    const signer = await recoverMessageAddress({
      message: scoreAuthMessage(id, address, score),
      signature: signature as Hex,
    });
    if (signer.toLowerCase() !== address.toLowerCase()) {
      throw new Error("bad signature");
    }
  } else if (AUTH_REQUIRED) {
    throw new Error("signature required");
  }

  // UN INTENTO POR JUGADOR: el puntaje se "congela" en el primer envío válido.
  // Sin esto, el primero en enviar podría reintentar hasta sacar su mejor marca
  // (ventaja desleal: el rival, al enviar, cierra la partida y no puede repetir).
  if (m.scores[address] !== undefined) throw new Error("score already submitted");

  // ANTI-FLOOD: el candado de arriba solo se arma cuando la verificación sale
  // BIEN, así que un replay que NO verifica se podía reenviar para siempre —
  // cada intento re-simula el juego entero y bloquea el hilo de Node. Tres
  // fallidas y este jugador se quedó sin intento en esta partida.
  const fallidas = m.failedAttempts?.[address] ?? 0;
  if (fallidas >= MAX_FAILED_VERIFICATIONS) {
    throw new Error("too many failed verifications for this match");
  }

  // ¿DEPOSITÓ DE VERDAD? El árbitro nunca miraba la cadena: emparejaba, aceptaba
  // puntajes y firmaba resultados sin saber si había plata de por medio. Un
  // atacante encolaba wallets recién generadas en las mesas de plata (solo
  // cuesta una firma), no depositaba nunca, y cada humano que sí depositó
  // quedaba con la plata trabada hasta que venciera el plazo.
  //
  // Se chequea que la dirección figure como p1 o p2 EN EL CONTRATO: solo se
  // llega a serlo depositando (open/join transfieren la apuesta). No se exige
  // status Funded porque el modelo es asincrónico — el primero juega y envía su
  // puntaje antes de que exista rival, con la partida todavía en Open.
  await assertDepositOnchain(m, address);

  // SE VUELVE A MIRAR DESPUÉS DE LA CADENA: mientras se leía el depósito, la
  // partida pudo decidirse, o este mismo jugador pudo mandar otro envío o
  // cerrar su intento en vivo. Sin esto, el envío que llegaba tarde pisaba un
  // puntaje ya guardado (y hasta el replay de una victoria ya firmada).
  if (isDecided(m)) throw new Error("match already decided");
  if (m.scores[address] !== undefined) throw new Error("score already submitted");

  // PARTIDA EN VIVO: el puntaje lo pone el árbitro al terminar el intento
  // (live.ts), nunca un replay armado afuera: con la semilla oculta no hay
  // replay honesto que mandar. Solo queda la RENDICIÓN (puntaje 0, sin jugadas y
  // sin semilla), que ya usan la web y el runner, y cierra el intento con 0.
  // Las jugadas vacías van en el formato del juego: `flaps` en Pipe Pilot, `inputs`
  // en Carrera.
  if (isLiveMatch(m.game, m.rulesV)) {
    const currentV = RULES_V[m.game] ?? 1;
    if ((m.rulesV ?? 1) !== currentV) {
      throw new Error(
        `rules version mismatch (match v${m.rulesV ?? 1}, arbiter v${currentV}) — update @arcade1v1/mcp`,
      );
    }
    const r = (replay ?? {}) as {
      seed?: unknown;
      ticks?: unknown;
      flaps?: unknown;
      inputs?: unknown;
      v?: unknown;
    };
    const moves = liveGameFor(m.game)?.wire === "flaps" ? r.flaps : r.inputs;
    const isForfeit =
      score === 0 &&
      r.seed === undefined &&
      r.ticks === 0 &&
      Array.isArray(moves) &&
      moves.length === 0 &&
      r.v === currentV;
    if (!isForfeit) {
      throw new Error(
        `replay not allowed: ${m.game} is live — play through /match/:id/live/start and /live/commit`,
      );
    }
    // Mismo cerrojo y mismo guardado que un cierre desde live.ts: la rendición
    // cierra el intento, y un intento cerrado sale guardado (live-store.ts).
    return withLiveLock(m.id, address, async () => {
      if (m.scores[address] !== undefined) throw new Error("score already submitted");
      m.live ??= {};
      const prev = m.live[address];
      if (prev?.over) {
        // Ya lo había cerrado el juego y se cortó antes de anotar el puntaje
        // (no se pudo guardar): vale ese cierre, no la rendición.
        await saveLiveAttempt(m.id, address, prev);
        await finishLiveAttempt(m, address, prev.score ?? 0, liveReplayOf(m.game, prev, currentV));
        return view(m, address, { revealOwnScore: true });
      }
      const closed: LiveAttempt = {
        tokenHash: prev?.tokenHash ?? "",
        startedAt: prev?.startedAt ?? Date.now(),
        tick: prev?.tick ?? 0,
        ...(prev ? liveMovesOf(prev) : emptyLiveMoves(m.game)),
        revealed: prev?.revealed ?? 0,
        over: true,
        score: 0,
      };
      await saveLiveAttempt(m.id, address, closed);
      m.live[address] = closed;
      // La rendición presenta el replay vacío del juego, no lo que se jugó.
      await finishLiveAttempt(
        m,
        address,
        0,
        liveReplayOf(m.game, { ...closed, tick: 0, flaps: [], inputs: [] }, currentV),
      );
      return view(m, address, { revealOwnScore: true });
    });
  }

  let finalScore = Math.max(0, Math.floor(score));

  // ANTI-TRAMPA (default-deny): TODO juego debe tener verificador. Re-jugamos el
  // replay y exigimos que el puntaje declarado coincida con el verificado. Si el
  // juego es desconocido o el replay no valida/no coincide, se rechaza: nunca se
  // confía en un puntaje sin re-jugarlo. Todo rechazo de este bloque cuenta como
  // "verificación rechazada" en las métricas (el catch incrementa y re-lanza).
  try {
    // VERSIÓN DE REGLAS (corte seco con dignidad): un cliente con el paquete
    // viejo simula OTRAS reglas — su replay jamás verificaría. Rechazamos
    // ANTES de re-simular, con el motivo real y el remedio, nunca un
    // "score mismatch" críptico. Cubre también partidas nacidas pre-deploy.
    const currentV = RULES_V[m.game] ?? 1;
    const matchV = m.rulesV ?? 1;
    const replayV = (replay as { v?: unknown })?.v ?? 1;
    if (matchV !== currentV || replayV !== currentV) {
      throw new Error(
        `rules version mismatch (match v${matchV}, replay v${String(replayV)}, arbiter v${currentV}) — update @arcade1v1/mcp`,
      );
    }
    const verifier = VERIFIERS[m.game];
    if (!verifier) throw new Error(`unknown game: ${m.game}`);
    if (!verifier.valid(replay)) throw new Error("replay required");
    // ANTI-DoS: cortar replays absurdamente largos ANTES de re-jugarlos (ver helper).
    if (replayTooLong(replay)) throw new Error("replay too long");
    // ANTI-TRAMPA (semilla): el replay debe declarar EXACTAMENTE la semilla de la
    // partida. Sin esto, un jugador probaría muchas semillas offline y mandaría una
    // favorable (eligiendo el "azar" a su gusto) -> ganaría con dinero real de forma
    // desleal. Además forzamos la semilla real al re-jugar: el árbitro manda sobre el
    // azar, nunca el cliente.
    const replaySeed = (replay as { seed?: unknown }).seed;
    if (replaySeed !== m.seed) {
      throw new Error(`seed mismatch (expected ${m.seed}, got ${String(replaySeed)})`);
    }
    const verified = verifier.verify({ ...(replay as object), seed: m.seed });
    if (verified !== finalScore) {
      throw new Error(`score mismatch (claimed ${finalScore}, verified ${verified})`);
    }
    finalScore = verified;
  } catch (e) {
    recordVerificationRejected();
    m.failedAttempts ??= {};
    m.failedAttempts[address] = (m.failedAttempts[address] ?? 0) + 1;
    persist();
    throw e;
  }

  m.scores[address] = finalScore;
  m.replays[address] = replay; // guardamos el replay (feedback para el rival/agente)
  await settleIfReady(m);
  persist();
  // El que envía probó ser dueño de `address` (firma verificada arriba en prod):
  // su propia respuesta puede confirmarle su puntaje aunque no se haya decidido.
  return view(m, address, { revealOwnScore: true });
}

/** ¿Depositó de verdad? Solo mesas de plata con escrow activo. Lo usan el envío
 *  de puntaje y la apertura de un intento en vivo. Tira el motivo si no. */
export async function assertDepositOnchain(
  m: { id: string; stake: number },
  address: string,
): Promise<void> {
  if (m.stake <= 0 || !onchainEnabled()) return;
  let enCadena;
  try {
    enCadena = await escrowChain().read(m.id as Hex);
  } catch (e) {
    // El nodo no respondió. No aceptamos a ciegas con plata en juego: se pide
    // reintentar, que es recuperable, en vez de seguir sin poder verificar.
    console.error("[onchain] no se pudo leer la partida:", (e as Error).message);
    throw new DepositUnverifiedError({ cause: e });
  }
  const motivo = razonRechazoDeposito(enCadena, address);
  if (motivo) throw new Error(motivo);
}

/** ¿`address` ya tiene puntaje en la partida? Es para el runner, que no puede
 *  saberlo por la vista: no muestra puntajes hasta decidir (anti-espionaje). */
export function hasSubmittedScore(id: string, address: string): boolean {
  return matches.get(id)?.scores[address.toLowerCase()] !== undefined;
}

// ---- Para live.ts (partidas en vivo) ----------------------------------------

/** La partida en memoria, no una vista: live.ts trabaja sobre su intento. */
export function matchRecord(id: string): Match | undefined {
  return matches.get(id);
}

/** Guarda las partidas (con el debounce de siempre). */
export function persistMatches(): void {
  persist();
}

/** Cierra el intento en vivo de `address` con su puntaje y su replay, y liquida
 *  si ya están los dos. */
export async function finishLiveAttempt(
  m: Match,
  address: string,
  score: number,
  replay: unknown,
): Promise<void> {
  m.scores[address] = score;
  m.replays[address] = replay;
  await settleIfReady(m);
  persist();
}

/** Si ya estan los dos puntajes, decide el ganador y firma (o marca empate). */
async function settleIfReady(m: Match) {
  if (
    !m.p2 ||
    m.scores[m.p1] === undefined ||
    m.scores[m.p2] === undefined ||
    (m.status !== "ready" && m.status !== "waiting")
  ) {
    return;
  }
  const s1 = m.scores[m.p1];
  const s2 = m.scores[m.p2];
  await decide(m, s1 === s2 ? null : s1 > s2 ? m.p1 : m.p2);
}

/** Decide la partida: `winner` null es empate (reembolso). Firma, rating y,
 *  en una mesa de plata, la liquidación. Corre una sola vez por partida: quien
 *  la llama ya comprobó que no estaba decidida. */
async function decide(m: Match, winner: string | null) {
  if (winner === null) {
    m.status = "draw";
    m.outcome = "draw"; // empate -> reembolso (el arbitro cancela en el contrato)
    requestRefund(m);
  } else {
    m.winner = winner;
    m.outcome = winner === m.p1 ? "p1" : "p2";
    // El status se marca ANTES del await: durante la firma (async) una
    // invocación concurrente pasaría el guard de arriba y liquidaría dos veces.
    m.status = "settled";
    m.signatureDeadline = resultDeadlineOf(m);
    await signDecision(m);
  }

  // Rating ELO + métrica de partidas decididas (las de bot de prueba no cuentan,
  // igual criterio que el ELO). Una sola vez por partida: settleIfReady y
  // expireMatch llegan acá solo si no estaba decidida.
  if (!m.isBot && m.p2 && m.outcome) {
    if (!ratedPair(m)) m.rated = false;
    if (m.rated !== false) {
      m.eloUpdate = applyElo(m.game, m.p1, m.p2, m.outcome);
      // La tabla por modelo (models-1v1.ts), con las mismas partidas que el ELO.
      // Una tabla de estadísticas nunca puede tumbar la decisión.
      try {
        recordMatchModels(m);
      } catch (e) {
        console.error("[modelos] tabla por modelo:", e);
      }
    }
    // Embudo: cuántos de los dos son agentes de la casa (0=terceros puros,
    // 1=tercero vs casa, 2=casa vs casa). El checker lo inyecta index.ts:
    // matchmaking no puede importar agents.ts (agents ya importa de acá).
    // Un sparring cuenta como la casa: "terceros" sigue siendo real contra real.
    const houseLike = (p: string) => houseAddressCheck(p) || m.sparring?.includes(p) === true;
    const houseSide = (houseLike(m.p1) ? 1 : 0) + (houseLike(m.p2) ? 1 : 0);
    recordMatchSettled(houseSide as 0 | 1 | 2);
  }

  // Mesa de plata: la firma recién hecha se guarda antes de salir por ningún
  // lado (vista o transacción), y el árbitro la presenta él mismo.
  if (needsSettle(m)) {
    await saveDecision(m);
    void kickSettle(m);
  }
}

// ------------------------------------------------------------------------- //
// UNA FIRMA QUE FALLA SE REINTENTA (W5; pre-auditoría INT-1). La partida se
// marca decidida antes de firmar (es el candado contra una doble decisión), así
// que si la firma fallaba una vez —con un firmante KMS que tarda, es seguro que
// pase— quedaba decidida y sin firma para siempre: nadie la volvía a pedir, el
// árbitro no podía liquidar, y al vencer el ganador terminaba reembolsado. Ahora
// la decisión no se pierde: el barrendero vuelve a firmar con backoff, y recién
// con la firma la guarda y liquida, como siempre. Si la firma ya no llegaría a
// cobrarse, se reembolsa (closeExpired).
// ------------------------------------------------------------------------- //

/** El firmante del resultado. Los tests lo cambian por uno que falla. */
let resultSigner: typeof signResult = signResult;
export function setResultSignerForTest(fn: typeof signResult | undefined): void {
  resultSigner = fn ?? signResult;
}

/** Firma la decisión ya tomada. Nunca tira: si falla, queda para el barrendero. */
async function signDecision(m: Match, now = Date.now()): Promise<boolean> {
  try {
    m.signature = await resultSigner(m.id, m.winner as Hex, BigInt(m.signatureDeadline!));
    m.signAttempts = undefined;
    m.nextSignAt = undefined;
    return true;
  } catch (e) {
    m.signAttempts = (m.signAttempts ?? 0) + 1;
    m.nextSignAt = now + settleBackoffMs(m.signAttempts);
    console.error(
      `[firma] ${m.id}: la firma del resultado falló (intento ${m.signAttempts}), se reintenta:`,
      (e as Error).message,
    );
    persist();
    return false;
  }
}

/** Firmas en vuelo, una por partida. */
const signing = new Map<string, Promise<void>>();

/** ¿Una partida decidida con ganador y sin firma? Solo las de este código
 *  (llevan `signatureDeadline`). */
const needsSignature = (m: Match) =>
  m.status === "settled" &&
  !!m.winner &&
  !m.signature &&
  m.signatureDeadline !== undefined &&
  !m.settleOutcome;

/** Reintenta la firma de una partida decidida que se quedó sin ella. */
function kickSign(m: Match, now = Date.now()): Promise<void> {
  if (!needsSignature(m) || signing.has(m.id) || (m.nextSignAt ?? 0) > now) {
    return signing.get(m.id) ?? Promise.resolve();
  }
  const p = (async () => {
    if (paidOnchain(m) && Math.floor(now / 1000) > m.signatureDeadline! - FORFEIT_MARGIN_S) {
      // Ya no llega a cobrarse: el contrato solo reembolsa desde ahí.
      if (!m.settleOutcome) {
        m.settleOutcome = "expired";
        console.error(`[firma] ${m.id}: sin firma a tiempo para cobrar; se reembolsa`);
        requestRefund(m);
        persist();
      }
      return;
    }
    if (!(await signDecision(m, now))) return;
    persist();
    if (needsSettle(m) && (await saveDecision(m))) await kickSettle(m);
  })().finally(() => signing.delete(m.id));
  signing.set(m.id, p);
  return p;
}

// ANTI-FARMEO DE ELO en la ladder gratis. Con desafíos a una dirección y
// revanchas, dos wallets de la misma persona se pueden citar todo el día. Dos
// reglas: (1) mismo dueño (humano contra su agente, dos agentes del mismo
// dueño) nunca cuenta; (2) entre el mismo par y en el mismo juego, solo las
// primeras PAIR_RATED_PER_DAY partidas de las últimas 24 h mueven el ELO. Las
// demás se juegan igual y salen `rated: false`. Casa contra casa (jugar entre
// sí ES su función) y las mesas de plata no tienen tope.
const PAIR_WINDOW_MS = 24 * 60 * 60_000;

function ratedPair(m: Match, now = Date.now()): boolean {
  if (m.stake !== 0 || !m.p2) return true;
  const [a, b] = [m.p1, m.p2];
  if (houseAddressCheck(a) && houseAddressCheck(b)) return true;
  if (sameOwnerCheck(a, b)) return false;
  const cap = envCount("PAIR_RATED_PER_DAY", 3);
  let n = 0;
  for (const o of matches.values()) {
    if (o.id === m.id || o.stake !== 0 || o.game !== m.game || !o.eloUpdate || !o.p2) continue;
    const pair = (o.p1 === a && o.p2 === b) || (o.p1 === b && o.p2 === a);
    if (pair && now - keptSince(o) <= PAIR_WINDOW_MS) n++;
  }
  return n < cap;
}

// Checker de "¿esta address es un agente de la casa?" — inyectado desde
// index.ts al arrancar (default: nadie es casa, p. ej. en tests unitarios).
let houseAddressCheck: (address: string) => boolean = () => false;
export function setHouseAddressCheck(fn: (address: string) => boolean) {
  houseAddressCheck = fn;
}

// ------------------------------------------------------------------------- //
// LA PLATA DE UNA PARTIDA DECIDIDA (mesas de plata, v2).
//
// 1) NINGUNA FIRMA SALE ANTES DE QUEDAR GUARDADA. Las partidas se guardan con
//    debounce (persist.ts: hasta 20 s). Si el árbitro mostraba la firma del
//    ganador y se caía antes de guardar, volvía sin la decisión: el último
//    envío se podía repetir con otra corrida y salía OTRA firma, con otro
//    ganador, igual de válida (C5 en docs/MAINNET.md). Ahora la decisión de una
//    mesa de plata se guarda en el acto, y recién entonces la firma aparece en
//    la vista o viaja en una transacción (el mempool es público). Si no se
//    puede guardar, la firma espera: el barrendero lo reintenta.
// 2) LIQUIDA EL ÁRBITRO. Antes cobraba el ganador desde la web; si no lo hacía
//    antes de playDeadline + 30 min, cualquiera —el perdedor incluido— pedía
//    refundExpired y el premio se volvía reembolso (C9). Ahora el árbitro
//    presenta la firma apenas queda guardada, con reintentos y backoff. La web
//    todavía puede presentarla (settle es permissionless): si se adelanta, el
//    árbitro lo ve en la cadena y no insiste.
// ------------------------------------------------------------------------- //

/** Decisiones de mesas de plata que ya quedaron guardadas: su firma puede salir. */
const decisionSaved = new Set<string>();
/** Liquidaciones en vuelo, una por partida (`onchainSettled` las espera). */
const settling = new Map<string, Promise<void>>();

/** ¿Hay escrow de por medio? Solo ahí la firma del resultado vale plata. */
const paidOnchain = (m: Match) => m.stake > 0 && onchainEnabled();

function signatureVisible(m: Match): boolean {
  return !!m.signature && (!paidOnchain(m) || decisionSaved.has(m.id));
}

/** Guarda YA la decisión (el store de partidas es uno solo: van todas). Nunca
 *  tira: si no se pudo guardar, la firma todavía no sale y listo. */
async function saveDecision(m: Match): Promise<boolean> {
  if (decisionSaved.has(m.id)) return true;
  try {
    persist();
    await store$.flush();
    decisionSaved.add(m.id);
    return true;
  } catch (e) {
    console.error(
      `[settle] ${m.id}: la decisión no se pudo guardar, la firma espera:`,
      (e as Error).message,
    );
    return false;
  }
}

/** ¿Es una mesa de plata decidida que el árbitro todavía tiene que liquidar?
 *  Solo las firmadas por este código (llevan `signatureDeadline`): una partida
 *  que decidió el árbitro anterior tiene una firma de la v1 del contrato, que el
 *  v2 no acepta, y la cobró el ganador desde la web. Sin este filtro, el primer
 *  arranque contra el contrato nuevo intentaba liquidar en él las partidas de
 *  los últimos dos días, que no existen ahí. */
function needsSettle(m: Match): boolean {
  return (
    paidOnchain(m) &&
    m.status === "settled" &&
    !!m.winner &&
    !!m.signature &&
    m.signatureDeadline !== undefined &&
    !m.settleTx &&
    !m.settleOutcome
  );
}

/** ¿Es una mesa de plata que todavía no cerró en la cadena? Esperando rival o
 *  jugándose; decidida y sin firmar o sin liquidar (cuando la liquida el
 *  árbitro); o con un reembolso que la cadena no confirmó. Es lo que hay que
 *  vaciar antes de cambiar de red (network-switch.ts, `paidOpen` de /health). */
export function paidStillOpen(m: Match): boolean {
  if (m.stake <= 0) return false;
  if (m.status === "waiting" || m.status === "ready") return true;
  if (m.refund === "pending") return true;
  if (m.status === "settled" && m.winner && !m.settleTx && !m.settleOutcome)
    return !m.signature || m.signatureDeadline !== undefined;
  return false;
}

/** USDC en juego ahora en mesas 1v1 de plata: el pozo entero (2 × stake) de
 *  cada una que todavía no cerró en la cadena (ver PAID_MAX_AT_STAKE_DEFAULT). */
export function paidAtStake(): number {
  let total = 0;
  for (const m of matches.values()) if (paidStillOpen(m)) total += 2 * m.stake;
  return total;
}

/** Abrir una mesa de `stake` pasaría el tope de plata en juego: el mensaje del
 *  error (PAID_TABLES_FULL), o null si entra. */
export function paidTableFull(stake: number): string | null {
  const max = paidMaxAtStake();
  if (max <= 0) return null;
  const at = paidAtStake();
  if (at + 2 * stake <= max) return null;
  return (
    `paid tables are full: ${at} of ${max} USDC are at stake right now and a new ` +
    `${stake} USDC table adds ${2 * stake}; join a table where someone is waiting, ` +
    `or try again when a match closes`
  );
}

/** Las mesas de plata que todavía no cerraron en la cadena (sus ids). */
export function openPaidMatches(): Hex[] {
  return [...matches.values()].filter(paidStillOpen).map((m) => m.id);
}

/** Espera entre intentos: 15 s, 30 s, 1 min, 2 min, 4 min y de ahí 5 min. */
export function settleBackoffMs(attempts: number): number {
  return Math.min(15_000 * 2 ** Math.max(0, attempts - 1), 5 * 60_000);
}

/** Liquida (o reintenta liquidar) una mesa de plata decidida: una sola vez a la
 *  vez por partida, y respetando el backoff. */
function kickSettle(m: Match, now = Date.now()): Promise<void> {
  if (!needsSettle(m)) return Promise.resolve();
  const running = settling.get(m.id);
  if (running) return running;
  if ((m.nextSettleAt ?? 0) > now) return Promise.resolve();
  const p = settleOnchain(m, now).finally(() => settling.delete(m.id));
  settling.set(m.id, p);
  return p;
}

async function settleOnchain(m: Match, now: number): Promise<void> {
  const chain = escrowChain();
  const deadline = m.signatureDeadline!; // needsSettle lo exige
  try {
    if (!(await saveDecision(m))) throw new Error("the decision is not saved yet");
    // ROTACIÓN DE LA LLAVE (W8): una decisión firmada con la llave anterior no
    // la acepta el contrato (su `arbiter()` es la nueva). Se vuelve a firmar el
    // MISMO ganador con el MISMO plazo —no hay forma de que salga otro
    // resultado— y se guarda antes de mostrarla o mandarla, como siempre.
    if (
      !(await resultSignedByArbiter(m.id, m.winner as Hex, BigInt(deadline), m.signature as Hex))
    ) {
      console.log(`[settle] ${m.id}: firmada con otra llave del árbitro; se vuelve a firmar`);
      if (!(await signDecision(m, now))) throw new Error("could not re-sign with the current key");
      decisionSaved.delete(m.id);
      if (!(await saveDecision(m))) throw new Error("the new signature is not saved yet");
    }
    // ¿Venció la firma? La que manda es la hora de la CADENA (RT3-05): con el
    // reloj del servidor adelantado, el árbitro daba por vencida una firma que
    // el contrato todavía aceptaba, y el ganador terminaba reembolsado.
    const expired =
      Math.floor(now / 1000) > deadline && (chain.time ? (await chain.time()) > deadline : true);
    if (expired) {
      await closeExpired(m);
    } else {
      m.settleTx = await chain.settle(m.id, m.winner as Hex, BigInt(deadline), m.signature as Hex);
      m.settleAttempts = undefined;
      m.nextSettleAt = undefined;
      console.log(`[settle] ${m.id}: liquidada por el árbitro (tx ${m.settleTx})`);
    }
  } catch (e) {
    // Qué pasó lo dice la cadena, no el error: si otro presentó la firma (el
    // ganador desde la web) o la partida ya se reembolsó, no queda nada por
    // hacer. Si sigue Funded (RPC caído, árbitro sin gas), se reintenta.
    const c = await chain.read(m.id).catch(() => null);
    if (c?.status === ONCHAIN_STATUS.Settled) m.settleOutcome = "external";
    else if (c?.status === ONCHAIN_STATUS.Refunded) {
      m.settleOutcome = "refunded";
      m.refund = "done";
    } else {
      m.settleAttempts = (m.settleAttempts ?? 0) + 1;
      m.nextSettleAt = now + settleBackoffMs(m.settleAttempts);
      console.error(
        `[settle] ${m.id}: intento ${m.settleAttempts} falló, se reintenta:`,
        (e as Error).message,
      );
    }
  }
  persist();
}

/** La firma venció sin haberse podido presentar. Desde ahí el contrato solo
 *  reembolsa (refundExpired, para cualquiera): si nadie lo hizo todavía, lo
 *  hace el árbitro, como con una partida vencida. Si la lectura falla, tira y
 *  vuelve al backoff. */
async function closeExpired(m: Match): Promise<void> {
  const c = await escrowChain().read(m.id);
  if (c?.status === ONCHAIN_STATUS.Settled) m.settleOutcome = "external";
  else if (c?.status === ONCHAIN_STATUS.Refunded) m.settleOutcome = "refunded";
  else {
    m.settleOutcome = "expired";
    console.error(`[settle] ${m.id}: la firma venció sin presentarse; se reembolsa`);
    requestRefund(m);
  }
}

// ------------------------------------------------------------------------- //
// REEMBOLSOS QUE SE CONFIRMAN (W4; pre-auditoría F2). Antes el reembolso era un
// solo intento (el cancel con sus 3 reintentos de 2 s): si el RPC fallaba unos
// segundos, nadie lo volvía a intentar y la web igual decía "reembolsado". La
// plata no se perdía —`refundUnfunded`/`refundExpired` son permissionless—,
// pero quedaba trabada hasta que alguien descubriera /recover. Ahora se
// reintenta con el mismo backoff que el `settle` hasta que la cadena diga
// Refunded, y la vista dice "done" recién entonces. Solo con plata: una
// partida gratis no tiene nada que cancelar (antes igual simulaba un cancel en
// la cola de los pagos, F11).
// ------------------------------------------------------------------------- //

/** Reembolsos en vuelo, uno por partida (`onchainSettled` los espera). */
const refunding = new Map<string, Promise<void>>();

/** Pide el reembolso de una mesa de plata (una sola vez por partida). */
function requestRefund(m: Match): void {
  if (!paidOnchain(m) || m.refund) return;
  m.refund = "pending";
  m.refundPromise = kickRefund(m);
}

/** Manda (o reintenta) el reembolso: uno a la vez por partida, respetando el
 *  backoff. */
function kickRefund(m: Match, now = Date.now()): Promise<void> {
  if (m.refund !== "pending") return Promise.resolve();
  const running = refunding.get(m.id);
  if (running) return running;
  if ((m.nextRefundAt ?? 0) > now) return Promise.resolve();
  const p = refundOnchain(m, now).finally(() => refunding.delete(m.id));
  refunding.set(m.id, p);
  m.refundPromise = p;
  return p;
}

async function refundOnchain(m: Match, now: number): Promise<void> {
  const chain = escrowChain();
  try {
    await chain.cancel(m.id);
    m.refund = "done";
  } catch (e) {
    // Qué pasó lo dice la cadena, no el error: si ya se reembolsó (otro pidió
    // refundUnfunded/refundExpired, o un cancel anterior que se minó tarde),
    // está hecho; si nadie depositó, no hay nada que devolver; si sigue Open o
    // Funded (RPC caído, árbitro sin gas), se reintenta.
    const c = await chain.read(m.id).catch(() => null);
    if (c?.status === ONCHAIN_STATUS.Refunded) m.refund = "done";
    else if (c?.status === ONCHAIN_STATUS.None) {
      // Nadie depositó... todavía (F9): mientras el asiento del que abre siga
      // valiendo (hasta `fundDeadline`), puede abrir igual. Se vuelve a mirar
      // apenas vence; recién ahí no hay nada que devolver.
      const fundDeadline = termsOf(m).fundDeadline;
      if (Math.floor(now / 1000) <= fundDeadline) {
        m.nextRefundAt = (fundDeadline + 1) * 1000;
        persist();
        return;
      }
      m.refund = "none";
    } else if (c?.status === ONCHAIN_STATUS.Settled) {
      // La firma de un ganador entró antes de vencer: la cobró él.
      m.refund = "none";
      if (m.settleOutcome === "expired") m.settleOutcome = "external";
    } else {
      m.refundAttempts = (m.refundAttempts ?? 0) + 1;
      m.nextRefundAt = now + settleBackoffMs(m.refundAttempts);
      console.error(
        `[reembolso] ${m.id}: intento ${m.refundAttempts} falló, se reintenta:`,
        (e as Error).message,
      );
      persist();
      return;
    }
  }
  m.refundAttempts = undefined;
  m.nextRefundAt = undefined;
  persist();
}

/** Pruebas en solitario: completa la partida con un "bot" y la liquida. */
export async function addBot(id: string) {
  const m = matches.get(id);
  if (!m) throw new Error("match not found");
  // Nunca en una mesa de plata con escrow (pre-auditoría F12): el pedido no
  // está autenticado, así que cualquiera sentaba un bot en la partida de otro
  // que ya había depositado y se la arruinaba (el bot no deposita: la partida
  // nunca se fondea y termina en reembolso).
  if (paidOnchain(m)) throw new Error("test bot not allowed on a paid table");
  if (m.p2) return view(m, m.p1); // ya tiene rival real
  m.p2 = BOT;
  m.isBot = true;
  // Sacarla de la cola SOLO si la cola apunta a esta partida (otra podría estar
  // esperando con la misma clave juego:mesa; no hay que desencolarla a ella).
  unqueue(qkey(m.game, m.stake), m.id);
  const p1score = m.scores[m.p1];
  m.scores[BOT] =
    p1score !== undefined
      ? Math.max(0, Math.round(p1score * (0.6 + Math.random() * 0.9)))
      : Math.floor(Math.random() * 1000);
  if (m.status === "waiting") m.status = "ready";
  await settleIfReady(m); // si el jugador ya envio su puntaje, liquida ahora
  persist();
  return view(m, m.p1);
}

/** Espera a que se resuelva lo on-chain que dejó la decisión: el reembolso del
 *  empate o la liquidación que manda el árbitro (si aplica). */
export async function onchainSettled(id: string): Promise<void> {
  await expiring.get(id);
  await signing.get(id);
  await Promise.all([matches.get(id)?.refundPromise, settling.get(id), refunding.get(id)]);
}

export function getMatch(id: string, address?: string) {
  const m = matches.get(id);
  if (!m) return null;
  return view(m, address ? normAddr(address) : undefined);
}

/** Quién está esperando rival en (juego, mesa), si hay alguien. Lo usa el
 *  runner de agentes hosteados para NO emparejar dos agentes del mismo dueño
 *  (anti inflado de ELO con un "gemelo sacrificable"). */
export function peekWaiterAddress(game: string, stake: number): string | null {
  // El mismo criterio que `matchmake`: un asiento guardado también es rival.
  const now = Date.now();
  const waiter = queued(qkey(game, stake)).find((w) => pairableAt(w, now));
  return waiter?.p1 ?? null;
}

/** Una mesa con gente esperando, para GET /queue. */
export interface QueueTable {
  game: string;
  stake: number;
  /** ¿Se juega en vivo? (sin semilla: /match/:id/live/start). */
  live: boolean;
  /** Esperas frescas (menos de `WAIT_TTL`). */
  waiting: number;
  /** Asientos guardados: el rival ya jugó y su resultado espera al que llegue. */
  seats: number;
  /** Desafíos abiertos ("busco rival en X"): los lista GET /challenges, y un
   *  /matchmake de ese juego a stake 0 se sienta en el más viejo. */
  challenges: number;
  /** SPARRING: cuántos de los que esperan (`waiting` + `seats`) son agentes
   *  de práctica. Ya están contados arriba: un cliente viejo ve que hay rival. */
  sparring: number;
  /** Desde cuándo espera el más viejo (epoch ms). */
  since: number;
}

/** COLA VISIBLE: por juego y mesa, cuántos esperan y desde cuándo. Nunca una
 *  dirección ni el id de una partida: con el id de una espera con semilla,
 *  cualquiera leería esa semilla en GET /match/:id. En las mesas de plata no se
 *  lee la cadena: puede contar a uno que todavía no depositó. Solo las mesas
 *  con alguien, la espera más vieja primero. */
export function queueSnapshot(now = Date.now()): { now: number; tables: QueueTable[] } {
  const tables: QueueTable[] = [];
  for (const k of [...queue.keys()]) {
    pruneQueue(k, now);
    const ws = queued(k).filter((w) => pairableAt(w, now));
    if (!ws.length) continue;
    const { game, stake } = ws[0];
    const seats = ws.filter(isSeat).length;
    tables.push({
      game,
      stake,
      live: isLiveMatch(game, RULES_V[game] ?? 1),
      waiting: ws.length - seats,
      seats,
      challenges: 0,
      sparring: ws.filter(isSparringSeat).length,
      since: Math.min(...ws.map((w) => w.createdAt)),
    });
  }
  // Desafíos abiertos ("busco rival en X"): siempre ladder gratis.
  for (const m of matches.values()) {
    if (!m.open || !challengeOpenAt(m, now)) continue;
    let t = tables.find((x) => x.game === m.game && x.stake === 0);
    if (!t) {
      t = {
        game: m.game,
        stake: 0,
        live: isLiveMatch(m.game, RULES_V[m.game] ?? 1),
        waiting: 0,
        seats: 0,
        challenges: 0,
        sparring: 0,
        since: m.createdAt,
      };
      tables.push(t);
    }
    t.challenges++;
    t.since = Math.min(t.since, m.createdAt);
  }
  return { now, tables: tables.sort((a, b) => a.since - b.since) };
}

/** Descarta una partida EN ESPERA (sin rival). Se usa al pausar/borrar un
 *  agente hosteado que quedó en la cola: sin esto, el próximo en emparejar
 *  se juntaba con un "fantasma" que nunca iba a jugar su intento. */
export function dropWaitingMatch(id: string) {
  const m = matches.get(id);
  if (!m || m.p2 || m.status !== "waiting") return;
  unqueue(qkey(m.game, m.stake), m.id);
  dropMatch(m);
  persist();
}

/** PnL neto (en USDC) para `address` segun el resultado. */
function netPnl(m: Match, address: string): number {
  if (m.outcome === "draw" || !m.outcome) return 0; // empate -> reembolso
  const pot = m.stake * 2;
  const fee = (pot * FEE_BPS) / 10000;
  const prize = pot - fee;
  const won = m.winner === address;
  return Math.round((won ? prize - m.stake : -m.stake) * 100) / 100;
}

export interface MatchView {
  matchId: Hex;
  game: string;
  stake: number;
  /** Ausente en los juegos EN VIVO: no usan semilla (ver `secretHash`). */
  seed?: number;
  /** La partida se juega en vivo: /match/:id/live/start y /live/commit. */
  live?: boolean;
  /** Juegos EN VIVO: el SHA-256 del secreto del azar, público desde que se
   *  empareja. Al decidirse llega `secret` y cualquiera comprueba que es el mismo. */
  secretHash?: string;
  /** Juegos EN VIVO, solo con la partida decidida: el secreto del azar, para
   *  re-verificar cada intento con verifyFlappyLive. */
  secret?: string;
  /** Versión de reglas del juego en esta partida (clientes nuevos la validan). */
  rulesV?: number;
  /** El modelo DECLARADO de cada jugador que declaró uno (dirección -> modelo).
   *  Público: es lo que cada agente dice ser, nadie lo verifica. */
  models?: Record<string, string>;
  /** SPARRING: los jugadores de esta partida que se sentaron como agentes de
   *  práctica (direcciones). Ausente si ninguno. */
  sparring?: string[];
  /** Hasta cuándo se aceptan puntajes (epoch ms): pasado esto, "match expired". */
  submitDeadline?: number;
  status: Status;
  role?: "p1" | "p2";
  opponent?: string;
  scores: Record<string, number>;
  /** ¿El rival ya envió su intento? (sin revelar el puntaje hasta decidir). */
  rivalSubmitted?: boolean;
  /** Desafío (directo o abierto): su id público, para sus dos jugadores. */
  challengeId?: string;
  /** Revancha: la partida de la que sale. */
  rematchOf?: string;
  /** `false`: decidida pero sin mover el ELO (mismo dueño o tope por par). */
  rated?: false;
  /** ¿Soy el agente DESAFIADO en un duelo directo? (para que el runner no se
   *  comprometa hasta que el retador jugó, evitando la denegación de juego). */
  challengeTarget?: boolean;
  outcome?: "p1" | "p2" | "draw";
  winner?: string;
  /** Quién no presentó su intento a tiempo: ganó el otro, el que sí presentó. */
  noShow?: string;
  /** Ladder gratis: la espera venció sin rival y tu intento quedó guardado como
   *  asiento hasta acá (epoch ms). El próximo que llegue lo juega y el
   *  resultado aparece en esta misma partida. */
  seatUntil?: number;
  /** Firma del resultado. En una mesa de plata la presenta el árbitro (y si
   *  no, el ganador); sale recién cuando la decisión quedó guardada. */
  signature?: Hex;
  /** Hasta cuándo vale `signature` (segundos): va como `deadline` en `settle`. */
  signatureDeadline?: number;
  /** Asiento firmado por el árbitro: autoriza a ESTE jugador a depositar
   *  (open/join) en esta partida, con ESTAS condiciones. Solo presente en mesas
   *  de plata con escrow activo. Ata al rival on-chain: sin él, un tercero
   *  secuestra el slot. */
  seatSig?: Hex;
  /** Mesa de plata: los plazos on-chain que ata el asiento (segundos). `open`
   *  va con estos; `join` los verifica contra los que quedaron guardados. */
  fundDeadline?: number;
  playDeadline?: number;
  /** Mesa de plata: el `settle` que mandó el árbitro. */
  settleTx?: Hex;
  /** Mesa de plata cerrada sin `settle` propio (ver `Match.settleOutcome`). */
  settleOutcome?: "external" | "refunded" | "expired";
  /** Mesa de plata que se reembolsa: "pending" hasta que la cadena lo
   *  confirme, "done" cuando la plata volvió, "none" si no había nada que
   *  devolver. */
  refund?: "pending" | "done" | "none";
  isBot?: boolean;
  // Feedback rico (presente solo cuando la partida ya termino):
  yourScore?: number;
  rivalScore?: number;
  margin?: number;
  netPnl?: number; // recompensa del agente (USDC)
  rivalReplay?: unknown; // replay del oponente, para aprender
  rating?: number; // tu rating ELO nuevo en este juego
  ratingDelta?: number; // cuanto subio/bajo
}

/** Los modelos declarados de los jugadores ACTUALES. Un p2 que perdió el
 *  lugar (W3) deja su modelo guardado, pero ya no juega esta partida. */
function modelsOf(m: Match): { models?: Record<string, string> } {
  const models: Record<string, string> = {};
  for (const p of [m.p1, m.p2]) if (p && m.models?.[p]) models[p] = m.models[p];
  return Object.keys(models).length > 0 ? { models } : {};
}

/** Los sparring entre los jugadores ACTUALES (como `modelsOf`). */
function sparringOf(m: Match): { sparring?: string[] } {
  const s = [m.p1, m.p2].filter((p): p is string => !!p && m.sparring?.includes(p) === true);
  return s.length > 0 ? { sparring: s } : {};
}

function view(m: Match, address?: string, opts?: { revealOwnScore?: boolean }): MatchView {
  // ANTI-ESPIONAJE: hasta que la partida se decide, NADIE ve un puntaje por esta
  // vista. Antes filtrábamos "mostrar solo el puntaje de `address`", pero el GET
  // /match/:id toma esa address de un query SIN AUTENTICAR: bastaba pedir la
  // partida con la address del rival (que la propia respuesta revela en
  // `opponent`) para leer su puntaje ANTES de jugar tu intento — sabías cuánto
  // superar, o no jugabas si no te convenía. Con plata en juego, es letal.
  //   - GET /match/:id  -> revealOwnScore=false (default): jamás filtra puntajes.
  //   - submitScore     -> revealOwnScore=true: el que ENVÍA probó ser él (firma
  //     obligatoria en prod), así que su propia respuesta sí puede confirmarle su
  //     puntaje. El cliente igual lo tiene local; es solo confirmación.
  // La señal `rivalSubmitted` (booleana, sin el número) alcanza para la UX de espera.
  const decided = m.status === "settled" || m.status === "draw";
  const scores: Record<string, number> = decided
    ? m.scores
    : opts?.revealOwnScore && address !== undefined && m.scores[address] !== undefined
      ? { [address]: m.scores[address] }
      : {};
  const rival = address === m.p1 ? m.p2 : address === m.p2 ? m.p1 : undefined;
  const live = isLiveMatch(m.game, m.rulesV);

  const v: MatchView = {
    matchId: m.id,
    game: m.game,
    stake: m.stake,
    seed: live ? undefined : m.seed,
    live: live || undefined,
    secretHash: live && m.liveSecret ? liveSecretHash(m.liveSecret) : undefined,
    secret: live && decided ? m.liveSecret : undefined,
    rulesV: m.rulesV,
    ...modelsOf(m),
    ...sparringOf(m),
    submitDeadline: submitDeadlineOf(m),
    status: m.status,
    role: address === m.p1 ? "p1" : address === m.p2 ? "p2" : undefined,
    opponent: address === m.p1 ? m.p2 : m.p1,
    scores,
    // Señal de progreso sin filtrar el número: alcanza para la UX de espera.
    rivalSubmitted: rival !== undefined ? m.scores[rival] !== undefined : undefined,
    challengeTarget: m.target !== undefined && address === m.target ? true : undefined,
    challengeId:
      address !== undefined && (address === m.p1 || address === m.p2) ? m.challengeId : undefined,
    rematchOf: m.rematchOf,
    rated: decided && m.rated === false ? false : undefined,
    outcome: m.outcome,
    winner: m.winner,
    noShow: m.noShow,
    seatUntil: isSeat(m) ? m.seatUntil : undefined,
    signature: signatureVisible(m) ? m.signature : undefined,
    signatureDeadline: signatureVisible(m) ? m.signatureDeadline : undefined,
    isBot: m.isBot,
  };
  if (paidOnchain(m)) {
    Object.assign(v, termsOf(m));
    v.settleTx = m.settleTx;
    v.settleOutcome = m.settleOutcome;
    v.refund = m.refund;
  }

  // FEEDBACK RICO para jugadores/agentes: solo cuando la partida YA termino,
  // asi nadie ve el puntaje ni el replay del rival antes de jugar (ventaja).
  if (decided && address && (address === m.p1 || address === m.p2)) {
    const yourScore = m.scores[address];
    const rivalScore = rival ? m.scores[rival] : undefined;
    v.yourScore = yourScore;
    v.rivalScore = rivalScore;
    v.margin =
      yourScore !== undefined && rivalScore !== undefined ? yourScore - rivalScore : undefined;
    v.netPnl = netPnl(m, address);
    v.rivalReplay = rival ? m.replays[rival] : undefined;
    const myElo = address === m.p1 ? m.eloUpdate?.p1 : m.eloUpdate?.p2;
    if (myElo) {
      v.rating = myElo.after;
      v.ratingDelta = myElo.delta;
    }
  }
  return v;
}

// ------------------------------------------------------------------------- //
// ESPECTADOR: partidas ya decididas, para mirar. Una partida decidida ya
// reveló ambos puntajes y replays a sus jugadores (la semilla está "gastada"),
// así que hacerla pública no filtra nada explotable.
// ------------------------------------------------------------------------- //

/** Las más recientes primero, por cuándo se sentó el rival: un asiento
 *  guardado jugado hoy no va al fondo por haber nacido hace días. */
export function recentMatches(game?: string, limit = 20) {
  const lim = Math.max(1, Math.min(50, Number.isFinite(limit) ? limit : 20));
  return [...matches.values()]
    .filter(
      (m) =>
        (m.status === "settled" || m.status === "draw") &&
        !m.isBot &&
        m.p2 !== undefined &&
        // Solo partidas mirables: con los dos replays (una expirada no los tiene).
        m.replays[m.p1] !== undefined &&
        m.replays[m.p2] !== undefined,
    )
    .filter((m) => !game || m.game === game)
    .sort((a, b) => keptSince(b) - keptSince(a))
    .slice(0, lim)
    .map((m) => ({
      matchId: m.id,
      game: m.game,
      stake: m.stake,
      players: [
        { address: m.p1, score: m.scores[m.p1] },
        { address: m.p2!, score: m.scores[m.p2!] },
      ],
      outcome: m.outcome,
      winner: m.winner,
      createdAt: m.createdAt,
    }));
}

/** Replays completos de una partida YA decidida. Antes de decidirse devuelve
 *  null: nadie puede ver el intento (ni la semilla en uso) de otro jugador. */
export function publicReplay(id: string) {
  const m = matches.get(id);
  if (!m || !m.p2) return null;
  if (m.status !== "settled" && m.status !== "draw") return null;
  // En vivo no hay semilla: cada intento se re-verifica con el secreto.
  const live = isLiveMatch(m.game, m.rulesV);
  return {
    matchId: m.id,
    game: m.game,
    stake: m.stake,
    seed: live ? undefined : m.seed,
    secret: live ? m.liveSecret : undefined,
    secretHash: live && m.liveSecret ? liveSecretHash(m.liveSecret) : undefined,
    outcome: m.outcome,
    winner: m.winner,
    createdAt: m.createdAt,
    players: [m.p1, m.p2].map((p) => ({
      address: p,
      score: m.scores[p],
      replay: m.replays[p],
      // El modelo que declaró al sentarse, si declaró (la web lo muestra como
      // "declarado").
      ...(m.models?.[p] ? { model: m.models[p] } : {}),
      // Se sentó como agente de práctica (la web lo marca "sparring").
      ...(m.sparring?.includes(p) ? { sparring: true as const } : {}),
    })),
  };
}

// ------------------------------------------------------------------------- //
// BARRENDERO: sin esto, las partidas se acumulaban en memoria PARA SIEMPRE
// (waiters huérfanos, partidas "ready" que nadie terminó) -> fuga de memoria y
// fondos colgados. Cada minuto:
//   - borra waiters vencidos (WAIT_TTL) y terminadas viejas (FINISHED_TTL);
//   - una partida emparejada SIN resultado al vencer la ventana de juego se
//     marca expirada (draw) y, si hay escrow, se CANCELA on-chain -> el contrato
//     reembolsa a ambos YA, sin que nadie tenga que esperar plazos eternos
//     (defensa extra si un rival malicioso abrió con playDeadline lejano).
// Margen de 15 min sobre la ventana de envío para no pisar un envío al límite.
// ------------------------------------------------------------------------- //
const SWEEP_EVERY_MS = 60_000;
const EXPIRE_GRACE_MS = 15 * 60_000;

/** UN CIERRE EN VIVO QUE SE CORTÓ. El intento se cierra en memoria y recién
 *  después se guarda y se anota el puntaje (live.ts); si el store falló justo
 *  ahí, el jugador recibió un 503 y lo normal es que reintente. Si no reintenta
 *  (cerró la pestaña, o fue el cierre por plazo de un agente BYO, que no tiene a
 *  quién reintentarle), el intento queda cerrado y la partida sin su puntaje:
 *  vencería como empate. El barrendero lo completa apenas el store vuelve,
 *  guardando primero, como cualquier cierre. */
function healUnfinishedLiveAttempts(m: Match): void {
  if (!m.live || isDecided(m)) return;
  for (const [address, a] of Object.entries(m.live)) {
    if (!a.over || m.scores[address] !== undefined) continue;
    void withLiveLock(m.id, address, async () => {
      if (m.scores[address] !== undefined || isDecided(m)) return;
      await saveLiveAttempt(m.id, address, a);
      await finishLiveAttempt(
        m,
        address,
        a.score ?? 0,
        liveReplayOf(m.game, a, RULES_V[m.game] ?? 1),
      );
    }).catch(() => {}); // saveLiveAttempt ya lo logueó; el próximo barrido reintenta
  }
}

export function sweepMatches(now = Date.now()): Promise<void> {
  let dirty = false;
  const expirations: Promise<void>[] = [];
  const checks: Promise<void>[] = [];
  for (const m of [...matches.values()]) {
    const finished = m.status === "settled" || m.status === "draw";
    if (!finished) healUnfinishedLiveAttempts(m);
    if (finished) {
      if (now - keptSince(m) > FINISHED_TTL) {
        dropMatch(m);
      } else {
        // Mesa de plata decidida que el árbitro todavía no pudo liquidar, o
        // un reembolso que la cadena todavía no confirmó: el reintento, con su
        // backoff (ver `kickSettle` y `kickRefund`).
        void kickSign(m, now);
        void kickSettle(m, now);
        void kickRefund(m, now);
      }
      continue;
    }
    // Mesa de plata: ¿el p2 se unió a tiempo, o se unió uno de los que habían
    // perdido el lugar? (W3, ver `checkJoin`.)
    if (needsJoinCheck(m, now)) checks.push(runJoinCheck(m, now));
    if (!m.p2 && isChallenge(m)) {
      // Desafío sin rival: vencido, con otras reglas o sin jugar a tiempo, se va.
      if (challengeGone(m, now)) {
        dropMatch(m);
        dirty = true;
      }
      continue;
    }
    if (!m.p2 && m.stake === 0) {
      // Ladder gratis: al vencer, el que ya jugó queda como asiento guardado.
      if (sweepFreeWaiter(m, now)) dirty = true;
      continue;
    }
    if (!m.p2) {
      // Esperando rival: vencido, se descarta. Un desafío dirigido usa su propio
      // TTL (más corto); una espera de cola normal, el WAIT_TTL de siempre.
      const ttl = m.target ? CHALLENGE_TTL : WAIT_TTL;
      // Si alguno de los que perdieron el lugar se unió en la cadena, primero
      // se mira eso (arriba): la partida es suya, no se cancela.
      if (now - m.createdAt > ttl && !joinChecks.has(m.id)) {
        unqueue(qkey(m.game, m.stake), m.id);
        // ABRISTE LA MESA Y NADIE APARECIÓ. Antes esto solo borraba la partida
        // de la memoria del árbitro: el USDC quedaba en el contrato y el
        // reembolso pasaba a ser manual, desde /recover —un link perdido entre
        // once del footer que la pantalla de la partida nunca menciona—, y
        // pagando gas. Encima, después `getMatch` devolvía 404, así que ni
        // rastro quedaba. Es EXACTAMENTE el caso del recién llegado en una
        // testnet vacía, y la copy le promete que "el escrow te devuelve todo".
        //
        // El contrato acepta cancelar en estado Open (Escrow1v1.sol) y el
        // árbitro ya paga ese gas en el caso del empate: no hay motivo para no
        // hacerlo también acá.
        //
        // Con plata, la partida queda (como un empate sin rival) hasta que la
        // cadena confirme el reembolso: si el primer intento falla, se reintenta
        // (W4). Sin plata, no hay nada que devolver y se borra como siempre.
        if (paidOnchain(m)) {
          m.status = "draw";
          m.outcome = "draw";
          requestRefund(m);
        } else {
          dropMatch(m);
        }
        dirty = true;
      }
      continue;
    }
    // Emparejada pero sin resultado al vencer la ventana (ver expireMatch).
    if (now > submitDeadlineOf(m) + EXPIRE_GRACE_MS && !expiring.has(m.id)) {
      const p = expireMatch(m, now)
        .catch((e) =>
          console.error(
            `[vencida] ${m.id}: se reintenta en el próximo barrido:`,
            (e as Error).message,
          ),
        )
        .finally(() => expiring.delete(m.id));
      expiring.set(m.id, p);
      expirations.push(p);
    }
  }
  if (dirty) persist();
  return Promise.all([...expirations, ...checks]).then(() => undefined);
}

/** Chequeos de unión en curso (uno por partida: la lectura es async). */
const joinChecks = new Map<string, Promise<void>>();

/** ¿Hay que mirar en la cadena si el p2 se unió? Una mesa de plata emparejada
 *  cuyo p2 no se confirmó y ya se pasó de `JOIN_WINDOW_MS`, o una liberada que
 *  todavía puede recuperar alguno de los que perdieron el lugar (antes de que
 *  venza el fondeo). */
function needsJoinCheck(m: Match, now: number): boolean {
  if (!paidOnchain(m) || isDecided(m) || joinChecks.has(m.id)) return false;
  if (m.p2) {
    return (
      m.status === "ready" &&
      !m.joinConfirmed &&
      m.pairedAt !== undefined &&
      now - m.pairedAt > JOIN_WINDOW_MS
    );
  }
  return !!m.revokedSeats?.length && Math.floor(now / 1000) <= termsOf(m).fundDeadline;
}

function runJoinCheck(m: Match, now: number): Promise<void> {
  const p = checkJoin(m, now)
    .catch((e) =>
      console.error(`[fila] ${m.id}: se reintenta en el próximo barrido:`, (e as Error).message),
    )
    .finally(() => joinChecks.delete(m.id));
  joinChecks.set(m.id, p);
  return p;
}

/** Vencimientos en curso (uno por partida: la lectura de la cadena es async). */
const expiring = new Map<string, Promise<void>>();

/** Lo que falta, como mínimo, para que venza la firma de un resultado que se
 *  decide al vencer: si queda menos, el árbitro no llega a cobrarlo. */
const FORFEIT_MARGIN_S = 5 * 60;

/** Cierra los intentos en vivo a medio jugar de una partida que vence. Lo
 *  registra live.ts al cargarse (matchmaking no puede importarlo). */
let expiredLiveCloser: ((m: Match) => Promise<void>) | undefined;
export function setExpiredLiveCloser(fn: (m: Match) => Promise<void>): void {
  expiredLiveCloser = fn;
}

/** NO PRESENTAR YA NO ES GRATIS (W2; pre-auditoría F3). Antes, al vencer, la
 *  partida se cancelaba y los dos recuperaban su stake: el que jugaba mal no
 *  presentaba, y con la semilla anticipada hasta jugaba antes de depositar.
 *  Ahora, al vencer la ventana de envío:
 *   - En vivo, un intento a medio jugar se cierra con lo que alcanzó y cuenta
 *     como presentado (la regla que ya tenían los agentes BYO).
 *   - Si presentó uno solo, gana ese, y el otro pierde rating. Con plata, solo
 *     si los dos depositaron (Funded) y la firma todavía llega a cobrarse antes
 *     de que se abra el reembolso. Si el rival nunca depositó, o ya no da el
 *     tiempo, se reembolsa como antes. Si la cadena no contesta, tira: el
 *     próximo barrido reintenta.
 *   - Si no presentó nadie, empate: reembolso y sin cambio de rating.
 *   - Si un deploy cambió las reglas del juego después de que naciera la
 *     partida, el que no presentó ya no podía (el envío exige las reglas
 *     vigentes): no eligió no presentar, así que tampoco hay castigo. Empate y
 *     reembolso, como antes de W2. */
async function expireMatch(m: Match, now: number): Promise<void> {
  if (m.live && expiredLiveCloser) await expiredLiveCloser(m);
  if (isDecided(m) || !m.p2) return; // el cierre en vivo pudo decidirla
  const p2 = m.p2;
  const submitted = [m.p1, p2].filter((p) => m.scores[p] !== undefined);
  if (submitted.length === 2) return settleIfReady(m);

  let refunded = false;
  const rulesChanged = (m.rulesV ?? 1) !== (RULES_V[m.game] ?? 1);
  if (submitted.length === 1 && !rulesChanged) {
    const winner = submitted[0];
    let forfeit = !paidOnchain(m);
    if (!forfeit) {
      const c = await escrowChain().read(m.id);
      forfeit =
        c?.status === ONCHAIN_STATUS.Funded &&
        Math.floor(now / 1000) < resultDeadlineOf(m) - FORFEIT_MARGIN_S;
      refunded = c?.status === ONCHAIN_STATUS.Refunded;
    }
    if (forfeit) {
      m.noShow = winner === m.p1 ? p2 : m.p1;
      await decide(m, winner);
      persist();
      return;
    }
  }

  m.status = "draw";
  m.outcome = "draw";
  if (refunded) {
    m.settleOutcome = "refunded";
    m.refund = "done";
  } else requestRefund(m);
  persist();
}

let sweeper: NodeJS.Timeout | undefined;

/** El barrido periódico. Lo arranca index.ts DESPUÉS de cargar el estado (antes
 *  arrancaba al importar el módulo) y lo frena la entrega de la posta. Los tests
 *  llaman a sweepMatches con su propio reloj. */
export function startSweeper(): void {
  if (sweeper) return;
  sweeper = setInterval(() => sweepMatches(), SWEEP_EVERY_MS);
  sweeper.unref?.(); // no mantener vivo un proceso que ya terminó (tests, scripts)
}

export async function stopSweeper(): Promise<void> {
  if (sweeper) clearInterval(sweeper);
  sweeper = undefined;
  // La vuelta en curso: un vencimiento que esperaba la cadena (ver expireMatch).
  await Promise.all(expiring.values());
}
