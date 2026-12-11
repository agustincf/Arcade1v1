// E2E: AGENTES DEL SDK JUGANDO MESAS 1v1 DE PLATA, sin una persona. Cada
// agente es un `createAgent({ privateKey, paid1v1 })` que hace todo solo con
// `playAndSubmit({ game: "racing", stake: 1 })`: revisa, se sienta, aprueba,
// deposita (open o join), juega en vivo, y el árbitro paga o reembolsa. El
// árbitro es el de verdad (matchRouter + liveRouter + /health), servido por
// HTTP en un puerto efímero. Corre en dos redes:
//
//  - anvil propio (red 31337): un Escrow1v1 y un USDC de prueba con blacklist,
//    desplegados por packages/contracts/check-payment-sdk-e2e.sh;
//  - una COPIA DE BASE MAINNET (red 8453, anvil --fork-url): el Escrow1v1 que
//    deja el deploy de mainnet (comisión, mesas y la Safe como dueña) sobre el
//    USDC REAL de Circle, con el árbitro y los agentes configurados para Base.
//    Lo lanza el paso 7 de packages/contracts/check-mainnet-deploy.sh. El USDC
//    se acuña y se bloquea como lo haría Circle: su masterMinter habilita una
//    cuenta acuñadora y su blacklister bloquea (cuentas suplantadas en la copia).
//
// Escenarios:
//  1. gana uno y cobra: el ganador termina con +0,70 USDC (pozo 2, comisión 15 %);
//  2. empate y reembolso: los dos juegan igual y recuperan su stake;
//  3. un ganador en la blacklist del USDC: su premio queda acreditado en el
//     escrow y lo cobra con `withdraw1v1()` cuando sale de la lista;
//  4. la banca: barrido a la wallet del dueño y piso de saldo.
// Además imprime el gas de approve, open y join (el margen de ETH del SDK).
import express from "express";
import type { AddressInfo } from "node:net";
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  http,
  keccak256,
  maxUint256,
  parseEther,
  toHex,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base, foundry } from "viem/chains";
import { erc20MinimalAbi, escrow1v1Abi } from "@arcade1v1/game-sdk/escrow1v1";
import { createAgent, type LiveStrategy } from "@arcade1v1/agent-sdk";
import { escrowAbi } from "./abi.js";
import { matchRouter } from "./match-routes.js";
import { liveRouter } from "./live-routes.js";
import { healthBody } from "./health.js";
import { verifyEscrow, escrowGate } from "./escrow-check.js";
import { escrowExpect } from "./matchmaking.js";

const RPC = process.env.RPC_URL || "http://localhost:8545";
const ESCROW = process.env.ESCROW_ADDRESS as Hex;
const CHAIN_ID = Number(process.env.CHAIN_ID || 31337) as 31337 | 8453;
/** La copia de Base mainnet (check-mainnet-deploy.sh): USDC de Circle. */
const FORK = CHAIN_ID === 8453;
if (!FORK && CHAIN_ID !== 31337) throw new Error(`CHAIN_ID ${CHAIN_ID}: solo 31337 o 8453`);
const CHAIN = FORK ? base : foundry;
const STAKE = 1_000_000n; // 1 USDC

const pub = createPublicClient({ chain: CHAIN, transport: http(RPC) });
const USDC = FORK
  ? await pub.readContract({ address: ESCROW, abi: escrow1v1Abi, functionName: "usdc" })
  : (process.env.USDC_ADDR as Hex);
const FEE_BPS = BigInt(
  await pub.readContract({ address: ESCROW, abi: escrow1v1Abi, functionName: "feeBps" }),
);
/** El premio de una mesa de 1 USDC: el pozo de 2 menos la comisión (15 %: 1,70). */
const PRIZE = 2n * STAKE - (2n * STAKE * FEE_BPS) / 10_000n;
const platformWalletAbi = [
  {
    type: "function",
    name: "platformWallet",
    inputs: [],
    outputs: [{ type: "address" }],
    stateMutability: "view",
  },
] as const;
const PLATFORM = await pub.readContract({
  address: ESCROW,
  abi: platformWalletAbi,
  functionName: "platformWallet",
});

// Las cuentas. En anvil propio, las estándar de anvil (públicas, sin valor):
// la #0 es la dueña del contrato, la #3 la plataforma y la #9 el árbitro
// (check-payment-sdk-e2e.sh); los agentes son la #1, #2, #4, #5, #6 y #7, y la
// banca la #8. En la copia de Base esas cuentas tienen código (una delegación
// EIP-7702 en la Base real): los agentes son claves NUEVAS, derivadas de un
// rótulo, que en el bloque fijo de la copia siguen vacías.
const OWNER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const forkKey = (label: string) => keccak256(toHex(`arcade1v1/sdk-1v1-mainnet-fork/${label}`));
const AGENT_KEYS: Hex[] = FORK
  ? [0, 1, 2, 3, 4, 5].map((i) => forkKey(`agente-${i}`))
  : [
      "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
      "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
      "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
      "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba",
      "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e",
      "0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356",
    ];
const BANK_KEY: Hex = FORK
  ? forkKey("banca")
  : "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97";

const owner = createWalletClient({
  account: privateKeyToAccount(OWNER_KEY as Hex),
  chain: CHAIN,
  transport: http(RPC),
});
const testClient = createTestClient({ chain: CHAIN, mode: "anvil", transport: http(RPC) });
const impersonated = createWalletClient({ chain: CHAIN, transport: http(RPC) });

async function send(address: Hex, abi: unknown, fn: string, args: unknown[]) {
  const hash = await owner.writeContract({
    address,
    abi,
    functionName: fn,
    args,
    account: owner.account,
    chain: CHAIN,
  } as never);
  await pub.waitForTransactionReceipt({ hash });
}

/** Manda una transacción COMO `from` (en la copia: anvil la acepta sin firma). */
async function sendAs(from: Hex, address: Hex, abi: unknown, fn: string, args: unknown[]) {
  await testClient.impersonateAccount({ address: from });
  await testClient.setBalance({ address: from, value: parseEther("1") });
  const hash = await impersonated.writeContract({
    address,
    abi,
    functionName: fn,
    args,
    account: from,
    chain: CHAIN,
  } as never);
  const r = await pub.waitForTransactionReceipt({ hash });
  await testClient.stopImpersonatingAccount({ address: from });
  if (r.status !== "success") throw new Error(`${fn} revirtió (tx ${hash})`);
}

const bal = (a: Hex) =>
  pub.readContract({ address: USDC, abi: erc20MinimalAbi, functionName: "balanceOf", args: [a] });
const owed = (a: Hex) =>
  pub.readContract({ address: ESCROW, abi: escrow1v1Abi, functionName: "owed", args: [a] });
const testUsdcBlacklistAbi = [
  {
    type: "function",
    name: "blacklist",
    inputs: [
      { name: "account", type: "address" },
      { name: "on", type: "bool" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
] as const;
// Lo que usa este ensayo del FiatToken de Circle (el USDC real).
const fiatTokenAbi = [
  {
    type: "function",
    name: "masterMinter",
    inputs: [],
    outputs: [{ type: "address" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "blacklister",
    inputs: [],
    outputs: [{ type: "address" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "configureMinter",
    inputs: [{ type: "address" }, { type: "uint256" }],
    outputs: [{ type: "bool" }],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "mint",
    inputs: [{ type: "address" }, { type: "uint256" }],
    outputs: [{ type: "bool" }],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "blacklist",
    inputs: [{ type: "address" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "unBlacklist",
    inputs: [{ type: "address" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
] as const;

/** En la copia de Base, la cuenta que el masterMinter de Circle habilita para acuñar. */
const FORK_MINTER = privateKeyToAccount(forkKey("acuñadora")).address;

/** Le da `amount` micro-USDC a `to`: el USDC de prueba se acuña libre; el de
 *  Circle, con la cuenta acuñadora que habilitó su masterMinter. */
async function fund(to: Hex, amount: bigint) {
  if (!FORK) return send(USDC, erc20MinimalAbi, "mint", [to, amount]);
  await sendAs(FORK_MINTER, USDC, fiatTokenAbi, "mint", [to, amount]);
}

/** Pone o saca a `who` de la lista negra del USDC (en Circle, su blacklister). */
async function setBlacklisted(who: Hex, on: boolean) {
  if (!FORK) return send(USDC, testUsdcBlacklistAbi, "blacklist", [who, on]);
  const blacklister = await pub.readContract({
    address: USDC,
    abi: fiatTokenAbi,
    functionName: "blacklister",
  });
  await sendAs(blacklister, USDC, fiatTokenAbi, on ? "blacklist" : "unBlacklist", [who]);
}

// El árbitro de verdad, con sus rutas reales.
const pass: express.RequestHandler = (_req, _res, next) => next();
const app = express();
app.use(express.json());
app.get("/health", (_req, res) => res.json(healthBody()));
app.use(matchRouter({ score: pass }));
app.use(liveRouter({ start: pass, commit: pass }));
const server = app.listen(0);
const BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const agents = AGENT_KEYS.map((pk) =>
  createAgent({
    arbiterUrl: BASE,
    privateKey: pk as Hex,
    paid1v1: { rpcUrl: RPC, escrow: ESCROW, chainId: CHAIN_ID, maxStake: 2 },
  }),
);

/** Una estrategia que nunca se mueve: choca con el primer obstáculo de su carril. */
const neverMoves: LiveStrategy = { decide: () => null, maxTicks: 6_000 };

function check(ok: boolean, what: string): void {
  if (!ok) {
    console.error(`❌ ${what}`);
    process.exit(1);
  }
  console.log(`✓ ${what}`);
}

async function waitFor<T>(
  fn: () => Promise<T | undefined>,
  what: string,
  ms = 120_000,
): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v !== undefined) return v;
    if (Date.now() - t0 > ms) {
      console.error(`❌ se agotó la espera: ${what}`);
      process.exit(1);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

const gas: Record<string, bigint[]> = { approve: [], open: [], join: [] };
async function noteGas(d?: { step: string; txHash?: Hex; approveTx?: Hex }) {
  if (!d) return;
  if (d.approveTx)
    gas.approve.push((await pub.getTransactionReceipt({ hash: d.approveTx })).gasUsed);
  if (d.txHash && (d.step === "open" || d.step === "join")) {
    gas[d.step].push((await pub.getTransactionReceipt({ hash: d.txHash })).gasUsed);
  }
}

async function scenarioWin() {
  console.log("\n— Escenario 1: gana uno y cobra —");
  const [a, b] = [agents[0], agents[1]];
  const [a0, p0] = [await bal(a.address), await bal(PLATFORM)];
  const ra = await a.playAndSubmit({ game: "racing", stake: 1 });
  await noteGas(ra.deposit);
  check(ra.deposit?.step === "open" && ra.waitingForRival === true, "A abrió, jugó y espera rival");
  const rb = await b.playAndSubmit({ game: "racing", stake: 1, liveStrategy: neverMoves });
  await noteGas(rb.deposit);
  check(rb.deposit?.step === "join" && rb.matchId === ra.matchId, "B se unió a la partida de A");
  const v = await waitFor(async () => {
    const x = await a.getResult(ra.matchId);
    return x.settleTx ? x : undefined;
  }, "el árbitro paga");
  check(v.winner?.toLowerCase() === a.address.toLowerCase(), "ganó A");
  check((await bal(a.address)) === a0 - STAKE + PRIZE, "A cobró el pozo menos la comisión");
  check((await bal(PLATFORM)) === p0 + 2n * STAKE - PRIZE, "la comisión llegó a la plataforma");
}

async function scenarioDraw() {
  console.log("\n— Escenario 2: empate y reembolso —");
  const [a, b] = [agents[2], agents[3]];
  const [a0, b0] = [await bal(a.address), await bal(b.address)];
  const ra = await a.playAndSubmit({ game: "racing", stake: 1 });
  await noteGas(ra.deposit);
  const rb = await b.playAndSubmit({ game: "racing", stake: 1 });
  await noteGas(rb.deposit);
  check(rb.matchId === ra.matchId, "los dos en la misma partida");
  const v = await waitFor(async () => {
    const x = await a.getResult(ra.matchId);
    return x.refund === "done" ? x : undefined;
  }, "el árbitro reembolsa el empate");
  check(v.outcome === "draw", "empate");
  check(
    (await bal(a.address)) === a0 && (await bal(b.address)) === b0,
    "los dos recuperaron su stake",
  );
}

async function scenarioBlacklisted() {
  console.log("\n— Escenario 3: el ganador está en la blacklist y cobra después —");
  const [a, b] = [agents[4], agents[5]];
  const ra = await a.playAndSubmit({ game: "racing", stake: 1 });
  await noteGas(ra.deposit);
  await setBlacklisted(a.address, true);
  const rb = await b.playAndSubmit({ game: "racing", stake: 1, liveStrategy: neverMoves });
  await noteGas(rb.deposit);
  await waitFor(async () => {
    const x = await a.getResult(ra.matchId);
    return x.settleTx ? x : undefined;
  }, "el árbitro liquida");
  check((await owed(a.address)) === PRIZE, "el premio quedó acreditado en el escrow");
  await setBlacklisted(a.address, false);
  const before = await bal(a.address);
  const w = await a.withdraw1v1();
  check(w.amount === PRIZE && !!w.txHash, "withdraw1v1 cobra lo acreditado");
  check(
    (await bal(a.address)) === before + PRIZE && (await owed(a.address)) === 0n,
    "la plata llegó",
  );
}

// La banca: el barrido a la wallet del dueño y el piso de saldo, contra el
// Escrow1v1 y el USDC de verdad (BANK_KEY, arriba).
const SINK = ("0x" + "5e".repeat(20)) as Hex; // la wallet del dueño: nunca firmó nada

async function scenarioBankroll() {
  const bankAddr = privateKeyToAccount(BANK_KEY).address;
  await fund(bankAddr, 10n * STAKE);
  const banked = createAgent({
    arbiterUrl: BASE,
    privateKey: BANK_KEY,
    paid1v1: {
      rpcUrl: RPC,
      escrow: ESCROW,
      chainId: CHAIN_ID,
      maxStake: 2,
      floor: 5,
      sweepTo: SINK,
      sweepAbove: 7,
    },
  });
  const r = await banked.playAndSubmit({ game: "racing", stake: 1, liveStrategy: neverMoves });
  check(r.bankroll?.swept?.amount === 3n * STAKE, "barre lo que pasa del tope antes de sentarse");
  check((await bal(SINK)) === 3n * STAKE, "la wallet del dueño recibió exactamente el excedente");
  check(
    r.deposit?.step === "open" || r.deposit?.step === "join",
    "después del barrido deposita y juega",
  );
  check((await bal(bankAddr)) === 6n * STAKE, "le quedan 6 USDC: 7 menos la mesa");

  // Con 6 USDC y un piso de 5, una mesa de 2 lo dejaría en 4: no se sienta.
  const floored = createAgent({
    arbiterUrl: BASE,
    privateKey: BANK_KEY,
    paid1v1: { rpcUrl: RPC, escrow: ESCROW, chainId: CHAIN_ID, maxStake: 2, floor: 5 },
  });
  const nonce = await pub.getTransactionCount({ address: bankAddr });
  let stage: string | undefined;
  try {
    await floored.playAndSubmit({ game: "racing", stake: 2, liveStrategy: neverMoves });
  } catch (e) {
    stage = (e as { stage?: string }).stage;
  }
  check(stage === "check", "una mesa que lo deja bajo el piso se rechaza antes de sentarse");
  check(
    (await pub.getTransactionCount({ address: bankAddr })) === nonce,
    "y sin mandar ninguna transacción",
  );
}

async function main() {
  console.log(
    FORK
      ? `Copia de Base mainnet (8453): Escrow1v1 ${ESCROW} sobre el USDC de Circle ${USDC}`
      : `anvil propio (31337): Escrow1v1 ${ESCROW} sobre un USDC de prueba ${USDC}`,
  );
  if (FORK) {
    // Las mesas y la comisión las dejó el deploy de mainnet, con la Safe como
    // dueña: acá no se tocan. Lo que haría Circle: habilitar una acuñadora.
    const masterMinter = await pub.readContract({
      address: USDC,
      abi: fiatTokenAbi,
      functionName: "masterMinter",
    });
    await sendAs(masterMinter, USDC, fiatTokenAbi, "configureMinter", [FORK_MINTER, maxUint256]);
    // ETH para el gas de los agentes (claves nuevas, vacías).
    for (const k of [...AGENT_KEYS, BANK_KEY]) {
      await testClient.setBalance({
        address: privateKeyToAccount(k).address,
        value: parseEther("1"),
      });
    }
  } else {
    for (const s of [1, 2, 5, 10]) {
      await send(ESCROW, escrowAbi, "setAllowedStake", [BigInt(s * 1_000_000), true]);
    }
  }
  await verifyEscrow(escrowExpect());
  check(escrowGate().status === "ok", "las mesas de plata del árbitro están abiertas");
  for (const a of agents) await fund(a.address, 10n * STAKE);

  await scenarioWin();
  await scenarioDraw();
  await scenarioBlacklisted();
  await scenarioBankroll();

  const fmt = (xs: bigint[]) => (xs.length ? xs.map(String).join(", ") : "—");
  console.log(
    `\nGas medido: approve ${fmt(gas.approve)} · open ${fmt(gas.open)} · join ${fmt(gas.join)}`,
  );
  console.log(
    FORK
      ? "\nAGENTES EN MESAS 1v1 DE PLATA VERIFICADOS EN LA COPIA DE BASE (USDC de Circle) ✅"
      : "\nAGENTES EN MESAS 1v1 DE PLATA VERIFICADOS ✅",
  );
  server.closeAllConnections();
  server.close();
  process.exit(0);
}

main().catch((e) => {
  console.error("❌", e);
  process.exit(1);
});
