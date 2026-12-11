// EL TOPE DE PLATA EN JUEGO (decidido el 2026-12-11): lo que el contrato tiene
// adentro a la vez en mesas 1v1 está acotado por PAID_MAX_AT_STAKE_USDC. Cada
// mesa de plata que no cerró en la cadena cuenta por su pozo entero (2 ×
// stake). Con el tope lleno no se ABRE una mesa nueva; sentarse frente a quien
// ya espera nunca se frena (su pozo ya estaba contado).
//
// Corre en su propio proceso: escrow "activo" y una cadena falsa.
// Correr: node --import tsx --test apps/server/test/tope-plata-en-juego.test.ts
import "../src/offline-env.js";
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { Hex } from "viem";
import { startFakeUpstash } from "./fake-upstash.js";

const upstash = await startFakeUpstash();
after(() => upstash.close());

process.env.ARCADE_PERSIST = "1";
process.env.UPSTASH_REDIS_REST_URL = upstash.url;
process.env.UPSTASH_REDIS_REST_TOKEN = "token-de-mentira";
process.env.PERSIST_DEBOUNCE_MS = "3600000";
process.env.ESCROW_ADDRESS = "0x" + "e".repeat(40);
process.env.CHAIN_ID = "84532";

const MM = await import("../src/matchmaking.js");
await (await import("./escrow-ok.js")).escrowVerified();
const OC = await import("../src/onchain.js");
const { healthBody } = await import("../src/health.js");
const { describeError } = await import("../src/error-codes.js");
const { ONCHAIN_STATUS: ST } = OC;

// ---- Cadena falsa: quién abrió cada partida ---------------------------------
const ZERO = "0x" + "0".repeat(40);
const chain = new Map<string, { p1: string; p2: string; status: number }>();
OC.setEscrowChainForTest({
  async read(id) {
    const c = chain.get(id);
    return c ? { ...c, stake: 1_000_000n } : { p1: ZERO, p2: ZERO, stake: 0n, status: ST.None };
  },
  async cancel() {},
  async settle() {
    return ("0x" + "5".repeat(64)) as Hex;
  },
  async usdcBalance() {
    return 1_000_000_000n;
  },
});
const open = (id: string, who: string) => chain.set(id, { p1: who, p2: ZERO, status: ST.Open });

let next = 1;
const addr = () => "0x" + (next++).toString(16).padStart(40, "d");
const FULL = /paid tables are full/;

/** El tope queda en lo que ya está en juego más `room` USDC. */
const capWithRoom = (room: number) => {
  process.env.PAID_MAX_AT_STAKE_USDC = String(MM.paidAtStake() + room);
};
beforeEach(() => {
  delete process.env.PAID_MAX_AT_STAKE_USDC;
});

test("cada mesa abierta cuenta por su pozo entero, y sin la variable el tope es 200", async () => {
  assert.equal(MM.paidMaxAtStake(), 200);
  const before = MM.paidAtStake();
  await MM.matchmake("racing", 5, addr());
  assert.equal(MM.paidAtStake(), before + 10);
});

test("con el tope lleno no se abre una mesa nueva", async () => {
  capWithRoom(10);
  await MM.matchmake("racing", 5, addr()); // pozo 10: entra justo
  await assert.rejects(MM.matchmake("flappy", 1, addr()), FULL);
  await assert.rejects(MM.matchmake("invaders", 10, addr()), FULL);
});

test("con el tope lleno, sentarse frente a quien ya depositó sí se puede", async () => {
  const [A, B] = [addr(), addr()];
  capWithRoom(4);
  const a = await MM.matchmake("flappy", 2, A);
  open(a.matchId, A);
  // Lleno: abrir otra mesa no, pero B se sienta con A (su pozo ya contaba).
  await assert.rejects(MM.matchmake("racing", 1, addr()), FULL);
  const atStake = MM.paidAtStake();
  const b = await MM.matchmake("flappy", 2, B);
  assert.equal(b.matchId, a.matchId);
  assert.equal(b.role, "p2");
  assert.equal(MM.paidAtStake(), atStake, "sentarse no suma");
});

test("quien ya espera en su mesa la recibe de vuelta aunque el tope esté lleno", async () => {
  const A = addr();
  capWithRoom(20);
  const a = await MM.matchmake("invaders", 10, A);
  await assert.rejects(MM.matchmake("racing", 1, addr()), FULL);
  const again = await MM.matchmake("invaders", 10, A);
  assert.equal(again.matchId, a.matchId);
});

test("una mesa que cerró en la cadena libera su lugar", async () => {
  capWithRoom(2);
  const a = await MM.matchmake("racing", 1, addr());
  await assert.rejects(MM.matchmake("flappy", 1, addr()), FULL);
  const m = MM.matchRecord(a.matchId)!;
  m.status = "draw";
  m.refund = "done";
  await MM.matchmake("flappy", 1, addr());
});

test("PAID_MAX_AT_STAKE_USDC=0 no pone tope (fuera de mainnet)", async () => {
  process.env.PAID_MAX_AT_STAKE_USDC = "0";
  await MM.matchmake("racing", 10, addr());
  await MM.matchmake("flappy", 10, addr());
  assert.equal(healthBody().paidCap, undefined);
});

test("la ladder gratis no cuenta ni se frena", async () => {
  capWithRoom(0);
  const before = MM.paidAtStake();
  await MM.matchmake("racing", 0, addr());
  assert.equal(MM.paidAtStake(), before);
});

test("/health dice el tope y lo que está en juego; el error lleva su código", async () => {
  capWithRoom(0);
  const h = healthBody();
  assert.deepEqual(h.paidCap, { max: MM.paidAtStake(), atStake: MM.paidAtStake() });
  const e = await MM.matchmake("racing", 1, addr()).catch((x: Error) => x);
  assert.ok(e instanceof Error && FULL.test(e.message));
  assert.equal(describeError(400, e.message).code, "PAID_TABLES_FULL");
});
