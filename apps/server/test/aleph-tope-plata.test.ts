// ALEPH CON PLATA, LISTO PARA MAINNET: lo que el 1v1 ya tenía y las mesas de
// plata de Aleph no. El tope de USDC en juego a la vez
// (ALEPH_MAX_AT_STAKE_USDC), el chequeo del contrato contra la cadena antes de
// sentar a nadie, el saldo de quien pide asiento, y el cambio de red sin salas
// colgadas. /health lo dice todo en `aleph`.
//
// Corre en su propio proceso: escrow "activo", cadena falsa, reloj inyectado.
// Correr: node --import tsx --test apps/server/test/aleph-tope-plata.test.ts
import "../src/offline-env.js";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { Hex } from "viem";
import { ALEPH_ESCROW_STATUS as ST } from "@arcade1v1/game-sdk/aleph";

process.env.ALEPH_STAKES = "0,2,5";
process.env.ALEPH_ESCROW_ADDRESS = "0x" + "e".repeat(40);
process.env.CHAIN_ID = "84532";
process.env.ALEPH_MAX_SEATS = "4";
const V = await import("../src/aleph.js");
const C = await import("../src/aleph-chain.js");
const L = await import("../src/aleph-limits.js");
const NS = await import("../src/network-switch.js");
const { healthBody } = await import("../src/health.js");
const { describeError } = await import("../src/error-codes.js");
const { alephEscrowVerified } = await import("./escrow-ok.js");

const T0 = 1_800_000_000_000;
let next = 1;
const addr = () => ("0x" + (next++).toString(16).padStart(40, "a")) as Hex;
const FULL = /Error: paid tables are full/;
const CLOSED = /paid tables? disabled/;
const POOR = /^Error: insufficient USDC for a/;

// ---- Cadena falsa ------------------------------------------------------------
const onchain = new Map<string, { status: number; depositors: string[] }>();
/** USDC de cada wallet (micro-USDC); las que no figuran tienen de sobra. */
const balances = new Map<string, bigint>();
let balanceReads = 0;
/** Corre mientras viaja la lectura del saldo (y puede hacerla fallar). */
let onBalance: (() => void | Promise<void>) | undefined;
C.setAlephChainForTest({
  async readRoom(id) {
    const r = onchain.get(id);
    return r
      ? { ...r, paidCount: r.depositors.length }
      : { status: ST.None, paidCount: 0, depositors: [] };
  },
  async feeBps() {
    return 1500;
  },
  async usdcAddress() {
    return ("0x" + "0".repeat(39) + "1") as Hex;
  },
  async usdcBalance(who) {
    balanceReads++;
    await onBalance?.();
    return balances.get(who.toLowerCase()) ?? 1_000_000_000n;
  },
  async cancelRoom(id) {
    onchain.get(id)!.status = ST.Refunded;
    return ("0x" + "c".repeat(64)) as Hex;
  },
  async settle(id) {
    onchain.get(id)!.status = ST.Settled;
    return ("0x" + "5".repeat(64)) as Hex;
  },
});

const sit = (stake: number, now = T0, who = addr()) => V.joinAleph(stake, who, undefined, now);
/** Llena una mesa de plata: con el 4.º asiento entra en fondeo. */
async function fundingRoom(stake: number, now = T0) {
  const who = [addr(), addr(), addr(), addr()];
  let v = await sit(stake, now, who[0]);
  for (const a of who.slice(1)) v = await sit(stake, now, a);
  assert.equal(v.status, "funding");
  return { roomId: v.roomId, seats: who };
}

beforeEach(async () => {
  delete process.env.ALEPH_MAX_AT_STAKE_USDC;
  V.__resetAlephForTest();
  NS.alephNetworkSwitch.reset();
  onchain.clear();
  balances.clear();
  balanceReads = 0;
  onBalance = undefined;
  await alephEscrowVerified();
});

// ---- El tope -------------------------------------------------------------------

test("una sala de plata cuenta por su mesa llena desde el primer asiento, y sin la variable el tope es 100", async () => {
  assert.equal(L.alephMaxAtStake({}), 100);
  assert.equal(V.alephAtStake(), 0);
  await sit(2);
  // El lobby puede llenarse: reserva 4 × 2 aunque haya uno solo.
  assert.equal(V.alephAtStake(), 8);
  await sit(2);
  assert.equal(V.alephAtStake(), 8, "sentarse no suma");
});

test("con el tope lleno no se abre otra mesa, pero sentarse donde ya hay alguien sí", async () => {
  process.env.ALEPH_MAX_AT_STAKE_USDC = "20";
  const v = await sit(5); // 4 × 5: entra justo
  await assert.rejects(sit(2), FULL);
  const w = await sit(5);
  assert.equal(w.roomId, v.roomId);
});

test("quien ya tiene asiento lo recibe de vuelta aunque el tope esté lleno", async () => {
  process.env.ALEPH_MAX_AT_STAKE_USDC = "8";
  const me = addr();
  const v = await sit(2, T0, me);
  await assert.rejects(sit(5), FULL);
  assert.equal((await sit(5, T0, me)).roomId, v.roomId);
});

test("la mesa gratis no cuenta ni se frena", async () => {
  process.env.ALEPH_MAX_AT_STAKE_USDC = "8";
  await sit(2);
  await sit(0);
  assert.equal(V.alephAtStake(), 8);
});

test("una sala sigue contando hasta que la CADENA la cierra", async () => {
  process.env.ALEPH_MAX_AT_STAKE_USDC = "8";
  const { roomId, seats } = await fundingRoom(2);
  assert.equal(V.alephAtStake(), 8, "fondeando");
  await assert.rejects(sit(2), FULL);
  onchain.set(roomId, { status: ST.Funding, depositors: seats.slice(0, 2) });
  // Venció el fondeo: se disuelve, pero el reembolso todavía no salió.
  await V.alephChainTick(T0 + V.ALEPH_FUNDING_MS);
  assert.equal(V.alephAtStake(), 8, "disuelta con plata adentro");
  assert.deepEqual(V.openAlephPaidRooms(), [roomId]);
  await V.alephChainTick(T0 + V.ALEPH_FUNDING_MS + 5_000);
  assert.equal(onchain.get(roomId)!.status, ST.Refunded);
  assert.equal(V.alephAtStake(), 0);
  await sit(2, T0 + V.ALEPH_FUNDING_MS + 6_000);
});

test("un lobby que se disolvió sin fondear no cuenta más", async () => {
  await sit(2);
  V.settleDue(T0 + V.ALEPH_LOBBY_MS);
  assert.equal(V.alephAtStake(), 0);
  assert.deepEqual(V.openAlephPaidRooms(), []);
});

test("ALEPH_MAX_AT_STAKE_USDC=0 no pone tope (fuera de mainnet)", async () => {
  process.env.ALEPH_MAX_AT_STAKE_USDC = "0";
  await sit(2);
  await sit(5);
  assert.equal(healthBody().aleph?.paidCap, undefined);
});

// ---- El contrato contra la cadena ------------------------------------------------

const facts = (patch: object) => async (e: import("../src/escrow-check.js").EscrowExpect) => ({
  chainId: e.chainId,
  hasCode: true,
  arbiter: e.arbiter,
  feeBps: e.feeBps,
  allowedStakes: e.stakes,
  ...patch,
});

test("lo que el árbitro espera del contrato de Aleph: su red, su dirección y sus mesas de plata", () => {
  const e = V.alephEscrowExpect();
  assert.equal(e.chainId, 84532);
  assert.equal(e.escrow, "0x" + "e".repeat(40));
  assert.equal(e.feeBps, 1500);
  assert.deepEqual(e.stakes, [2, 5], "sin la gratis");
});

test("si la comisión del contrato no es la del árbitro, no se sienta a nadie nuevo en mesas de plata", async () => {
  await V.alephEscrowCheck.verify(V.alephEscrowExpect(), facts({ feeBps: 1000 }));
  await assert.rejects(
    sit(2),
    (e: Error) => CLOSED.test(e.message) && /fee is 1000/.test(e.message),
  );
  assert.equal((await sit(0)).status, "lobby", "la gratis sigue");
  // El dueño la volvió atrás: reabre sola.
  await V.alephEscrowCheck.verify(V.alephEscrowExpect(), facts({}));
  assert.equal((await sit(2)).status, "lobby");
});

test("tampoco se sienta en un lobby que ya estaba abierto", async () => {
  await sit(2);
  await V.alephEscrowCheck.verify(V.alephEscrowExpect(), facts({ arbiter: "0x" + "b".repeat(40) }));
  await assert.rejects(sit(2), CLOSED);
});

test("una mesa que el contrato no permite se cierra sola", async () => {
  await V.alephEscrowCheck.verify(V.alephEscrowExpect(), facts({ allowedStakes: [2] }));
  await assert.rejects(sit(5), /Error: paid table disabled: stake 5/);
  await sit(2);
});

test("un lobby de plata que vence con el contrato cruzado se disuelve en vez de pedir depósitos", async () => {
  // Con mínimo y máximo en 4, un lobby que vence por reloj con la mesa completa
  // solo existe si volvió del store: se arma así, como tras un reinicio.
  const { roomId } = await sit(2);
  const [saved] = JSON.parse(V.serializeAleph()) as { seats: string[] }[];
  saved.seats.push(addr(), addr(), addr());
  V.__resetAlephForTest();
  V.restoreAlephFrom(JSON.stringify([saved]));
  await V.alephEscrowCheck.verify(V.alephEscrowExpect(), facts({ hasCode: false }));
  V.settleDue(T0 + V.ALEPH_LOBBY_MS);
  const v = (await V.getAlephRoom(roomId, undefined, T0 + V.ALEPH_LOBBY_MS))!;
  assert.equal(v.status, "dissolved");
  assert.equal(v.fundingDeadline, undefined, "nadie llegó a tener un pase");
});

// ---- El saldo: sin el USDC de la mesa no se sienta nadie ---------------------------
// Sentarse solo cuesta una firma, y la sala arranca si depositan TODOS: una
// wallet vacía hacía caer la mesa entera (se reembolsa, pero nadie juega).

test("una wallet sin el USDC de la mesa no abre un lobby ni se sienta en uno; con el stake justo, sí", async () => {
  const poor = addr();
  balances.set(poor, 1_999_999n);
  await assert.rejects(sit(2, T0, poor), POOR);
  assert.equal(V.alephAtStake(), 0, "no quedó un lobby abierto");

  const v = await sit(2);
  await assert.rejects(sit(2, T0, poor), POOR);
  assert.equal((await V.getAlephRoom(v.roomId, undefined, T0))!.seats.length, 1);

  balances.set(poor, 2_000_000n);
  const w = await sit(2, T0, poor);
  assert.equal(w.roomId, v.roomId);
  assert.equal(w.seats.length, 2);
});

test("el rechazo lleva el código del 1v1 y nombra la red de ALEPH, no la del 1v1", async () => {
  const poor = addr();
  balances.set(poor, 5n);
  process.env.ALEPH_CHAIN_ID = "31337";
  try {
    const e = (await sit(2, T0, poor).catch((x: Error) => x)) as Error;
    assert.ok(e instanceof V.AlephError, "sale como 400, no como 500");
    assert.equal(
      e.message,
      "insufficient USDC for a 2 USDC table: this wallet has 5 micro-USDC on chain 31337, needs 2000000",
    );
    const d = describeError(400, e.message);
    assert.equal(d.code, "INSUFFICIENT_USDC");
    assert.match(d.hint, /aleph\.network/);
  } finally {
    delete process.env.ALEPH_CHAIN_ID;
  }
});

test("quien ya tiene asiento lo recupera aunque se haya quedado sin USDC, sin mirar el saldo", async () => {
  const me = addr();
  const v = await sit(2, T0, me);
  balances.set(me, 0n);
  const reads = balanceReads;
  assert.equal((await sit(2, T0, me)).roomId, v.roomId, "en el lobby");
  for (let i = 0; i < 3; i++) await sit(2);
  const again = await sit(2, T0, me);
  assert.equal(again.status, "funding");
  assert.ok(again.deposit?.seatSig, "ya depositó o va a depositar: su pase vuelve a salir");
  assert.equal(balanceReads, reads + 3, "solo se miró a los tres que llegaron después");
});

test("si la cadena no contesta el saldo, se sienta igual (como en el 1v1)", async () => {
  onBalance = () => {
    throw new Error("rpc down");
  };
  assert.equal((await sit(2)).status, "lobby");
});

test("la mesa gratis no mira saldos", async () => {
  const poor = addr();
  balances.set(poor, 0n);
  assert.equal((await sit(0, T0, poor)).status, "lobby");
  assert.equal(balanceReads, 0);
});

test("la misma wallet que pide dos veces a la vez queda en un solo asiento", async () => {
  const me = addr();
  const [a, b] = await Promise.all([sit(2, T0, me), sit(2, T0, me)]);
  assert.equal(a.roomId, b.roomId);
  assert.equal((await V.getAlephRoom(a.roomId, undefined, T0))!.seats.length, 1);
});

test("lo que cambia mientras se lee el saldo cuenta: el tope y el contrato se miran después", async () => {
  process.env.ALEPH_MAX_AT_STAKE_USDC = "20";
  // Dos mesas distintas a la vez: juntas pasan el tope, entra una sola.
  const both = await Promise.allSettled([sit(5), sit(2)]);
  assert.equal(both.filter((r) => r.status === "fulfilled").length, 1);
  assert.ok(V.alephAtStake() <= 20, `quedaron ${V.alephAtStake()} USDC en juego`);

  // El contrato dejó de coincidir con la lectura en el aire.
  const [open] = both.map((r, i) => (r.status === "fulfilled" ? [5, 2][i] : 0)).filter(Boolean);
  onBalance = async () => {
    await V.alephEscrowCheck.verify(V.alephEscrowExpect(), facts({ hasCode: false }));
  };
  await assert.rejects(sit(open), CLOSED);
});

// ---- El cambio de red ---------------------------------------------------------------

test("con salas de plata de la red anterior sin cerrar, no se abren mesas en la nueva", async () => {
  const vieja = NS.networkTag(84532, "0x" + "a".repeat(40));
  const kv = new Map([[NS.ALEPH_NETWORK_KEY, vieja]]);
  let abiertas = ["0xvieja"];
  const deps = {
    current: NS.networkTag(8453, "0x" + "e".repeat(40)),
    read: async (k: string) => kv.get(k) ?? null,
    write: async (k: string, v: string) => void kv.set(k, v),
    openPaid: () => abiertas,
    log: () => {},
  };
  await NS.alephNetworkSwitch.review(deps);
  await assert.rejects(
    sit(2),
    (e: Error) => CLOSED.test(e.message) && /previous network/.test(e.message),
  );
  assert.equal((await sit(0)).status, "lobby");
  assert.equal(healthBody().aleph?.escrow, "blocked");
  assert.equal(healthBody().aleph?.networkSwitch?.open, 1);
  assert.equal(NS.networkSwitchPending(), null, "el 1v1 ni se entera");
  abiertas = [];
  await NS.alephNetworkSwitch.review(deps);
  assert.equal(healthBody().aleph?.escrow, "ok");
  assert.equal((await sit(2)).status, "lobby");
});

// ---- Lo que se ve desde afuera -------------------------------------------------------

test("/health lleva `aleph`: el veredicto, la red, las salas abiertas y el tope", async () => {
  await sit(2);
  assert.deepEqual(healthBody().aleph, {
    escrow: "ok",
    paidOpen: 1,
    network: { chainId: 84532, escrow: "0x" + "e".repeat(40) },
    paidCap: { max: 100, atStake: 8 },
  });
});

test("los dos errores llevan los códigos estables que ya usan las mesas del 1v1", async () => {
  process.env.ALEPH_MAX_AT_STAKE_USDC = "8";
  await sit(2);
  const full = (await sit(5).catch((e: Error) => e)) as Error;
  assert.equal(describeError(400, full.message).code, "PAID_TABLES_FULL");
  await V.alephEscrowCheck.verify(V.alephEscrowExpect(), facts({ allowedStakes: [2] }));
  const one = (await sit(5).catch((e: Error) => e)) as Error;
  assert.equal(describeError(400, one.message).code, "PAID_TABLES_DISABLED");
  await V.alephEscrowCheck.verify(V.alephEscrowExpect(), facts({ hasCode: false }));
  const closed = (await sit(5).catch((e: Error) => e)) as Error;
  assert.equal(describeError(400, closed.message).code, "PAID_TABLES_DISABLED");
});
