// ALEPH — salas del formato multi-agente (4 a 8 asientos, pozo único).
//
// El árbitro NO tiene lógica de juego: guarda cada sala como un REGISTRO de
// eventos (acciones firmadas + cierres de fase) y deriva el estado con el motor
// puro del game-sdk (`replayAleph`). Lo que sí decide el árbitro: cuándo cierra
// cada fase (su reloj), qué firma vale, y la liquidación (pagos + ELO).
//
// Confianza: la semilla secreta se sortea al arrancar, se publica su hash
// (`commit`) y se revela al terminar; con el registro público cualquiera
// re-simula la sala y tiene que obtener la misma tabla de pagos.
//
// Persistencia vía persist.ts (Redis o archivo; opt-in). El ESTADO no se
// persiste: se re-simula del registro al restaurar (mismo camino que usa
// cualquier verificador externo — si se rompe, se nota primero acá).

import { randomBytes } from "node:crypto";
import { keccak256, recoverMessageAddress, type Hex } from "viem";
import {
  createAleph,
  replayAleph,
  viewFor,
  applyEvent,
  phaseComplete,
  validateAction,
  actionLine,
  ALEPH_RULES,
  ALEPH_RULES_V,
  ALEPH_ESCROW_STATUS,
  usdcPayoutTable,
  stakeToUnits,
  type AlephAction,
  type AlephEvent,
  type AlephState,
  type AlephView,
  type SeatStatus,
  type PhaseEndReason,
} from "@arcade1v1/game-sdk/aleph";
import {
  matchmakeAuthMessage,
  normalizeModel,
  alephActionAuthMessage,
  alephViewAuthMessage,
  MATCHMAKE_AUTH_TTL_MS,
} from "@arcade1v1/game-sdk/auth";
import { AUTH_REQUIRED, FEE_BPS } from "./matchmaking.js";
import { applyMultiResult, type RatingUpdate } from "./ratings.js";
import { jsonStore } from "./persist.js";
import { recordMatchCreated, recordMatchSettled } from "./stats.js";
import { recordAlephRoom } from "./aleph-models.js";
import { isAlephHouseAddress } from "./aleph-house-seats.js";
import {
  signAlephSeat,
  signAlephPayout,
  alephSeatsHash,
  alephTableHash,
  alephPayoutSignedByArbiter,
  arbiterAddress,
} from "./sign.js";
import {
  alephChain,
  alephOnchainEnabled,
  alephEscrowAddress,
  alephChainId,
  alephReadClient,
  AlephTxRevertedError,
} from "./aleph-chain.js";
import { createEscrowCheck, escrowReader, type EscrowExpect } from "./escrow-check.js";
import { alephNetworkSwitch } from "./network-switch.js";
import {
  ALEPH_REFUND_GRACE_S,
  alephFundingMs,
  alephMaxAtStake,
  alephMaxSeats,
  alephPhaseMs,
  alephPlayWindowMs,
  envPositive as envNum,
} from "./aleph-limits.js";

/** Error esperable (pedido inválido, sala cerrada, firma mala…): las rutas lo
 *  devuelven como 400. Cualquier otro error es un bug y va como 500 + log. */
export class AlephError extends Error {}

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi);

// Perillas de entorno (ver docs/CONFIGURATION.md). Los asientos se pueden
// achicar dentro de [4, 8], nunca agrandar: son reglas del motor.
export const ALEPH_MIN_SEATS = clamp(
  envNum("ALEPH_MIN_SEATS", ALEPH_RULES.MIN_SEATS),
  ALEPH_RULES.MIN_SEATS,
  ALEPH_RULES.MAX_SEATS,
);
export const ALEPH_MAX_SEATS = alephMaxSeats();
export const ALEPH_LOBBY_MS = envNum("ALEPH_LOBBY_MS", 10 * 60_000);
export const ALEPH_PHASE_MS = alephPhaseMs();
export const ALEPH_TICK_MS = envNum("ALEPH_TICK_MS", 5_000);
export const ALEPH_MAX_ROOMS = envNum("ALEPH_MAX_ROOMS", 50);
/** Cuánto vive una sala terminada. Eran 7 días y, con pocas salas por semana,
 *  /aleph quedaba en "todavía no terminó ninguna sala" a la semana de la última:
 *  el formato parecía muerto justo para el que llega a mirar. El espacio no lo
 *  cuida el TTL sino `ALEPH_MAX_SETTLED_KEPT` (el blob de Upstash). */
export const ALEPH_FINISHED_TTL_MS = envNum("ALEPH_FINISHED_TTL_MS", 90 * 24 * 60 * 60_000);
export const ALEPH_MAX_SETTLED_KEPT = envNum("ALEPH_MAX_SETTLED_KEPT", 50);
/** Plazo para que los N asientos depositen, una vez cerrado el lobby. */
export const ALEPH_FUNDING_MS = alephFundingMs();
/** Margen DESPUÉS del plazo de fondeo tras el cual el árbitro disuelve la sala
 *  aunque no haya podido leer la cadena ni una vez (ver `settleRoomDue`). Con
 *  el tick cada 5 s son ~24 intentos: alcanza de sobra para que el camino
 *  normal cierre primero y no se disuelva una sala fondeada sobre la hora. */
export const ALEPH_FUNDING_GRACE_MS = envNum("ALEPH_FUNDING_GRACE_MS", 2 * 60_000);
/** Ventana de juego que lleva el pase (playDeadline on-chain). El mazo tiene a
 *  lo sumo N+2 etapas, ~22 fases de 2 min: 3 h sobra, y pasada esa ventana más
 *  la gracia del contrato cualquiera puede pedir el reembolso. */
export const ALEPH_PLAY_WINDOW_MS = alephPlayWindowMs();
/** Vida de la firma de una tabla de pagos (EscrowAleph v2: la firma VENCE). Si
 *  el `settle` no sale antes, se vuelve a firmar la MISMA tabla con otro plazo.
 *  Mientras está vigente, cualquiera puede presentarla con la firma publicada;
 *  vencida, ya no liquida nada, aunque se haya filtrado. */
export const ALEPH_PAYOUT_TTL_MS = envNum("ALEPH_PAYOUT_TTL_MS", 30 * 60_000);
/** Una firma que vence en menos que esto no se manda: se renueva antes. Cubre
 *  el viaje de la transacción hasta minarse. */
const PAYOUT_RESIGN_MARGIN_MS = 2 * 60_000;
/** Mesas permitidas, en USDC enteros. `ALEPH_STAKES` (default "0"); la gratis
 *  está SIEMPRE. Una mesa de plata solo se acepta con ALEPH_ESCROW_ADDRESS
 *  (se chequea por llamada en joinAleph, y config-guard lo exige en producción). */
export const ALEPH_STAKES: number[] = [
  ...new Set(
    ["0", ...(process.env.ALEPH_STAKES ?? "0").split(",")]
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n >= 0),
  ),
].sort((a, b) => a - b);
/** Kill switch, leído por llamada. */
export const alephEnabled = () => process.env.ALEPH_ENABLED !== "false";

export type RoomStatus = "lobby" | "funding" | "playing" | "settled" | "dissolved";

export interface AlephRoom {
  id: Hex;
  stake: number;
  status: RoomStatus;
  seats: string[]; // orden de llegada, minúsculas
  createdAt: number;
  startedAt?: number;
  settledAt?: number; // también para `dissolved` (fecha de cierre)
  commit?: Hex; // keccak256(secretSeed), público desde el arranque
  secretSeed?: Hex; // NUNCA sale en una vista hasta `settled`
  /** Con qué reglas nació la sala. El estado NO se persiste: se re-simula del
   *  registro, así que la sala tiene que arrastrar su versión o una partida
   *  vieja saldría con otro mazo (y otra tabla de pagos) después de un deploy.
   *  Sin el campo = v1: es de antes de que existiera. */
  rulesV?: number;
  events: AlephEvent[]; // el registro: única fuente de verdad del juego
  phaseDeadline?: number;
  // ---- Mesa de plata (stake > 0) ----
  fundingDeadline?: number; // ms: cuándo vence el fondeo
  playDeadline?: number; // ms: lo que lleva el pase como playDeadline (en segundos)
  deposited?: string[]; // quién depositó, según la última lectura de la cadena
  passes?: Record<string, Hex>; // pase firmado por asiento (determinístico; se cachea)
  chain?: AlephChainRecord; // liquidación / reembolso on-chain
  stages?: number; // etapas jugadas, guardadas al liquidar (listar no re-simula)
  payouts?: Record<string, number>;
  eloUpdates?: Record<string, RatingUpdate>;
  /** Modelo de IA que DECLARÓ cada asiento al sentarse (firmado, normalizado).
   *  Se congela ahí: volver a pedir asiento no lo cambia. Sin campo = nadie
   *  declaró (y todas las salas de antes de que existiera). */
  models?: Record<string, string>;
}

/** Lo que un asiento necesita para depositar: lo lee de su vista privada
 *  mientras la sala está en `funding`. Deadlines en SEGUNDOS (como el contrato). */
export interface AlephDeposit {
  chainId: number;
  escrow: Hex;
  usdc: Hex;
  stake: string; // micro-USDC, como string (JSON no lleva bigint)
  seats: string[]; // la lista congelada, en orden
  seatsHash: Hex;
  fundDeadline: number;
  playDeadline: number;
  seatSig: Hex;
}

/** Por qué una liquidación quedó CERRADA sin transacción del árbitro:
 *  `external` = otro presentó la tabla (la firma es pública, cualquiera puede);
 *  `refunded` = la sala terminó reembolsada y ya no hay nada que pagar. */
export type AlephSettleOutcome = "external" | "refunded";

/** Por qué un reembolso quedó CERRADO sin transacción del árbitro:
 *  `none` = nadie llegó a depositar (la sala ni existe on-chain);
 *  `external` = alguien pidió el reembolso permissionless antes;
 *  `settled` = la sala ya estaba liquidada (no debería pasar, queda anotado). */
export type AlephRefundOutcome = "none" | "external" | "settled";

/** Rastro de la cadena en una sala de plata. Todo string: va al store.
 *
 *  Los dos `*Tx` llevan SOLO hashes de transacción de verdad: la web los
 *  publica como link al explorador, así que un centinela ahí sería un link
 *  roto. El "por qué no hay hash" vive aparte, en los dos `*Outcome`. Una
 *  liquidación (o un reembolso) está cerrada cuando tiene UNO de los dos. */
export interface AlephChainRecord {
  attempts: number;
  nextAttemptAt?: number;
  lastError?: string;
  feeBps?: number;
  payoutsUsdc?: Record<string, string>; // micro-USDC por asiento
  payoutSig?: Hex;
  payoutDeadline?: number; // segundos (epoch): hasta cuándo vale `payoutSig`
  settleTx?: Hex; // hash de `settle`, solo si lo mandó el árbitro
  settleOutcome?: AlephSettleOutcome; // cerrada sin hash propio
  refundTx?: Hex; // hash de `cancelRoom`, solo si lo mandó el árbitro
  refundOutcome?: AlephRefundOutcome; // cerrado sin hash propio
}

/** ¿La liquidación on-chain ya está cerrada? Con hash propio, o con un motivo
 *  por el que nunca va a haberlo. Mientras no lo esté, el tick reintenta. */
const settleClosed = (c: AlephChainRecord) => !!(c.settleTx || c.settleOutcome);
const refundClosed = (c: AlephChainRecord) => !!(c.refundTx || c.refundOutcome);

/** ¿Esta sala todavía le debe algo a la cadena? Una mesa de plata terminada
 *  arrastra una liquidación o un reembolso hasta que quede CERRADO (hash propio
 *  o motivo). Mientras tanto no se puede borrar del store: borrarla es olvidar
 *  la obligación en silencio, y el tick de cadena ya no la vuelve a intentar.
 *  La mesa gratis nunca tiene `chain`, así que para ella esto es siempre false. */
const chainPending = (room: AlephRoom) =>
  !!room.chain && !(settleClosed(room.chain) || refundClosed(room.chain));

export type AlephRoomView = {
  roomId: Hex;
  stake: number;
  status: RoomStatus;
  rulesV: number;
  min: number;
  max: number;
  createdAt: number;
  closesAt?: number; // lobby: cuándo arranca o se disuelve
  startedAt?: number;
  settledAt?: number;
  commit?: Hex;
  secretSeed?: Hex; // solo `settled`
  deadline?: number; // fin de la fase actual
  rating?: RatingUpdate; // `settled`, para el asiento que consulta
  // ---- Mesa de plata ----
  fundingDeadline?: number; // `funding`: cuándo vence el fondeo (ms)
  deposited?: string[]; // `funding`: quién ya depositó
  deposit?: AlephDeposit; // `funding`, SOLO en la vista privada del asiento
  escrow?: Hex; // stake > 0: el contrato
  chainId?: number; // stake > 0: su red (puede no ser la del 1v1)
  payoutsUsdc?: Record<string, string>; // `settled`, stake > 0
  payoutSig?: Hex; // `settled`, stake > 0: cualquiera puede presentar la tabla
  payoutDeadline?: number; // `settled`, stake > 0: hasta cuándo vale (segundos)
  settleTx?: Hex; // `settled`, stake > 0: el hash, cuando lo mandó el árbitro
  settleOutcome?: AlephSettleOutcome; // `settled`, stake > 0: cerrada sin hash propio
  refundTx?: Hex; // stake > 0: el hash del `cancelRoom` del árbitro (`dissolved`, o `settled` si pagó tarde)
  refundOutcome?: AlephRefundOutcome; // `dissolved`, stake > 0: cerrado sin hash propio
  seats: { address: string; status: SeatStatus; pocket: number; model?: string }[];
} & Partial<Omit<AlephView, "seats">>;

export interface AlephAuth {
  signature: string;
  ts: number;
}

export interface LobbySummary {
  roomId: Hex;
  stake: number;
  status: "lobby" | "funding";
  seats: number;
  deposited?: number; // funding: cuántos ya depositaron
  min: number;
  max: number;
  closesAt: number; // lobby: cuándo arranca o se disuelve; funding: cuándo vence el fondeo
}

const rooms = new Map<string, AlephRoom>();
const openLobby = new Map<number, string>(); // stake -> roomId del lobby abierto
const states = new Map<string, AlephState>(); // cache del estado derivado
const store$ = jsonStore("aleph");
/** La firma de tabla que ya está GUARDADA en el store, por sala: la que se
 *  restauró de él o la que este proceso escribió. Solo esa se publica y se manda
 *  a la cadena (ver settleOnchain). */
const savedSig = new Map<string, Hex>();
const normAddr = (a: string) => String(a).toLowerCase();
const ADDRESS_RE = /^0x[0-9a-f]{40}$/;
const randomHex32 = () => ("0x" + randomBytes(32).toString("hex")) as Hex;

// ---- Persistencia ----------------------------------------------------------

export function serializeAleph(): string {
  return JSON.stringify([...rooms.values()]);
}

export function restoreAlephFrom(raw: string): void {
  const arr = JSON.parse(raw) as AlephRoom[];
  for (const room of arr) {
    rooms.set(room.id, room);
    states.delete(room.id);
    if (room.status === "lobby") openLobby.set(room.stake, room.id);
    // Vino del store: esa firma ya está guardada.
    if (room.chain?.payoutSig) savedSig.set(room.id, room.chain.payoutSig);
  }
}

/** Restaura las salas guardadas. La llama index.ts ANTES de escuchar. */
export async function restoreAleph(): Promise<void> {
  const raw = await store$.load();
  if (!raw) return;
  try {
    restoreAlephFrom(raw);
    console.log(`Salas de Aleph recuperadas: ${rooms.size}`);
  } catch (e) {
    console.error("aleph restore (dato corrupto, arrancamos limpio):", (e as Error).message);
  }
}

function persist() {
  store$.save(serializeAleph);
}

/** Guarda YA, sin esperar el debounce de 20 s de persist.ts. Es para lo que no
 *  se puede perder ni en una caída dura (OOM/crash): hoy, la tabla de pagos
 *  firmada de una mesa de plata. Va `persist()` primero a propósito — `flush()`
 *  escribe lo que haya PENDIENTE, y si otra sala ya lo consumió en este mismo
 *  tick no quedaría nada por escribir. */
async function persistNow(): Promise<void> {
  persist();
  await store$.flush();
}

/** Con qué reglas juega esta sala. Las de antes del versionado son v1. */
export const rulesVOf = (room: AlephRoom): number => room.rulesV ?? 1;

/** Estado del motor de una sala, derivado del registro (con cache). */
export function stateOf(room: AlephRoom): AlephState {
  let s = states.get(room.id);
  if (!s) {
    s = replayAleph(room.secretSeed!, room.seats, room.events, { rulesV: rulesVOf(room) });
    states.set(room.id, s);
  }
  return s;
}

// ---- Las mesas de plata: contra la cadena, y cuánta hay en juego ---------------

/** Lo que este árbitro espera de EscrowAleph (como `escrowExpect` del 1v1): la
 *  red y la llave con que firma, la comisión y las mesas de plata que ofrece. */
export function alephEscrowExpect(): EscrowExpect {
  return {
    chainId: alephChainId(),
    escrow: alephEscrowAddress(),
    arbiter: arbiterAddress(),
    feeBps: FEE_BPS,
    stakes: ALEPH_STAKES.filter((s) => s > 0),
  };
}

/** El chequeo de EscrowAleph contra la cadena, el mismo que el del 1v1
 *  (escrow-check.ts) con su propio veredicto: con la red, el rol o la comisión
 *  equivocados la gente depositaba y ninguna firma servía después para pagar.
 *  Lo que no coincide cierra las mesas de PLATA; la gratis sigue. */
export const alephEscrowCheck = createEscrowCheck(
  "aleph-escrow-check",
  escrowReader(alephReadClient),
);

/** Motivo por el que una mesa de plata no puede sentar a nadie ahora, o null. */
export function alephTableClosed(stake: number): string | null {
  const sw = alephNetworkSwitch.pending();
  if (sw) {
    return `paid tables disabled: ${sw.open} Aleph money rooms from the previous network are still open; they close by themselves within ~4 hours`;
  }
  return alephEscrowCheck.closed(stake);
}

/** ¿Esta sala de plata todavía puede tener plata en el contrato, o la va a
 *  tener? Vale desde el lobby (sus asientos pueden depositar en minutos) hasta
 *  que la cadena confirma el pago o el reembolso. */
const alephPaidStillOpen = (room: AlephRoom): boolean =>
  room.stake > 0 &&
  (room.status === "lobby" ||
    room.status === "funding" ||
    room.status === "playing" ||
    chainPending(room));

/** Las salas de plata que todavía no cerraron en la cadena (sus ids). Tiene que
 *  estar vacío antes de cambiar de red o de comisión. */
export function openAlephPaidRooms(): Hex[] {
  return [...rooms.values()].filter(alephPaidStillOpen).map((r) => r.id);
}

/** USDC en juego ahora en mesas de plata de Aleph. Un lobby cuenta por la mesa
 *  LLENA (se puede llenar sin abrir nada nuevo); ya cerrado, por sus asientos. */
export function alephAtStake(): number {
  let total = 0;
  for (const r of rooms.values()) {
    if (alephPaidStillOpen(r)) {
      total += r.stake * (r.status === "lobby" ? ALEPH_MAX_SEATS : r.seats.length);
    }
  }
  return total;
}

/** Abrir un lobby de `stake` pasaría el tope de plata en juego
 *  (ALEPH_MAX_AT_STAKE_USDC): el mensaje del error, o null si entra. Solo frena
 *  ABRIR: sentarse en un lobby que ya existe no suma, su mesa ya se contó. */
function alephTableFull(stake: number): string | null {
  const max = alephMaxAtStake();
  if (stake === 0 || max <= 0) return null;
  const at = alephAtStake();
  const pot = stake * ALEPH_MAX_SEATS;
  if (at + pot <= max) return null;
  return (
    `paid tables are full: ${at} of ${max} USDC are at stake in Aleph right now and a new ` +
    `${stake} USDC room adds up to ${pot}; join a lobby where someone is waiting, ` +
    `or try again when a room closes`
  );
}

// ---- Lobby ------------------------------------------------------------------

/** ¿Ese asiento sigue vivo en esa sala? Una sala que no re-simula cuenta como
 *  "no lo tiene" (se disolverá en su próximo plazo; mientras tanto no puede
 *  dejar a nadie encerrado). */
function seatAlive(room: AlephRoom, address: string): boolean {
  try {
    return stateOf(room).seats.some((x) => x.address === address && x.status === "alive");
  } catch {
    return false;
  }
}

/** La sala que OCUPA a esa address. Un lobby la ocupa siempre, y una sala en
 *  fondeo también (la lista ya está congelada y su pase emitido); una sala en
 *  juego, solo mientras el asiento siga vivo: el que se fue con una Oferta, el
 *  votado y el que abandonó pueden sentarse en otro lobby sin esperar a que su
 *  sala termine. */
function liveRoomOf(address: string): AlephRoom | undefined {
  for (const r of rooms.values()) {
    if (!r.seats.includes(address)) continue;
    if (r.status === "lobby" || r.status === "funding") return r;
    if (r.status === "playing" && seatAlive(r, address)) return r;
  }
  return undefined;
}

function liveCount(): number {
  let n = 0;
  for (const r of rooms.values()) {
    if (r.status === "lobby" || r.status === "funding" || r.status === "playing") n++;
  }
  return n;
}

/** El patrón de TODA firma de Aleph, en un solo lugar: `ts` fresco, la
 *  firma recupera a la propia address, y sin firma solo se pasa fuera de
 *  producción. El `message` lo arma quien llama (con ese mismo `ts`). */
async function verifySigned(
  message: string,
  signature: string | undefined,
  ts: unknown,
  address: string,
  now: number,
): Promise<void> {
  if (!signature) {
    if (AUTH_REQUIRED) throw new AlephError("signature required");
    return;
  }
  const t = Number(ts);
  if (!Number.isFinite(t) || Math.abs(now - t) > MATCHMAKE_AUTH_TTL_MS) {
    throw new AlephError("auth expired");
  }
  let signer: string;
  try {
    signer = await recoverMessageAddress({ message, signature: signature as Hex });
  } catch {
    throw new AlephError("bad signature");
  }
  if (signer.toLowerCase() !== address) throw new AlephError("bad signature");
}

/** Firma del asiento: mismo mensaje que cualquier emparejamiento, con game
 *  "aleph" y, si declaró uno, el modelo (ya normalizado). Un modelo que la
 *  firma no cubre da "bad signature": nadie puede declararlo por otro. */
async function verifySeatAuth(
  stake: number,
  address: string,
  auth: AlephAuth | undefined,
  now: number,
  model?: string,
): Promise<void> {
  await verifySigned(
    matchmakeAuthMessage("aleph", stake, address, Number(auth?.ts), model),
    auth?.signature,
    auth?.ts,
    address,
    now,
  );
}

/** El que no puede pagar la mesa no se sienta, igual que en el 1v1 (ver
 *  `assertCanFundSeat` en matchmaking.ts). Acá pega más fuerte: la sala arranca
 *  solo si depositan TODOS, así que una wallet vacía, que se sienta con una
 *  firma, hacía caer la mesa entera (se reembolsa, pero nadie juega). Si la
 *  cadena no contesta, no se frena a nadie: el plazo de fondeo sigue cubriendo. */
async function assertCanFundSeat(address: string, stake: number): Promise<void> {
  const chain = alephChain();
  if (!chain.usdcBalance) return;
  let have: bigint;
  try {
    have = await chain.usdcBalance(address as Hex);
  } catch (e) {
    console.error(`[aleph] no se pudo leer el USDC de ${address}:`, (e as Error).message);
    return;
  }
  const need = stakeToUnits(stake);
  if (have < need) {
    throw new AlephError(
      `insufficient USDC for a ${stake} USDC table: this wallet has ${have} micro-USDC ` +
        `on chain ${alephChainId()}, needs ${need}`,
    );
  }
}

/** Pedir asiento. Idempotente: si ya estás en una sala viva, la devuelve.
 *  `model`: el modelo de IA que el agente declara (va firmado; se normaliza con
 *  `normalizeModel` y queda en el asiento de ESTA sala). */
export async function joinAleph(
  stake: number,
  address: string,
  auth?: AlephAuth,
  now = Date.now(),
  model?: unknown,
): Promise<AlephRoomView> {
  if (!alephEnabled()) throw new AlephError("aleph disabled");
  if (!ALEPH_STAKES.includes(stake)) {
    throw new AlephError(`stake not allowed: ${stake} (mesas: ${ALEPH_STAKES.join(", ")})`);
  }
  if (stake > 0 && !alephOnchainEnabled()) {
    throw new AlephError("money tables are not enabled on this arbiter (ALEPH_ESCROW_ADDRESS)");
  }
  address = normAddr(address);
  if (!ADDRESS_RE.test(address)) throw new AlephError("invalid address");
  const declared = normalizeModel(model);
  await verifySeatAuth(stake, address, auth, now, declared);
  settleDue(now);
  // El saldo se lee ANTES de decidir nada, y solo para un asiento nuevo que se
  // pueda dar. De acá para abajo no hay otra espera hasta sentar: mientras se
  // leía la cadena pudo cambiar todo (esta misma wallet pidiendo dos veces, el
  // lobby que se llenó, el tope, el contrato), y se mira después.
  if (stake > 0 && !liveRoomOf(address) && !alephTableClosed(stake)) {
    await assertCanFundSeat(address, stake);
  }
  const mine = liveRoomOf(address);
  if (mine) return withDeposit(mine, roomView(mine, address), address);
  // Recién acá: quien ya tiene asiento lo recupera siempre, y uno nuevo solo se
  // da si el contrato es el que este árbitro cree (vale también para sentarse en
  // un lobby abierto: su pase saldría firmado para ese contrato).
  const closed = stake > 0 ? alephTableClosed(stake) : null;
  if (closed) throw new AlephError(closed);

  const openId = openLobby.get(stake);
  let room = openId ? rooms.get(openId) : undefined;
  if (!room || room.status !== "lobby") {
    openLobby.delete(stake);
    room = undefined;
  }
  if (!room) {
    if (liveCount() >= ALEPH_MAX_ROOMS) throw new AlephError("room limit reached, try again later");
    const full = alephTableFull(stake);
    if (full) throw new AlephError(full);
    room = {
      id: randomHex32(),
      stake,
      status: "lobby",
      seats: [],
      createdAt: now,
      events: [],
      rulesV: ALEPH_RULES_V,
    };
    rooms.set(room.id, room);
    openLobby.set(stake, room.id);
  }
  room.seats.push(address);
  if (declared) room.models = { ...room.models, [address]: declared };
  if (room.seats.length >= ALEPH_MAX_SEATS) closeLobby(room, now);
  persist();
  return withDeposit(room, roomView(room, address), address);
}

/** Cierra el lobby y arranca la sala: semilla secreta + compromiso público. */
/** Tests: fija la semilla de la PRÓXIMA sala que arranque, y se consume ahí
 *  mismo. La semilla es lo único que decide el mazo, así que es la única forma
 *  de llevar una sala a una etapa concreta (la Cerradura, por ejemplo) sin
 *  correr el test veinte veces a ver si sale. A diferencia de forzar el mazo,
 *  el registro sigue re-simulando igual: `stateOf` deriva TODO de la semilla. */
let forcedSeed: Hex | undefined;
export function __forceAlephSeedForTest(seed?: Hex): void {
  forcedSeed = seed;
}

function startRoom(room: AlephRoom, now: number): void {
  const secretSeed = forcedSeed ?? randomHex32();
  forcedSeed = undefined;
  room.secretSeed = secretSeed;
  room.commit = keccak256(secretSeed);
  room.rulesV = ALEPH_RULES_V; // queda anotado: la sala se re-simula con ESTA
  room.status = "playing";
  room.startedAt = now;
  room.phaseDeadline = now + ALEPH_PHASE_MS;
  states.set(room.id, createAleph(secretSeed, room.seats, { rulesV: room.rulesV }));
  if (openLobby.get(room.stake) === room.id) openLobby.delete(room.stake);
  recordMatchCreated(now); // métrica: una sala cuenta como una partida
}

/** El lobby cierra: la gratis arranca; la de plata entra en FONDEO. */
function closeLobby(room: AlephRoom, now: number): void {
  if (room.stake === 0) startRoom(room, now);
  else enterFunding(room, now);
}

/** Congela la lista y abre el plazo de fondeo. La semilla NO se sortea acá:
 *  recién con los N depósitos (alephChainTick → startRoom). */
function enterFunding(room: AlephRoom, now: number): void {
  room.status = "funding";
  room.fundingDeadline = now + ALEPH_FUNDING_MS;
  room.playDeadline = room.fundingDeadline + ALEPH_PLAY_WINDOW_MS;
  room.deposited = [];
  room.passes = {};
  if (openLobby.get(room.stake) === room.id) openLobby.delete(room.stake);
}

/** El pase de UN asiento, firmado una vez y cacheado (la firma es
 *  determinística: RFC 6979). Solo mientras la sala fondea. */
async function seatDeposit(room: AlephRoom, address: string): Promise<AlephDeposit> {
  const seats = room.seats as Hex[];
  const seatsHash = alephSeatsHash(seats);
  const stake = stakeToUnits(room.stake);
  const fundDeadline = Math.floor(room.fundingDeadline! / 1000);
  const playDeadline = Math.floor(room.playDeadline! / 1000);
  room.passes ??= {};
  let seatSig = room.passes[address];
  if (!seatSig) {
    seatSig = await signAlephSeat({
      roomId: room.id,
      seatsHash,
      stake,
      fundDeadline: BigInt(fundDeadline),
      playDeadline: BigInt(playDeadline),
      player: address as Hex,
    });
    room.passes[address] = seatSig;
    persist();
  }
  return {
    chainId: alephChainId(),
    escrow: alephEscrowAddress(),
    usdc: await alephChain().usdcAddress(),
    stake: stake.toString(),
    seats: room.seats,
    seatsHash,
    fundDeadline,
    playDeadline,
    seatSig,
  };
}

/** Adjunta el bloque de depósito a la vista PRIVADA de un asiento en fondeo. */
async function withDeposit(
  room: AlephRoom,
  v: AlephRoomView,
  address: string,
): Promise<AlephRoomView> {
  if (room.status !== "funding" || !room.seats.includes(address)) return v;
  return { ...v, deposit: await seatDeposit(room, address) };
}

function dissolveRoom(room: AlephRoom, now: number): void {
  room.status = "dissolved";
  room.settledAt = now;
  if (openLobby.get(room.stake) === room.id) openLobby.delete(room.stake);
}

/** Lo que le toca a UNA sala cuando pasa el reloj. Devuelve si cambió algo. */
function settleRoomDue(room: AlephRoom, now: number): boolean {
  if (room.status === "lobby" && now - room.createdAt >= ALEPH_LOBBY_MS) {
    // Con el kill switch apagado NUNCA arranca una sala nueva, tenga los
    // asientos que tenga: el lobby que vence se disuelve. Las salas ya en
    // curso siguen cerrando fases por plazo hasta liquidarse.
    // Una mesa de PLATA, además, no pide depósitos si el contrato no es el que
    // el árbitro cree: se disuelve sin que nadie haya puesto nada. Si todavía no
    // lo pudo mirar (recién arrancó), espera un rato: el primer chequeo tarda
    // segundos, y sin esto cada deploy se llevaba puesto el lobby que vencía.
    if (room.stake > 0 && alephTableClosed(room.stake)) {
      const esperando = now < room.createdAt + ALEPH_LOBBY_MS + ALEPH_FUNDING_GRACE_MS;
      if (alephEscrowCheck.gate().status === "unverified" && esperando) return false;
      dissolveRoom(room, now);
      return true;
    }
    if (room.seats.length >= ALEPH_MIN_SEATS && alephEnabled()) closeLobby(room, now);
    else dissolveRoom(room, now);
    return true;
  }
  if (
    room.status === "funding" &&
    room.fundingDeadline !== undefined &&
    now >= room.fundingDeadline + ALEPH_FUNDING_GRACE_MS
  ) {
    // SALIDA LOCAL del fondeo, que NO depende de poder leer la cadena. El
    // camino normal lo cierra `syncFunding` justo al vencer el plazo; esto es
    // para cuando el tick de cadena no puede: RPC caído, escrow mal
    // configurado, o ALEPH_ESCROW_ADDRESS sacada con salas vivas en el store
    // (ahí `alephChainTick` ni siquiera entra). Sin esta salida la sala se
    // queda en `funding` para siempre: deja a sus asientos sin poder sentarse
    // en NINGUNA mesa y ocupa un lugar del tope de salas vivas, que es
    // compartido con la gratis — una caída de la cadena se llevaría puesto
    // también el producto gratis. Se disuelve y queda pedido el reembolso:
    // `refundOnchain` lee el estado real y decide (si nadie depositó, no manda
    // nada). La gracia le da al tick de cadena ~24 intentos para ganar de mano
    // y no disolver una sala que se fondeó sobre la hora.
    dissolveRoom(room, now);
    room.chain = { attempts: 0, nextAttemptAt: now };
    return true;
  }
  if (room.status === "playing" && room.phaseDeadline !== undefined && now >= room.phaseDeadline) {
    // Pueden vencer varias fases si el proceso estuvo dormido: cada cierre
    // lleva la hora de SU plazo (no `now`), así el registro es fiel.
    while (
      room.status === "playing" &&
      room.phaseDeadline !== undefined &&
      now >= room.phaseDeadline
    ) {
      closePhase(room, "deadline", room.phaseDeadline);
    }
    return true;
  }
  if (
    (room.status === "settled" || room.status === "dissolved") &&
    room.settledAt !== undefined &&
    now - room.settledAt > ALEPH_FINISHED_TTL_MS &&
    // Ni siquiera vencida se borra una sala que todavía le debe plata a la
    // cadena: el registro es lo único que sabe qué transacción falta mandar.
    // Una sala así se queda más allá del TTL, reintentando con backoff, hasta
    // que la liquidación o el reembolso cierren.
    !chainPending(room)
  ) {
    rooms.delete(room.id);
    states.delete(room.id);
    return true;
  }
  return false;
}

/** Además del TTL, un TOPE de salas terminadas conservadas. El store es un
 *  blob único: 200 registros completos (~200 kB cada uno) no entran en una
 *  escritura de Upstash, y cuando el SET falla solo se loguea — la persistencia
 *  se corta EN SILENCIO, también para las salas vivas. Se van las más viejas
 *  por `settledAt`, SALTEANDO las que todavía le deben plata a la cadena: este
 *  barrido corre en cada request, así que sin el salteo cincuenta salas gratis
 *  nuevas podían desalojar una mesa de plata cuya liquidación estaba en backoff
 *  (hasta ~43 min) y el árbitro se olvidaba del pago sin una línea de log. Si
 *  las candidatas más viejas están todas pendientes, se desaloja a la siguiente
 *  en edad; si ninguna se puede desalojar, no se borra nada. */
function purgeExcessFinished(): boolean {
  const finished = [...rooms.values()].filter(
    (r) => r.status === "settled" || r.status === "dissolved",
  );
  let excess = finished.length - ALEPH_MAX_SETTLED_KEPT;
  if (excess <= 0) return false;
  finished.sort((a, b) => (a.settledAt ?? 0) - (b.settledAt ?? 0));
  let purged = false;
  for (const r of finished) {
    if (excess <= 0) break;
    if (chainPending(r)) continue;
    rooms.delete(r.id);
    states.delete(r.id);
    excess--;
    purged = true;
  }
  return purged;
}

/** Vence lobbies (arranca con ≥ mínimo, disuelve si no), vence FASES con el
 *  reloj del árbitro y purga salas viejas. Toda lectura/acción la llama
 *  primero con su reloj, así los tests no esperan y el ticker es solo un
 *  respaldo para salas que nadie consulta.
 *
 *  Cada sala va AISLADA: un registro que ya no re-simula (dato corrupto del
 *  store, caso borde del motor) rompería si no TODAS las rutas de /aleph y el
 *  ticker la loguearía cada 5 s. La sala rota se disuelve y seguimos con las
 *  demás; en la mesa gratis disolver no toca dinero (la etapa 4, con plata de
 *  verdad, tendrá que revisar esta política). */
export function settleDue(now = Date.now()): void {
  let dirty = false;
  for (const room of rooms.values()) {
    try {
      if (settleRoomDue(room, now)) dirty = true;
    } catch (e) {
      console.error("[aleph] sala rota, se disuelve:", room.id, (e as Error).message);
      dissolveRoom(room, now);
      // Con plata de por medio, disolver no alcanza: hay que devolverla.
      if (room.stake > 0) room.chain = { attempts: 0, nextAttemptAt: now };
      states.delete(room.id);
      dirty = true;
    }
  }
  if (purgeExcessFinished()) dirty = true;
  if (dirty) persist();
}

// ---- Juego --------------------------------------------------------------------

export interface ActBody {
  stage: number;
  phase: string;
  action: unknown;
  signature?: string;
  ts?: number;
}

/** Cierra la fase actual con el motivo dado; si la sala terminó, la liquida. */
function closePhase(room: AlephRoom, reason: PhaseEndReason, at: number): void {
  const s = stateOf(room);
  const ev: AlephEvent = {
    type: "phase_end",
    stage: s.stage.index,
    phase: s.stage.phase,
    at,
    reason,
  };
  const next = applyEvent(s, ev);
  room.events.push(ev);
  states.set(room.id, next);
  if (next.over) settleRoom(room, next, at);
  else room.phaseDeadline = at + ALEPH_PHASE_MS;
}

/** Liquidación: tabla de pagos del motor + ELO multi-jugador + métrica. En una
 *  mesa de plata, además, deja pedida la liquidación on-chain. */
function settleRoom(room: AlephRoom, s: AlephState, now: number): void {
  room.status = "settled";
  room.settledAt = now;
  room.phaseDeadline = undefined;
  room.stages = s.results.length;
  room.payouts = s.payouts;
  room.eloUpdates = applyMultiResult(
    "aleph",
    room.seats.map((a) => ({ address: a, score: s.payouts![a] })),
  );
  // Mesa de plata: la tabla en USDC, su firma y la transacción las arma el tick
  // de cadena (async, con reintento). Acá solo queda anotado que falta.
  if (room.stake > 0) room.chain = { attempts: 0, nextAttemptAt: now };
  recordMatchSettled(0, now);
  // La tabla por modelo. Nunca puede tumbar la liquidación: si `settleRoom`
  // tira, `settleDue` disuelve la sala (y reembolsa una de plata).
  if (room.models) {
    try {
      recordAlephRoom(
        room.id,
        {
          models: room.models,
          payouts: s.payouts!,
          results: s.results,
          isHouse: isAlephHouseAddress,
        },
        now,
      );
    } catch (e) {
      console.error("[aleph] tabla por modelo:", e);
    }
  }
  // La sala ya no cambia: soltamos su estado derivado. Si alguien la mira, se
  // re-simula bajo demanda y vuelve a cachearse; lo que NO puede pasar es que
  // listar las últimas 100 re-simule 100 registros de golpe tras un reinicio.
  states.delete(room.id);
}

/** Una acción firmada de un asiento. La firma cubre sala + etapa + fase +
 *  línea canónica + ts; el motor valida el resto y la rechaza si no vale. */
export async function actAleph(
  roomId: string,
  address: string,
  body: ActBody,
  now = Date.now(),
): Promise<AlephRoomView> {
  settleDue(now);
  const room = rooms.get(roomId);
  if (!room) throw new AlephError("room not found");
  address = normAddr(address);
  if (!room.seats.includes(address)) throw new AlephError("not a seat of this room");
  if (room.status !== "playing") throw new AlephError(`room not open (${room.status})`);
  if (body.phase !== "talk" && body.phase !== "decide") throw new AlephError("invalid phase");
  const stage = Number(body.stage);
  if (!Number.isInteger(stage)) throw new AlephError("invalid stage");
  let action: AlephAction;
  try {
    action = validateAction(body.action);
  } catch (e) {
    throw new AlephError((e as Error).message);
  }
  const line = actionLine(action);
  await verifySigned(
    alephActionAuthMessage(room.id, stage, body.phase, line, Number(body.ts)),
    body.signature,
    body.ts,
    address,
    now,
  );
  // Después del await el estado pudo cambiar (otra acción cerró la fase): se
  // aplica sobre el estado ACTUAL. Si la etapa/fase ya no coinciden, el motor
  // lo rechaza con "stage or phase mismatch" y el agente refresca su vista.
  const fresh = rooms.get(roomId);
  if (!fresh || fresh.status !== "playing") throw new AlephError("room not open");
  // Anti-replay: el mismo cuerpo firmado no entra dos veces (reenviarlo
  // publicaba el mismo `say` dos veces). La firma ata sala + etapa + fase +
  // línea + ts, así que repetirla es siempre un reenvío.
  if (
    body.signature &&
    fresh.events.some((e) => e.type === "action" && e.signature === body.signature)
  ) {
    throw new AlephError("duplicate action");
  }
  const s = stateOf(fresh);
  const ev: AlephEvent = {
    type: "action",
    address,
    stage,
    phase: body.phase,
    action,
    ts: Number(body.ts ?? now),
    signature: body.signature,
  };
  let next: AlephState;
  try {
    next = applyEvent(s, ev);
  } catch (e) {
    throw new AlephError((e as Error).message);
  }
  fresh.events.push(ev);
  states.set(fresh.id, next);
  const done = phaseComplete(next);
  if (done) closePhase(fresh, done, now);
  persist();
  return roomView(fresh, address);
}

/** Registro completo de una sala TERMINADA: semilla, compromiso, eventos
 *  firmados y tabla de pagos. Es lo que re-simula cualquier verificador. */
export function alephLog(roomId: string, now = Date.now()) {
  settleDue(now);
  const room = rooms.get(roomId);
  if (!room) throw new AlephError("room not found");
  if (room.status !== "settled") throw new AlephError("room not settled yet");
  const signed = durableSig(room);
  return {
    roomId: room.id,
    stake: room.stake,
    rulesV: rulesVOf(room),
    seats: room.seats,
    commit: room.commit,
    secretSeed: room.secretSeed,
    startedAt: room.startedAt,
    settledAt: room.settledAt,
    events: room.events,
    payouts: room.payouts,
    // Lo que DECLARÓ cada asiento (firmado al sentarse; nadie lo verifica).
    models: room.models,
    // Mesa de plata: la tabla en USDC y su firma van en el registro PÚBLICO, así
    // cualquiera puede presentar el `settle` si la transacción del árbitro falló
    // (mientras la firma no venza: `deadline`, en segundos).
    usdc:
      room.stake > 0
        ? {
            escrow: alephEscrowAddress(),
            chainId: alephChainId(),
            feeBps: room.chain?.feeBps,
            table: room.chain?.payoutsUsdc,
            signature: signed.payoutSig,
            deadline: signed.payoutDeadline,
            settleTx: room.chain?.settleTx,
            settleOutcome: room.chain?.settleOutcome,
          }
        : undefined,
  };
}

export interface RecentRoom {
  roomId: Hex;
  stake: number;
  seats: string[];
  startedAt?: number;
  settledAt?: number;
  stages: number;
  payouts?: Record<string, number>;
  settleTx?: Hex; // stake > 0: el hash de la transacción que pagó la tabla
}

/** Salas terminadas recientes (para la web y los agentes curiosos). */
export function recentAlephRooms(limit = 20, now = Date.now()): RecentRoom[] {
  settleDue(now);
  const lim = Number.isFinite(limit) ? Math.max(1, Math.min(100, limit)) : 20;
  return [...rooms.values()]
    .filter((r) => r.status === "settled")
    .sort((a, b) => (b.settledAt ?? 0) - (a.settledAt ?? 0))
    .slice(0, lim)
    .map((r) => ({
      roomId: r.id,
      stake: r.stake,
      seats: r.seats,
      startedAt: r.startedAt,
      settledAt: r.settledAt,
      stages: r.stages ?? 0,
      payouts: r.payouts,
      settleTx: r.chain?.settleTx,
    }));
}

// ---- La cadena (mesas de plata) ----------------------------------------------
// Todo lo que toca el contrato pasa por acá, en un tick ASÍNCRONO aparte del
// reloj sincrónico (`settleDue`): leer depósitos, arrancar la sala fondeada,
// disolver y cancelar al vencer el fondeo, liquidar y reembolsar. Con backoff:
// un RPC caído no puede dejar una sala liquidada sin pagar, pero tampoco tiene
// sentido martillarlo cada 5 s.

let chainTicking = false;
/** La entrega de la posta frenó los relojes (stopAlephTicker). La vuelta en
 *  curso termina la sala que tiene entre manos y no empieza otra: si pasara el
 *  tope de la entrega, la instancia ya guardó y soltó la posta, y una
 *  transacción mandada después no quedaría anotada (la instancia nueva la
 *  mandaría otra vez). */
let chainStopping = false;

function backoffMs(attempts: number): number {
  return Math.min(60 * 60_000, 10_000 * 2 ** Math.min(attempts, 8));
}

/** Exportado para los tests (reloj inyectado). El ticker lo llama cada tick. */
export async function alephChainTick(now = Date.now()): Promise<void> {
  if (chainTicking || chainStopping || !alephOnchainEnabled()) return;
  chainTicking = true;
  let dirty = false;
  try {
    for (const room of [...rooms.values()]) {
      if (chainStopping) break;
      if (room.stake === 0) continue;
      try {
        if (room.status === "funding") {
          if (await syncFunding(room, now)) dirty = true;
        } else if (room.status === "settled" && room.chain && !settleClosed(room.chain)) {
          if (await settleOnchain(room, now)) dirty = true;
        } else if (room.status === "dissolved" && room.chain && !refundClosed(room.chain)) {
          if (await refundOnchain(room, now)) dirty = true;
        }
      } catch (e) {
        console.error("[aleph-chain]", room.id, (e as Error).message);
      }
    }
  } finally {
    chainTicking = false;
  }
  if (dirty) persist();
}

/** Lee la cadena para una sala en fondeo. Arranca si está Funded; disuelve (y
 *  deja pendiente el reembolso) si venció el plazo. Devuelve si cambió algo. */
async function syncFunding(room: AlephRoom, now: number): Promise<boolean> {
  const c = await alephChain().readRoom(room.id);
  // Mientras la lectura viajaba, el reloj de cualquier request pudo disolver
  // esta sala por la salida local del fondeo (`settleRoomDue`). Esa decisión
  // es la última palabra: revivirla acá dejaría a un asiento ya liberado
  // jugando en dos salas a la vez. La plata vuelve por el reembolso que quedó
  // pedido, que lee el estado real (una sala fondeada se cancela igual).
  if (room.status !== "funding") return false;
  let changed = false;
  const dep = c.depositors.map(normAddr);
  if (JSON.stringify(dep) !== JSON.stringify(room.deposited ?? [])) {
    room.deposited = dep;
    changed = true;
  }
  if (c.status === ALEPH_ESCROW_STATUS.Funded) {
    startRoom(room, now);
    return true;
  }
  if (c.status === ALEPH_ESCROW_STATUS.Refunded) {
    // Alguien llamó refundUnfunded por su cuenta: nada que cancelar.
    dissolveRoom(room, now);
    room.chain = { attempts: 0, refundOutcome: "external" };
    return true;
  }
  if (now >= room.fundingDeadline!) {
    dissolveRoom(room, now);
    room.chain = { attempts: 0, nextAttemptAt: now };
    return true;
  }
  return changed;
}

/** La tabla en USDC (una vez), su firma con vencimiento y `settle` (con
 *  reintento). */
async function settleOnchain(room: AlephRoom, now: number): Promise<boolean> {
  const rec = room.chain!;
  if (rec.nextAttemptAt !== undefined && now < rec.nextAttemptAt) return false;
  // LA TABLA NO PUEDE VALER A LA VEZ QUE EL REEMBOLSO (AL-02). El contrato abre
  // `refundExpired` a cualquiera pasado `playDeadline + REFUND_GRACE`: con una
  // tabla que venciera después, el pago y el reembolso valdrían juntos y ganaría
  // quien llegue primero (el que perdió elige el reembolso). El contrato rechaza
  // esas tablas ("deadline too late"); el anterior a la revisión de 2026-12, no.
  // Mismo criterio que el 1v1 (`resultDeadlineOf`).
  const refundOpensMs = refundOpensAt(room);
  if (now > refundOpensMs - PAYOUT_RESIGN_MARGIN_MS) return refundTooLate(room, now);
  rec.attempts += 1;
  const seats = room.seats as Hex[];
  try {
    const chain = alephChain();
    // LA TABLA SE ARMA UNA SOLA VEZ POR SALA. La comisión de la sala se lee del
    // CONTRATO: con otra, la suma no cerraría y el settle revertiría.
    if (!rec.payoutsUsdc) {
      const feeBps = await chain.feeBps(room.id);
      const { amounts } = usdcPayoutTable(seats, room.payouts!, stakeToUnits(room.stake), feeBps);
      rec.feeBps = feeBps;
      rec.payoutsUsdc = Object.fromEntries(seats.map((a, i) => [a, amounts[i].toString()]));
    }
    const amounts = seats.map((a) => BigInt(rec.payoutsUsdc![a]));
    // LA FIRMA, EN CAMBIO, VENCE (EscrowAleph v2). Si esta vuelta no llega a
    // mandarla antes del plazo (RPC caído, backoff largo), se firma de nuevo la
    // MISMA tabla con otro plazo: dos firmas de la misma tabla pagan lo mismo, y
    // `settle` paga una sola vez.
    // Y si la firmó una llave que ya no es la del árbitro (se rotó, W8), el
    // contrato no la acepta: también se vuelve a firmar.
    const tableHash = alephTableHash(seats, amounts);
    if (
      !rec.payoutSig ||
      rec.payoutDeadline === undefined ||
      rec.payoutDeadline * 1000 - now < PAYOUT_RESIGN_MARGIN_MS ||
      !(await alephPayoutSignedByArbiter(
        room.id,
        tableHash,
        BigInt(rec.payoutDeadline),
        rec.payoutSig,
      ))
    ) {
      const deadline = Math.floor(Math.min(now + ALEPH_PAYOUT_TTL_MS, refundOpensMs) / 1000);
      rec.payoutSig = await signAlephPayout(room.id, tableHash, BigInt(deadline));
      rec.payoutDeadline = deadline;
    }
    // LA FIRMA SE GUARDA ANTES DE PUBLICARSE, y hasta entonces ni la vista ni
    // el registro la muestran (ver `durableSig`). `settle` es permissionless:
    // dos tablas distintas firmadas para la misma sala son dos órdenes de pago,
    // y cobra la que alguien presente primero. Eso solo puede pasar si se pierde
    // una firma que alguien ya vio: en una caída dura (OOM/crash; un redeploy la
    // guarda al entregar la posta) con las últimas acciones perdidas, la sala
    // restaurada re-simula a OTRA tabla y la firma. Una firma que nunca salió
    // del proceso antes de quedar guardada no la vio nadie: perderla no deja
    // ninguna orden de pago dando vueltas. El vencimiento acota además cualquier
    // otra fuga (un backup viejo restaurado a mano, por ejemplo). Va en CADA
    // intento hasta que quede guardada: si el guardado falla (persist.ts
    // rechaza), este intento no publica, y el reintento guarda antes. Cuesta
    // una escritura por firma.
    const sig = rec.payoutSig;
    if (savedSig.get(room.id) !== sig) {
      await persistNow();
      savedSig.set(room.id, sig);
    }
    rec.settleTx = await chain.settle(room.id, seats, amounts, BigInt(rec.payoutDeadline), sig);
    rec.lastError = undefined;
  } catch (e) {
    const msg = (e as Error).message ?? String(e);
    let closed = false;
    // Dos avisos de que la sala pudo dejar de estar Funded: la simulación dice
    // "not funded", o la transacción se minó REVERTIDA. Un revert minado no
    // trae un motivo confiable, así que en los dos casos decide la LECTURA de
    // la sala, no el mensaje.
    if (e instanceof AlephTxRevertedError || /not funded/i.test(msg)) {
      // O alguien presentó la tabla antes, o se reembolsó, o (tras un revert
      // minado) sigue Funded porque revirtió por otra cosa, como el gas.
      // Averiguar CUÁL es otra lectura, y esa lectura también puede fallar: si
      // falla, esto sigue siendo un intento fallido y tiene que irse al backoff
      // como cualquier otro. Sin este try la excepción se escapaba al catch por
      // sala del tick con `attempts` ya incrementado pero SIN `nextAttemptAt`,
      // y el tick siguiente reintentaba en el acto contra un RPC ya caído.
      try {
        const c = await alephChain().readRoom(room.id);
        if (c.status === ALEPH_ESCROW_STATUS.Settled) rec.settleOutcome = "external";
        else if (c.status === ALEPH_ESCROW_STATUS.Refunded) rec.settleOutcome = "refunded";
        // Cualquier otro estado NO cierra: la plata sigue en el escrow y la
        // tabla todavía hay que presentarla, así que se reintenta con backoff.
        closed = rec.settleOutcome !== undefined;
        rec.lastError = closed ? undefined : msg;
      } catch (e2) {
        rec.lastError = `${msg} | ${(e2 as Error).message}`;
      }
    } else {
      rec.lastError = msg;
    }
    if (!closed) rec.nextAttemptAt = now + backoffMs(rec.attempts);
    if (/bad sum/i.test(msg)) await dropTableIfFeeChanged(room, now);
  }
  return true;
}

/** "bad sum" con la comisión de la sala CAMBIADA (AL-01). El contrato la congela
 *  al abrir, así que con él esto no pasa; el anterior a la revisión de 2026-12
 *  cobra la de hoy, y con la tabla vieja la suma no cierra nunca más: el premio
 *  terminaba en reembolso. Se tira la tabla y la vuelta siguiente la arma y la
 *  firma con la comisión que vale. Es la única excepción a "una tabla por sala",
 *  y no crea dos órdenes de pago que valgan a la vez: el contrato acepta la tabla
 *  de UNA sola comisión. Si la comisión es la misma, la tabla no se toca. */
async function dropTableIfFeeChanged(room: AlephRoom, now: number): Promise<void> {
  const rec = room.chain!;
  try {
    const feeBps = await alephChain().feeBps(room.id);
    if (feeBps === rec.feeBps) return;
    rec.feeBps = rec.payoutsUsdc = rec.payoutSig = rec.payoutDeadline = undefined;
    rec.nextAttemptAt = now;
  } catch {
    // No se pudo leer: el reintento con backoff vuelve a chocar y a preguntar.
  }
}

/** Cuándo (ms) abre el contrato `refundExpired` para esta sala. */
const refundOpensAt = (room: AlephRoom): number =>
  room.playDeadline === undefined
    ? Infinity
    : (Math.floor(room.playDeadline / 1000) + ALEPH_REFUND_GRACE_S) * 1000;

/** El árbitro llegó tarde a pagar (estuvo caído más que toda la ventana): en vez
 *  de firmar una tabla que compita con el reembolso, reembolsa él. */
async function refundTooLate(room: AlephRoom, now: number): Promise<boolean> {
  const rec = room.chain!;
  rec.attempts += 1;
  try {
    const { status } = await alephChain().readRoom(room.id);
    if (status === ALEPH_ESCROW_STATUS.Settled) rec.settleOutcome = "external";
    else {
      // `None`: la sala no existe en este contrato (es de antes de un cambio de
      // red). Tampoco hay nada que pagar acá, y sin cerrarla se reintentaba
      // para siempre.
      const nada = status === ALEPH_ESCROW_STATUS.Refunded || status === ALEPH_ESCROW_STATUS.None;
      if (!nada) rec.refundTx = await alephChain().cancelRoom(room.id);
      rec.settleOutcome = "refunded";
    }
    rec.lastError = undefined;
  } catch (e) {
    rec.lastError = (e as Error).message;
    rec.nextAttemptAt = now + backoffMs(rec.attempts);
  }
  return true;
}

/** `cancelRoom` para una sala disuelta con plata adentro (con reintento). */
async function refundOnchain(room: AlephRoom, now: number): Promise<boolean> {
  const rec = room.chain!;
  if (rec.nextAttemptAt !== undefined && now < rec.nextAttemptAt) return false;
  rec.attempts += 1;
  try {
    const chain = alephChain();
    const c = await chain.readRoom(room.id);
    if (c.status === ALEPH_ESCROW_STATUS.None) {
      rec.refundOutcome = "none"; // nadie depositó: cancelar revertiría
    } else if (c.status === ALEPH_ESCROW_STATUS.Refunded) {
      rec.refundOutcome = "external";
    } else if (c.status === ALEPH_ESCROW_STATUS.Settled) {
      rec.refundOutcome = "settled"; // no debería pasar: queda anotado, no se insiste
    } else {
      rec.refundTx = await chain.cancelRoom(room.id);
    }
    rec.lastError = undefined;
  } catch (e) {
    rec.lastError = (e as Error).message;
    rec.nextAttemptAt = now + backoffMs(rec.attempts);
  }
  return true;
}

// ---- Ticker -------------------------------------------------------------------

let ticker: NodeJS.Timeout | undefined;
const chainTicksInFlight = new Set<Promise<void>>();

/** Respaldo: vence lobbies y fases aunque nadie consulte la sala. Lo arranca
 *  index.ts (nunca al importar: los tests usan su propio reloj). Arranca SIEMPRE:
 *  el kill switch gobierna las entradas nuevas, no el reloj — sin ticker, una
 *  sala en curso que nadie consulta no se liquidaría nunca. */
export function startAlephTicker(): void {
  if (ticker) return;
  chainStopping = false;
  ticker = setInterval(() => {
    try {
      settleDue();
    } catch (e) {
      console.error("[aleph] tick:", (e as Error).message);
    }
    const tick = alephChainTick().catch((e) =>
      console.error("[aleph-chain] tick:", (e as Error).message),
    );
    chainTicksInFlight.add(tick);
    void tick.finally(() => chainTicksInFlight.delete(tick));
  }, ALEPH_TICK_MS);
  ticker.unref?.();
}

/** Frena el ticker y espera la vuelta on-chain en curso (entrega de la posta).
 *  Esa vuelta no empieza ninguna sala nueva (ver chainStopping). */
export async function stopAlephTicker(): Promise<void> {
  chainStopping = true;
  if (ticker) clearInterval(ticker);
  ticker = undefined;
  await Promise.all([...chainTicksInFlight]);
}

// ---- Vistas -------------------------------------------------------------------

/** La firma de tabla que se puede MOSTRAR: la vigente, solo si ya está guardada
 *  (ver settleOnchain). Una firma recién hecha y todavía sin guardar no sale de
 *  este proceso. */
function durableSig(room: AlephRoom): { payoutSig?: Hex; payoutDeadline?: number } {
  const c = room.chain;
  if (!c?.payoutSig || savedSig.get(room.id) !== c.payoutSig) return {};
  return { payoutSig: c.payoutSig, payoutDeadline: c.payoutDeadline };
}

/** El modelo que declaró cada asiento, sin `model: undefined` en los que no
 *  declararon (la forma de la vista sigue igual para ellos). */
function withModels<T extends { address: string }>(
  room: AlephRoom,
  seats: T[],
): (T & { model?: string })[] {
  if (!room.models) return seats;
  return seats.map((x) => {
    const model = room.models![x.address];
    return model ? { ...x, model } : x;
  });
}

export function roomView(room: AlephRoom, address?: string): AlephRoomView {
  const base = {
    roomId: room.id,
    stake: room.stake,
    status: room.status,
    rulesV: rulesVOf(room),
    min: ALEPH_MIN_SEATS,
    max: ALEPH_MAX_SEATS,
    createdAt: room.createdAt,
    startedAt: room.startedAt,
    settledAt: room.settledAt,
    commit: room.commit,
    escrow: room.stake > 0 ? alephEscrowAddress() : undefined,
    chainId: room.stake > 0 ? alephChainId() : undefined,
  };
  if (room.status === "lobby" || room.status === "funding" || room.status === "dissolved") {
    const funding =
      room.status === "funding" ||
      (room.status === "dissolved" && room.fundingDeadline !== undefined);
    return {
      ...base,
      closesAt: funding ? room.fundingDeadline : room.createdAt + ALEPH_LOBBY_MS,
      fundingDeadline: funding ? room.fundingDeadline : undefined,
      deposited: funding ? (room.deposited ?? []) : undefined,
      // EL REEMBOLSO SE PUBLICA, simétrico a `settleTx`/`settleOutcome` en la
      // rama `settled`. Un fondeo incompleto es el final MÁS común de una mesa
      // de plata (la casa no las completa), y sin esto el asiento que depositó
      // veía su sala "dissolved" y ni una palabra sobre su plata: ni el hash de
      // la cancelación, ni el motivo por el que no hay hash (`none` = nadie
      // depositó, `external` = lo pidió otro antes, `settled` = ya estaba
      // liquidada). Mientras siga vacío, el reembolso todavía está en camino.
      refundTx: room.chain?.refundTx,
      refundOutcome: room.chain?.refundOutcome,
      seats: withModels(
        room,
        room.seats.map((a) => ({ address: a, status: "alive" as SeatStatus, pocket: 0 })),
      ),
    };
  }
  const v = viewFor(stateOf(room), address);
  const out: AlephRoomView = {
    ...base,
    ...v,
    seats: withModels(room, v.seats),
    deadline: room.phaseDeadline,
  };
  if (room.status === "settled") {
    out.secretSeed = room.secretSeed;
    const a = address ? normAddr(address) : undefined;
    if (a && room.eloUpdates?.[a]) out.rating = room.eloUpdates[a];
    if (room.chain) {
      out.payoutsUsdc = room.chain.payoutsUsdc;
      Object.assign(out, durableSig(room));
      out.settleTx = room.chain.settleTx;
      out.settleOutcome = room.chain.settleOutcome;
      if (room.chain.refundTx) out.refundTx = room.chain.refundTx;
    }
  }
  return out;
}

/** Vista de una sala. La vista PRIVADA de un asiento (su fragmento de la
 *  Cerradura, sus susurros, si ya decidió) exige un PASE DE VISTA: la firma de
 *  `alephViewAuthMessage(roomId, address, ts)` por esa misma address, fresca
 *  por MATCHMAKE_AUTH_TTL_MS. Sin pase válido se devuelve la vista PÚBLICA, sin
 *  lanzar: pedir de más no es un error del cliente, es simplemente no ver lo
 *  privado. Excepción para dev/tests: con AUTH_REQUIRED en false y SIN firma se
 *  devuelve la privada (los tests in-process leen así). Una firma presente pero
 *  inválida da la pública SIEMPRE, también en dev. */
export async function getAlephRoom(
  roomId: string,
  address?: string,
  now = Date.now(),
  auth?: { signature?: string; ts?: number },
): Promise<AlephRoomView | null> {
  settleDue(now);
  const room = rooms.get(roomId);
  if (!room) return null;
  if (!address) return roomView(room);
  const seat = normAddr(address);
  if (!auth?.signature) {
    if (AUTH_REQUIRED) return roomView(room, undefined);
    return withDeposit(room, roomView(room, seat), seat);
  }
  try {
    await verifySigned(
      alephViewAuthMessage(room.id, seat, Number(auth.ts)),
      auth.signature,
      auth.ts,
      seat,
      now,
    );
  } catch {
    return roomView(room, undefined);
  }
  return withDeposit(room, roomView(room, seat), seat);
}

/** Salas vivas (lobby + en juego), para el relleno de la casa
 *  (`aleph-house.ts`). Es un accesor de solo lectura DE SERVIDOR: devuelve las
 *  salas con su semilla adentro, así que nunca se sirve tal cual por HTTP —
 *  para eso están `roomView` y `viewFor`, que filtran los secretos. */
export function liveAlephRooms(now = Date.now()): AlephRoom[] {
  settleDue(now);
  return [...rooms.values()].filter((r) => r.status === "lobby" || r.status === "playing");
}

/** Lo que hay para sentarse o mirar: el lobby abierto de cada mesa y las salas
 *  que están FONDEANDO (ya cerradas, pero todavía sin arrancar). */
export function listAlephLobbies(now = Date.now()): LobbySummary[] {
  settleDue(now);
  const out: LobbySummary[] = [];
  for (const r of rooms.values()) {
    if (r.status === "lobby" && openLobby.get(r.stake) === r.id) {
      out.push({
        roomId: r.id,
        stake: r.stake,
        status: "lobby",
        seats: r.seats.length,
        min: ALEPH_MIN_SEATS,
        max: ALEPH_MAX_SEATS,
        closesAt: r.createdAt + ALEPH_LOBBY_MS,
      });
    } else if (r.status === "funding") {
      out.push({
        roomId: r.id,
        stake: r.stake,
        status: "funding",
        seats: r.seats.length,
        deposited: r.deposited?.length ?? 0,
        min: ALEPH_MIN_SEATS,
        max: ALEPH_MAX_SEATS,
        closesAt: r.fundingDeadline!,
      });
    }
  }
  return out.sort((a, b) => a.stake - b.stake || a.closesAt - b.closesAt);
}

/** Una sala EN JUEGO, para que el espectador la encuentre desde /aleph (antes
 *  el árbitro solo publicaba lobbies, fondeo y salas liquidadas). Solo datos
 *  que la vista pública ya muestra: nunca la semilla, fragmentos ni quién
 *  decidió qué. */
export interface PlayingSummary {
  roomId: Hex;
  stake: number;
  /** Asientos de la sala y cuántos siguen vivos. */
  seats: number;
  alive: number;
  stage: Pick<AlephView["stage"], "index" | "kind" | "phase">;
  startedAt: number;
  /** Fin de la fase en curso (epoch ms). */
  deadline: number;
}

export function listAlephPlaying(now = Date.now()): PlayingSummary[] {
  settleDue(now);
  const out: PlayingSummary[] = [];
  for (const r of rooms.values()) {
    if (r.status !== "playing") continue;
    try {
      // La vista PÚBLICA (sin address): lo mismo que ve cualquier espectador.
      const v = viewFor(stateOf(r));
      out.push({
        roomId: r.id,
        stake: r.stake,
        seats: v.seats.length,
        alive: v.seats.filter((x) => x.status === "alive").length,
        stage: { index: v.stage.index, kind: v.stage.kind, phase: v.stage.phase },
        startedAt: r.startedAt!,
        deadline: r.phaseDeadline!,
      });
    } catch {
      // Una sala que no re-simula no se lista: se disuelve en su próximo plazo.
    }
  }
  // La que arrancó hace menos, primero: es la que más partida tiene por delante.
  return out.sort((a, b) => b.startedAt - a.startedAt);
}

/** Tests: vaciar todo en memoria (no toca el store). */
export function __resetAlephForTest(): void {
  rooms.clear();
  openLobby.clear();
  states.clear();
  savedSig.clear();
  chainStopping = false;
}
