// La comisión con la que el árbitro arma la tabla de una sala (AL-01 de
// docs/auditorias/2026-12-21-revision-escrow-aleph.md). EscrowAleph la congela
// al abrir la sala y la cuenta en `frozenFeeBpsOf`; la versión anterior del
// contrato, que sigue en testnet hasta el redespliegue, no tiene esa función y
// cobra la vigente (`feeBps`). El árbitro tiene que andar con las dos, y no
// confundir "esa función no existe" con "el nodo no contesta".
//
// Pasa por la lectura REAL, con viem y un nodo de mentira que habla JSON-RPC.
// Correr: node --import tsx --test apps/server/test/aleph-comision-sala.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  RpcRequestError,
  type Hex,
} from "viem";
import { escrowAlephAbi } from "@arcade1v1/game-sdk/aleph";

process.env.ALEPH_ESCROW_ADDRESS = "0x" + "e5".repeat(20);
const { readRoomFeeBps } = await import("../src/aleph-chain.js");

const ROOM = ("0x" + "7".repeat(64)) as Hex;

/** Un nodo que contesta cada función con un valor, o con un error JSON-RPC. */
function node(answers: Record<string, number | { code: number; message: string }>) {
  const asked: { functionName: string; args: readonly unknown[] }[] = [];
  const pub = createPublicClient({
    transport: custom(
      {
        async request({ method, params }: { method: string; params: [{ data: Hex }] }) {
          assert.equal(method, "eth_call");
          const { functionName, args } = decodeFunctionData({
            abi: escrowAlephAbi,
            data: params[0].data,
          });
          asked.push({ functionName, args: args ?? [] });
          const a = answers[functionName];
          if (typeof a === "number") {
            return encodeFunctionResult({
              abi: escrowAlephAbi,
              functionName: functionName as "feeBps",
              result: a,
            });
          }
          throw new RpcRequestError({ body: {}, error: a, url: "http://nodo" });
        },
      },
      { retryCount: 0 },
    ),
  });
  return { pub, asked };
}

test("la comisión es la que la sala congeló al abrir, no la vigente", async () => {
  const { pub, asked } = node({ frozenFeeBpsOf: 1500, feeBps: 1000 });
  assert.equal(await readRoomFeeBps(pub, ROOM), 1500);
  assert.deepEqual(asked, [{ functionName: "frozenFeeBpsOf", args: [ROOM] }]);
});

// Las dos formas en que un nodo dice "revirtió" sin motivo: la primera es la que
// contestan los de Base Sepolia con el contrato que hoy está en testnet.
for (const error of [
  { code: 3, message: "execution reverted" },
  { code: -32000, message: "execution reverted" },
]) {
  test(`con el contrato anterior (revert ${error.code}) usa la vigente`, async () => {
    const { pub } = node({ frozenFeeBpsOf: error, feeBps: 1200 });
    assert.equal(await readRoomFeeBps(pub, ROOM), 1200);
  });
}

// Con el contrato nuevo, tomar la vigente por un tropiezo del nodo armaría una
// tabla que el contrato rechaza.
for (const error of [
  { code: -32603, message: "Internal error" },
  { code: -32005, message: "rate limit exceeded" },
]) {
  test(`si el nodo falla (${error.code}) no adivina: se reintenta después`, async () => {
    const { pub, asked } = node({ frozenFeeBpsOf: error, feeBps: 1000 });
    await assert.rejects(readRoomFeeBps(pub, ROOM));
    assert.ok(!asked.some((c) => c.functionName === "feeBps"));
  });
}
