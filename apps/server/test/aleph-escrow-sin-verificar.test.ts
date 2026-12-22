// Las mesas de plata de Aleph ANTES del primer chequeo contra la cadena: están
// cerradas (falla cerrado), y un lobby que vence mientras tanto espera un rato
// en vez de perderse por un reinicio. En su propio proceso, porque el veredicto
// arranca en "sin verificar" una sola vez.
// Correr: node --import tsx --test apps/server/test/aleph-escrow-sin-verificar.test.ts
import "../src/offline-env.js";
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.ALEPH_STAKES = "0,2";
process.env.ALEPH_ESCROW_ADDRESS = "0x" + "e".repeat(40);
process.env.CHAIN_ID = "84532";
const V = await import("../src/aleph.js");
const { healthBody } = await import("../src/health.js");
const { alephEscrowVerified } = await import("./escrow-ok.js");

const T0 = 1_800_000_000_000;
const addr = (n: number) => "0x" + n.toString(16).padStart(40, "a");

/** Un lobby de plata con 4 asientos, como vuelve del store tras un reinicio. */
const saved = (id: string) =>
  JSON.stringify([
    {
      id: "0x" + id.repeat(64),
      stake: 2,
      status: "lobby",
      seats: [1, 2, 3, 4].map(addr),
      createdAt: T0,
      events: [],
      rulesV: 2,
    },
  ]);

test("sin verificar: la mesa de plata está cerrada y la gratis no", async () => {
  await assert.rejects(V.joinAleph(2, addr(9), undefined, T0), /Error: paid tables disabled/);
  assert.equal((await V.joinAleph(0, addr(9), undefined, T0)).status, "lobby");
  assert.equal(healthBody().aleph?.escrow, "unverified");
});

test("un lobby que vence sin veredicto espera el chequeo; si nunca llega, se disuelve", () => {
  V.__resetAlephForTest();
  V.restoreAlephFrom(saved("1"));
  const room = () => JSON.parse(V.serializeAleph())[0] as { status: string };
  V.settleDue(T0 + V.ALEPH_LOBBY_MS);
  assert.equal(room().status, "lobby", "el árbitro recién arrancó: espera");
  V.settleDue(T0 + V.ALEPH_LOBBY_MS + V.ALEPH_FUNDING_GRACE_MS);
  assert.equal(room().status, "dissolved", "sin nodo no hay mesa de plata");
});

test("cuando el contrato verifica, el lobby que esperaba entra en fondeo", async () => {
  V.__resetAlephForTest();
  V.restoreAlephFrom(saved("2"));
  await alephEscrowVerified();
  V.settleDue(T0 + V.ALEPH_LOBBY_MS + 1);
  const room = JSON.parse(V.serializeAleph())[0] as { status: string };
  assert.equal(room.status, "funding");
});
