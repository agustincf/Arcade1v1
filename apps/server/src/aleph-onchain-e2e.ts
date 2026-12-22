// PAGO DE UNA MESA DE PLATA de punta a punta en cadena local (anvil), con el
// árbitro REAL (sus rutas HTTP en un express local) y AGENTES REALES (el
// agent-sdk, uno por asiento): 4 wallets se sientan, reciben su pase, abren o
// depositan en EscrowAleph con `alephDeposit`, el árbitro ve los depósitos y
// arranca, juegan hasta liquidar, el árbitro firma la tabla en USDC y la manda,
// y cada uno cobra exactamente lo que dice la tabla. Después: un fondeo
// incompleto que vence y el árbitro cancela on-chain. Después: un asiento le
// gana de mano el settle al árbitro, cuya transacción se mina REVERTIDA, y el
// árbitro no la guarda como pago. Después: un asiento cae en la blacklist del
// USDC antes de liquidar, los otros cobran igual, su parte queda acreditada y la
// cobra con `alephWithdraw` del SDK cuando sale de la blacklist (EscrowAleph v2).
// Al final: el `open` de un asiento todavía pendiente en el pool no tira abajo
// el depósito de otro. En la primera sala, además, el dueño cambia la comisión
// con los depósitos adentro: se paga con la que la sala congeló al abrirse. Antes
// de todo: los digests EIP-712 del árbitro (viem) coinciden bit a bit con los del
// contrato, los dos plazos del contrato que el árbitro lleva escritos son esos, y
// el chequeo del escrow (el que abre las mesas de plata) aprueba el contrato
// leyéndolo de la cadena.
//
// Corre en dos redes, como sdk-1v1-onchain-e2e.ts:
//  - anvil propio (31337), con un USDC de prueba con blacklist
//    (packages/contracts/check-aleph-e2e.sh);
//  - una COPIA DE BASE MAINNET (8453, anvil --fork-url), sobre el EscrowAleph
//    que deja el instalador de mainnet (la mesa ya habilitada, la Safe de dueña)
//    y el USDC REAL de Circle: lo acuña y lo bloquea quien puede en Circle, con
//    cuentas suplantadas (packages/contracts/check-mainnet-deploy-aleph.sh).
//
// Los asientos entran por HTTP (el camino de un agente de verdad) y el reloj
// del árbitro se sigue empujando in-process para el vencimiento del escenario 2:
// las rutas y las funciones son el mismo módulo, así que las dos cosas conviven.
//
// Todos los tests del árbitro corren contra una cadena INYECTADA (`fakeChain`):
// prueban que el árbitro es coherente consigo mismo, no que un contrato de
// verdad acepte lo que produce. Esto es lo único que cruza esa costura.
//
// Variables (las pone el script que lo lanza): RPC_URL, CHAIN_ID (31337 u 8453),
// ALEPH_ESCROW_ADDRESS, USDC_ADDR (solo en anvil), ARBITER_PRIVATE_KEY, ALEPH_STAKES=0,2,
// ALEPH_MAX_SEATS=4, ALEPH_FUNDING_MS (corto, para el escenario de vencimiento).
//
// A propósito SIN "dotenv/config": todo lo que hace falta lo pasa el wrapper por
// entorno, y así ningún .env del repo (que localmente puede tener la clave y el
// RPC de una red de VERDAD) se cuela en una corrida contra anvil.
import express from "express";
import type { AddressInfo } from "node:net";
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  http,
  parseEther,
  parseGwei,
  hashTypedData,
  keccak256,
  parseAbi,
  toHex,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { base, foundry } from "viem/chains";
import {
  escrowAlephAbi,
  erc20MinimalAbi,
  usdcPayoutTable,
  type AlephAction,
} from "@arcade1v1/game-sdk/aleph";
import { createAgent, type AlephRoomView } from "@arcade1v1/agent-sdk";
import { ALEPH_MAX_ROOM_DURATION_MS, ALEPH_REFUND_GRACE_S } from "./aleph-limits.js";
import {
  getAlephRoom,
  alephChainTick,
  alephEscrowCheck,
  alephEscrowExpect,
  alephLog,
  ALEPH_FUNDING_MS,
} from "./aleph.js";
import { alephRouter } from "./aleph-routes.js";
import {
  alephDomain,
  ALEPH_SEAT_TYPES,
  ALEPH_PAYOUT_TYPES,
  alephSeatsHash,
  alephTableHash,
} from "./sign.js";

const RPC = process.env.RPC_URL || "http://localhost:8545";
const ESCROW = process.env.ALEPH_ESCROW_ADDRESS as Hex;
const STAKE = 2_000_000n;
const CHAIN_ID = Number(process.env.CHAIN_ID || 31337);
/** La copia de Base mainnet (check-mainnet-deploy-aleph.sh): USDC de Circle. */
const FORK = CHAIN_ID === 8453;
if (!FORK && CHAIN_ID !== 31337) throw new Error(`CHAIN_ID ${CHAIN_ID}: solo 31337 o 8453`);
const CHAIN = FORK ? base : foundry;
/** Cada cuánto se pregunta por un recibo: anvil mina al instante, y con los 4 s
 *  de viem esta prueba se pasaba casi todo el tiempo esperando. */
const pollingInterval = 200;
const pub = createPublicClient({ chain: CHAIN, transport: http(RPC), pollingInterval });
const readAddress = (name: "usdc" | "platformWallet") =>
  pub.readContract({
    address: ESCROW,
    abi: parseAbi([
      "function usdc() view returns (address)",
      "function platformWallet() view returns (address)",
    ]),
    functionName: name,
  });
const USDC = FORK ? await readAddress("usdc") : (process.env.USDC_ADDR as Hex);
const PLATFORM = await readAddress("platformWallet");

// Cuentas estándar de anvil (públicas, sin valor). La #1 es el árbitro (la misma
// que usan offline-env.ts y check-aleph-deploy.sh) y la #3 la plataforma (la
// misma que check-payment-e2e.sh): por eso los asientos son la #2, #4, #5 y #6.
// Que un asiento fuera TAMBIÉN la plataforma haría que su fila y la comisión
// cayeran en la misma balance, y las dos comprobaciones del final dejarían de
// significar nada. En la copia de Base esas cuentas tienen código (una
// delegación EIP-7702 en la Base real): ahí los asientos son claves NUEVAS,
// derivadas de un rótulo, que en el bloque fijo de la copia siguen vacías.
const OWNER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const forkKey = (label: string) => keccak256(toHex(`arcade1v1/aleph-mainnet-fork/${label}`));
const ANVIL_SEAT_KEYS: Hex[] = [
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
  "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba",
  "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e",
];
const SEAT_KEYS = FORK ? [0, 1, 2, 3].map((i) => forkKey(`asiento-${i}`)) : ANVIL_SEAT_KEYS;

// `seatsHashOf` no está en el ABI del game-sdk (el árbitro no lo necesita: el
// hash lo calcula él). Acá sí, para cruzar `alephSeatsHash` contra el contrato.
const seatsHashOfAbi = [
  {
    type: "function",
    name: "seatsHashOf",
    inputs: [{ name: "seats", type: "address[]" }],
    outputs: [{ type: "bytes32" }],
    stateMutability: "pure",
  },
] as const;

// Lo que hace el dueño del contrato: el árbitro no lo usa, por eso no está en el
// ABI del game-sdk.
const ownerAbi = parseAbi([
  "function owner() view returns (address)",
  "function setFeeBps(uint16)",
]);

// Control de anvil (minado automático y mempool): lo usan los escenarios 3 y 5.
const anvil = createTestClient({ mode: "anvil", chain: CHAIN, transport: http(RPC) });
const wallet = (k: string) =>
  createWalletClient({
    account: privateKeyToAccount(k as Hex),
    chain: CHAIN,
    transport: http(RPC),
  });
const owner = wallet(OWNER_KEY);
// Los asientos ya no mandan transacciones a mano: cada uno tiene su agente del
// SDK (abajo) y acá solo hace falta su address para mirar balances.
const seats = SEAT_KEYS.map((k) => ({ address: privateKeyToAccount(k as Hex).address }));
const low = (a: string) => a.toLowerCase() as Hex;

// El árbitro real, servido por HTTP en un puerto efímero, y un agente del SDK
// por asiento. Sin REQUIRE_AUTH el árbitro no exige firma, pero el SDK firma
// igual: este e2e recorre el mismo camino que un agente en producción.
const app = express();
app.use(express.json());
app.use(alephRouter);
const server = app.listen(0);
const BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
// Con el pin del escrow, como exige el SDK para jugar plata (y como corre el
// MCP): sin `escrow`, `alephJoin(2)` y `alephDeposit` se niegan antes de tocar
// la red. Así esta prueba recorre en cadena la misma config que un agente real.
const agents = SEAT_KEYS.map((pk) =>
  createAgent({ arbiterUrl: BASE, privateKey: pk as Hex, rpcUrl: RPC, escrow: ESCROW }),
);

async function send(
  c: ReturnType<typeof wallet>,
  address: Hex,
  abi: unknown,
  fn: string,
  args: unknown[],
) {
  const hash = await c.writeContract({
    address,
    abi,
    functionName: fn,
    args,
    account: c.account,
    chain: CHAIN,
  } as never);
  await pub.waitForTransactionReceipt({ hash });
}
const bal = (a: Hex) =>
  pub.readContract({
    address: USDC,
    abi: erc20MinimalAbi,
    functionName: "balanceOf",
    args: [a],
  }) as Promise<bigint>;
const usd = (x: bigint) => (Number(x) / 1e6).toFixed(6);
/** Lo que el escrow tiene acreditado a `a` (EscrowAleph v2). */
const owed = (a: Hex) =>
  pub.readContract({
    address: ESCROW,
    abi: escrowAlephAbi,
    functionName: "owed",
    args: [a],
  }) as Promise<bigint>;
// La palanca de la blacklist del USDC de prueba de este e2e (BlacklistUSDC.sol,
// el mismo token que usan los tests de Foundry): el USDC real de Circle la
// tiene, y es lo que la v2 del escrow tiene que aguantar.
const blacklistAbi = [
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

// Lo que usa este ensayo del FiatToken de Circle (el USDC real), en la copia.
const fiatTokenAbi = parseAbi([
  "function masterMinter() view returns (address)",
  "function blacklister() view returns (address)",
  "function configureMinter(address, uint256) returns (bool)",
  "function mint(address, uint256) returns (bool)",
  "function blacklist(address)",
  "function unBlacklist(address)",
]);
/** La cuenta que el masterMinter de Circle habilita para acuñar en la copia. */
const FORK_MINTER = privateKeyToAccount(forkKey("acunadora")).address;
const impersonated = createWalletClient({ chain: CHAIN, transport: http(RPC) });

/** Manda una transacción COMO `from`, sin su llave (anvil la suplanta). */
async function sendAs(from: Hex, address: Hex, abi: unknown, fn: string, args: unknown[]) {
  await anvil.impersonateAccount({ address: from });
  await anvil.setBalance({ address: from, value: parseEther("1") });
  const hash = await impersonated.writeContract({
    address,
    abi,
    functionName: fn,
    args,
    account: from,
    chain: CHAIN,
  } as never);
  const r = await pub.waitForTransactionReceipt({ hash });
  await anvil.stopImpersonatingAccount({ address: from });
  if (r.status !== "success") throw new Error(`${fn} revirtió (tx ${hash})`);
}

/** Le da `amount` micro-USDC a `to`: el de prueba se acuña libre; el de Circle,
 *  con la cuenta acuñadora que habilitó su masterMinter. */
async function fund(to: Hex, amount: bigint) {
  if (!FORK) return send(owner, USDC, erc20MinimalAbi, "mint", [to, amount]);
  await sendAs(FORK_MINTER, USDC, fiatTokenAbi, "mint", [to, amount]);
}

/** Pone o saca a `who` de la lista negra del USDC (en Circle, su blacklister). */
async function setBlacklisted(who: Hex, on: boolean) {
  if (!FORK) return send(owner, USDC, blacklistAbi, "blacklist", [who, on]);
  const blacklister = await pub.readContract({
    address: USDC,
    abi: fiatTokenAbi,
    functionName: "blacklister",
  });
  await sendAs(blacklister, USDC, fiatTokenAbi, on ? "blacklist" : "unBlacklist", [who]);
}

function fail(msg: string): never {
  console.log(`\n❌ ${msg}`);
  process.exit(1);
}

/** Después de depositar, el permiso de USDC de cada asiento al escrow tiene que
 *  haber vuelto a CERO: el SDK aprueba exactamente un stake y `open`/`deposit`
 *  lo consume entero. Sin esta comprobación un approve ilimitado (o doble)
 *  pasaba toda la suite, porque cada asiento tiene minteado justo un stake y
 *  nada miraba el permiso que sobra. */
async function assertAllowancesSpent(scenario: string) {
  for (let i = 0; i < seats.length; i++) {
    const left = (await pub.readContract({
      address: USDC,
      abi: erc20MinimalAbi,
      functionName: "allowance",
      args: [seats[i].address, ESCROW],
    })) as bigint;
    if (left !== 0n)
      fail(
        `${scenario}: al asiento ${i} le quedó un permiso de ${usd(left)} USDC al escrow, esperaba 0 (el approve es de exactamente un stake)`,
      );
  }
  console.log(`✓ ${scenario}: ningún asiento dejó permiso de USDC al escrow`);
}

/** Misma política guionada que los tests: lleva la sala al final sin esperar plazos. */
function policy(v: AlephRoomView, me: string): AlephAction {
  const st = v.stage!;
  if (st.phase === "talk") return { type: "ready" };
  const alive = v.seats.filter((x) => x.status === "alive");
  switch (st.kind) {
    case "share":
      return { type: me === alive[0].address ? "keep" : "contribute" };
    case "offer":
      return { type: "decline" };
    case "vote":
      return { type: "vote", target: (alive.find((x) => x.address !== me) ?? alive[0]).address };
    case "lock":
      return { type: "ready" };
    default:
      return { type: "split" };
  }
}

async function digestCheck() {
  console.log("--- 0) Digests EIP-712: árbitro (viem) == contrato ---");
  const roomId = ("0x" + "11".repeat(32)) as Hex;
  const list = seats.map((s) => low(s.address));
  // `seatsHash` PRIMERO y por separado: `seatDigest` lo recibe como argumento,
  // así que comparar digests no diría nada sobre él. Si `alephSeatsHash`
  // difiriera del `keccak256(abi.encode(seats))` que el contrato calcula solo
  // dentro de `open`, el único síntoma sería un "bad seat" desconcertante.
  const seatsHash = alephSeatsHash(list);
  const onchainSeatsHash = (await pub.readContract({
    address: ESCROW,
    abi: seatsHashOfAbi,
    functionName: "seatsHashOf",
    args: [list],
  })) as Hex;
  if (seatsHash.toLowerCase() !== onchainSeatsHash.toLowerCase())
    fail(`seatsHash difiere: viem ${seatsHash} · contrato ${onchainSeatsHash}`);
  const msg = {
    roomId,
    seatsHash,
    stake: STAKE,
    fundDeadline: 1_900_000_000n,
    playDeadline: 1_900_010_800n,
    player: list[0],
  };
  const ours = hashTypedData({
    domain: alephDomain(),
    types: ALEPH_SEAT_TYPES,
    primaryType: "Seat",
    message: msg,
  });
  const theirs = (await pub.readContract({
    address: ESCROW,
    abi: escrowAlephAbi,
    functionName: "seatDigest",
    args: [roomId, msg.seatsHash, msg.stake, msg.fundDeadline, msg.playDeadline, msg.player],
  })) as Hex;
  if (ours.toLowerCase() !== theirs.toLowerCase())
    fail(`seatDigest difiere: viem ${ours} · contrato ${theirs}`);
  const amounts = [1n, 2n, 3n, 4n];
  const tableHash = alephTableHash(list, amounts);
  const onchainHash = (await pub.readContract({
    address: ESCROW,
    abi: escrowAlephAbi,
    functionName: "tableHashOf",
    args: [list, amounts],
  })) as Hex;
  if (tableHash.toLowerCase() !== onchainHash.toLowerCase())
    fail("tableHash difiere entre viem y el contrato");
  const deadline = 1_900_001_800n;
  const oursP = hashTypedData({
    domain: alephDomain(),
    types: ALEPH_PAYOUT_TYPES,
    primaryType: "Payout",
    message: { roomId, tableHash, deadline },
  });
  const theirsP = (await pub.readContract({
    address: ESCROW,
    abi: escrowAlephAbi,
    functionName: "payoutDigest",
    args: [roomId, tableHash, deadline],
  })) as Hex;
  if (oursP.toLowerCase() !== theirsP.toLowerCase())
    fail("payoutDigest difiere entre viem y el contrato");
  console.log("✓ seatsHash, seatDigest, tableHash y payoutDigest coinciden");
}

/** Dos plazos del contrato que el árbitro lleva escritos. El margen del reembolso
 *  topea sus firmas (con otro, el contrato las rechazaría o competirían con el
 *  reembolso) y la duración máxima corta en el arranque una ventana de juego con
 *  la que nadie podría depositar. */
async function limitsCheck() {
  const read = async (functionName: "REFUND_GRACE" | "MAX_ROOM_DURATION") =>
    Number(await pub.readContract({ address: ESCROW, abi: escrowAlephAbi, functionName }));
  const grace = await read("REFUND_GRACE");
  if (grace !== ALEPH_REFUND_GRACE_S)
    fail(`REFUND_GRACE del contrato (${grace}) != ALEPH_REFUND_GRACE_S (${ALEPH_REFUND_GRACE_S})`);
  const longest = (await read("MAX_ROOM_DURATION")) * 1000;
  if (longest !== ALEPH_MAX_ROOM_DURATION_MS)
    fail(`MAX_ROOM_DURATION (${longest} ms) != ${ALEPH_MAX_ROOM_DURATION_MS} ms, el del árbitro`);
  console.log(
    `✓ REFUND_GRACE (${grace} s) y MAX_ROOM_DURATION (${longest} ms) son los del árbitro`,
  );
}

/** El dueño del contrato cambia la comisión: la cuenta #0 en anvil; en la copia de
 *  Base, la Safe (suplantada). */
async function setFee(bps: number) {
  if (!FORK) return send(owner, ESCROW, ownerAbi, "setFeeBps", [bps]);
  const safe = await pub.readContract({ address: ESCROW, abi: ownerAbi, functionName: "owner" });
  await sendAs(safe, ESCROW, ownerAbi, "setFeeBps", [bps]);
}

/** Una wallet sin el USDC de la mesa no se sienta: el saldo se lee del USDC que
 *  nombra el escrow, en la red de Aleph. Con un micro-USDC de menos tampoco, y
 *  con el stake justo se sientan los cuatro del escenario que sigue. */
async function emptyWalletIsRefused() {
  const poor = createAgent({
    arbiterUrl: BASE,
    privateKey: generatePrivateKey(),
    rpcUrl: RPC,
    escrow: ESCROW,
  });
  for (const have of [0n, STAKE - 1n]) {
    if (have > 0n) await fund(poor.address as Hex, have);
    const e = await poor.alephJoin(2).then(
      () => fail(`se sentó una wallet con ${usd(have)} USDC en la mesa de 2`),
      (x: Error) => x,
    );
    if (!e.message.includes(`insufficient USDC for a 2 USDC table: this wallet has ${have} micro`))
      fail(`se negó por otra cosa: ${e.message}`);
  }
  console.log(
    "✓ una wallet sin el USDC de la mesa no se sienta (tampoco si le falta un micro-USDC)",
  );
}

/** Sin comprobar el contrato, el árbitro no sienta a nadie en una mesa de plata;
 *  con la mesa sin habilitar en el contrato, tampoco. */
async function escrowCheckOpensTables() {
  const refused = (why: RegExp) =>
    agents[0].alephJoin(2).then(
      () => fail(`la mesa de plata sentó a alguien; tenía que negarse (${why})`),
      (e: Error) => {
        if (!why.test(e.message)) fail(`se negó por otra cosa: ${e.message}`);
      },
    );
  await refused(/paid tables disabled/);
  if (!FORK) {
    await alephEscrowCheck.verify(alephEscrowExpect());
    await refused(/paid table/);
    await send(owner, ESCROW, escrowAlephAbi, "setAllowedStake", [STAKE, true]);
  }
  const gate = await alephEscrowCheck.verify(alephEscrowExpect());
  if (gate.status !== "ok" || gate.closedStakes.length)
    fail(`el chequeo del escrow de Aleph no pasó: ${JSON.stringify(gate)}`);
  console.log("✓ mesa de plata cerrada hasta que el árbitro comprobó el contrato en la cadena");
}

async function prepare() {
  if (FORK) {
    // El gas de los asientos sale de la nada; el del árbitro lo pone el script.
    for (const s of seats) await anvil.setBalance({ address: s.address, value: parseEther("1") });
    const masterMinter = await pub.readContract({
      address: USDC,
      abi: fiatTokenAbi,
      functionName: "masterMinter",
    });
    await sendAs(masterMinter, USDC, fiatTokenAbi, "configureMinter", [
      FORK_MINTER,
      1_000_000_000n,
    ]);
  } else {
    await owner.sendTransaction({
      to: privateKeyToAccount(process.env.ARBITER_PRIVATE_KEY as Hex).address,
      value: parseEther("1"),
      chain: CHAIN,
    });
  }
  // Solo el USDC: el `approve` lo manda cada agente desde `alephDeposit` (con
  // permiso por EXACTAMENTE un stake), que es lo que hay que probar acá.
  for (const s of seats) await fund(s.address, STAKE);
}

async function happyPath() {
  console.log("\n--- 1) Cuatro asientos fondean, juegan y cobran ---");
  let seated;
  for (const a of agents) seated = await a.alephJoin(2);
  if (seated!.status !== "funding") fail(`esperaba funding, hay ${seated!.status}`);
  const roomId = seated!.roomId;

  // LOS CUATRO A LA VEZ, a propósito: los cuatro leen la sala todavía sin abrir
  // y los cuatro salen a hacer `open`. Anvil mina en orden, así que uno abre y
  // los otros tres se topan con "room exists" y caen solos en `deposit`. Es la
  // carrera real de una mesa de plata (nadie coordina quién abre) y así queda
  // probada en cada corrida, sin un test aparte.
  const deposits = await Promise.all(agents.map((a) => a.alephDeposit(roomId)));
  deposits.forEach((r, i) => console.log(`✓ asiento ${i}: ${r.step} ${r.txHash}`));
  const opens = deposits.filter((r) => r.step === "open").length;
  if (opens !== 1) fail(`la carrera de open se resolvió mal: ${opens} abrieron, esperaba 1`);
  if (deposits.some((r) => !r.txHash)) fail("algún asiento dijo haber depositado sin transacción");

  const inEscrow = await bal(ESCROW);
  if (inEscrow !== STAKE * 4n) fail(`el escrow tiene ${usd(inEscrow)} USDC, esperaba 8`);
  console.log("✓ 4 depósitos · escrow:", usd(inEscrow), "USDC (esperado 8)");
  await assertAllowancesSpent("mesa de plata");

  await alephChainTick();
  let v = (await getAlephRoom(roomId))!;
  if (v.status !== "playing") fail(`el árbitro no vio los depósitos: ${v.status}`);
  console.log("✓ la sala arrancó al ver los N depósitos · commit:", v.commit);

  v = await playToSettled(roomId);
  console.log("✓ liquidada en unidades:", JSON.stringify(v.payouts));

  // Con la sala fondeada, el dueño cambia la comisión: esta sala paga con la que
  // congeló al abrirse, y el árbitro arma la tabla con esa.
  const feeBps = await pub.readContract({
    address: ESCROW,
    abi: escrowAlephAbi,
    functionName: "feeBps",
  });
  await setFee(feeBps + 500);
  await alephChainTick();
  await setFee(feeBps);
  v = (await getAlephRoom(roomId))!;
  if (!v.settleTx || !/^0x[0-9a-f]{64}$/i.test(v.settleTx)) fail(`sin settleTx: ${v.settleTx}`);
  console.log("✓ settle enviado:", v.settleTx);

  const t = usdcPayoutTable(
    seats.map((s) => low(s.address)),
    v.payouts!,
    STAKE,
    feeBps,
  );
  for (let i = 0; i < seats.length; i++) {
    const b = await bal(seats[i].address);
    if (b !== t.amounts[i]) fail(`asiento ${i}: cobró ${usd(b)}, esperaba ${usd(t.amounts[i])}`);
  }
  const p = await bal(PLATFORM);
  if (p !== t.fee + t.dust)
    fail(`plataforma: ${usd(p)}, esperaba ${usd(t.fee + t.dust)} (comisión + polvo)`);
  if ((await bal(ESCROW)) !== 0n) fail("el escrow no quedó en cero");
  for (const a of [...seats.map((s) => s.address), PLATFORM]) {
    if ((await owed(a)) !== 0n) fail(`${a} quedó con saldo acreditado sin motivo`);
  }
  console.log("✓ cada asiento cobró su fila; plataforma =", usd(p), "(comisión + polvo); escrow 0");
  console.log(`✓ con la comisión de cuando se abrió la sala (${feeBps} bps), no la de ese momento`);

  const log = alephLog(roomId);
  if (!log.usdc?.signature || !log.usdc.table)
    fail("el registro no publica la tabla en USDC ni su firma");
  console.log("\nPAGO DE UNA MESA DE PLATA VERIFICADO ✅");
}

async function unfundedScenario() {
  console.log(
    "\n--- 2) Fondeo incompleto: vence, el árbitro cancela, cada uno recupera lo suyo ---",
  );
  // Los mismos 4 asientos (ya liberados). Solo dos depositan. El `approve` de
  // la ronda anterior lo consumió el escrow: acá el SDK vuelve a aprobar. El
  // USDC lo tienen los cuatro (sin él no los sentaría nadie, ver
  // `emptyWalletIsRefused`): los otros dos se arrepienten.
  for (const s of seats) await fund(s.address, STAKE);
  const before = await Promise.all(seats.map((s) => bal(s.address)));
  let seated;
  for (const a of agents) seated = await a.alephJoin(2);
  if (seated!.status !== "funding") fail(`esperaba funding, hay ${seated!.status}`);
  const roomId = seated!.roomId;
  // Uno detrás del otro: acá no hay carrera, así que los pasos son fijos.
  const r0 = await agents[0].alephDeposit(roomId);
  if (r0.step !== "open") fail(`el primero tenía que ABRIR la sala, hizo ${r0.step}`);
  const r1 = await agents[1].alephDeposit(roomId);
  if (r1.step !== "deposit") fail(`el segundo tenía que DEPOSITAR, hizo ${r1.step}`);
  console.log(`✓ asiento 0: ${r0.step} ${r0.txHash} · asiento 1: ${r1.step} ${r1.txHash}`);
  // Idempotencia con plata de por medio: repetir no manda NADA (ni un approve).
  const again = await agents[1].alephDeposit(roomId);
  if (again.step !== "already" || again.txHash) fail(`repetir depositó de nuevo: ${again.step}`);
  if ((await bal(ESCROW)) !== STAKE * 2n) fail("esperaba 2 stakes en el escrow");
  await assertAllowancesSpent("fondeo incompleto");

  let now = Date.now();
  await alephChainTick(now);
  let v = (await getAlephRoom(roomId, undefined, now))!;
  if (v.status !== "funding" || v.deposited?.length !== 2)
    fail(`el árbitro no vio los 2 depósitos: ${JSON.stringify(v.deposited)}`);

  // Vence el plazo del ÁRBITRO (reloj inyectado): disuelve y cancela on-chain.
  now += ALEPH_FUNDING_MS + 1;
  await alephChainTick(now);
  await alephChainTick(now + 1);
  v = (await getAlephRoom(roomId, undefined, now + 1))!;
  if (v.status !== "dissolved") fail(`esperaba dissolved, hay ${v.status}`);
  // La sala PUBLICA su reembolso: sin esto, el que depositó ve "dissolved" y ni
  // una palabra sobre su plata (la web de la etapa 3 linkea este hash).
  if (!/^0x[0-9a-f]{64}$/.test(String(v.refundTx)))
    fail(`la sala disuelta no publicó el hash del reembolso: ${JSON.stringify(v.refundTx)}`);
  const after = await Promise.all(seats.map((s) => bal(s.address)));
  for (let i = 0; i < seats.length; i++) {
    if (after[i] !== before[i]) fail(`asiento ${i}: ${usd(after[i])} vs ${usd(before[i])} antes`);
  }
  if ((await bal(ESCROW)) !== 0n) fail("el escrow no devolvió todo");
  console.log("✓ los dos que depositaron recuperaron su stake; los otros no perdieron nada");
  console.log("\nREEMBOLSO POR FONDEO INCOMPLETO VERIFICADO ✅");
}

/** Juega la sala hasta liquidarla, cada asiento con su agente (vista y acción firmadas). */
async function playToSettled(roomId: string) {
  let v = (await getAlephRoom(roomId))!;
  for (let guard = 0; guard < 400 && v.status !== "settled"; guard++) {
    for (let i = 0; i < agents.length; i++) {
      const mine = await agents[i].alephView(roomId);
      const you = mine.you;
      if (mine.status !== "playing" || !you || you.status !== "alive" || you.decided || you.ready)
        continue;
      await agents[i].alephAct(roomId, policy(mine, low(seats[i].address)), {
        stage: mine.stage!.index,
        phase: mine.stage!.phase,
      });
    }
    v = (await getAlephRoom(roomId))!;
  }
  if (v.status !== "settled") fail("la sala no terminó");
  return v;
}

async function frontRunScenario() {
  console.log(
    "\n--- 3) Otro presenta la tabla mientras viaja el settle del árbitro: un revert minado no es un pago ---",
  );
  for (const s of seats) await fund(s.address, STAKE);
  let seated;
  for (const a of agents) seated = await a.alephJoin(2);
  if (seated!.status !== "funding") fail(`esperaba funding, hay ${seated!.status}`);
  const roomId = seated!.roomId;
  for (const a of agents) await a.alephDeposit(roomId);
  await alephChainTick();
  if ((await getAlephRoom(roomId))!.status !== "playing") fail("el árbitro no arrancó la sala");
  await playToSettled(roomId);
  const before = await Promise.all(seats.map((s) => bal(s.address)));

  // Sin minado automático, el settle del árbitro se queda esperando en el
  // mempool. Ahí un asiento presenta la MISMA tabla firmada (`settle` es
  // permissionless) con más propina: anvil ordena por propina, así que las dos
  // entran en el mismo bloque con la del asiento primero, y la del árbitro
  // revierte "not funded" YA MINADA. Pasó la simulación: ese revert lo cuenta
  // solamente el recibo.
  const arbiter = low(privateKeyToAccount(process.env.ARBITER_PRIVATE_KEY as Hex).address);
  let arbiterTx: Hex | undefined;
  let tick: Promise<void> | undefined;
  await anvil.setAutomine(false);
  try {
    tick = alephChainTick();
    for (let i = 0; i < 300 && !arbiterTx; i++) {
      const { pending } = await anvil.getTxpoolContent();
      const [tx] = Object.entries(pending)
        .filter(([from]) => from.toLowerCase() === arbiter)
        .flatMap(([, byNonce]) => Object.values(byNonce));
      arbiterTx = tx?.hash;
      if (!arbiterTx) await new Promise((r) => setTimeout(r, 100));
    }
    if (!arbiterTx) throw new Error("el settle del árbitro nunca llegó al mempool");
    const signed = (await getAlephRoom(roomId))!;
    const list = seats.map((s) => low(s.address));
    await wallet(SEAT_KEYS[0]).writeContract({
      address: ESCROW,
      abi: escrowAlephAbi,
      functionName: "settle",
      args: [
        roomId as Hex,
        list,
        list.map((a) => BigInt(signed.payoutsUsdc![a])),
        BigInt(signed.payoutDeadline!),
        signed.payoutSig!,
      ],
      chain: CHAIN,
      // Gas y fees fijos: nada se estima contra un bloque donde ya espera el
      // settle del árbitro, y la propina alcanza de sobra para minarse primero.
      gas: 1_000_000n,
      maxFeePerGas: parseGwei("100"),
      maxPriorityFeePerGas: parseGwei("100"),
    });
    await anvil.mine({ blocks: 1 });
  } finally {
    await anvil.setAutomine(true);
  }
  await tick;

  const receipt = await pub.getTransactionReceipt({ hash: arbiterTx! });
  if (receipt.status !== "reverted")
    fail(`la carrera no se reprodujo: el settle del árbitro se minó con status ${receipt.status}`);
  console.log("✓ el settle del árbitro se minó REVERTIDO:", arbiterTx);

  const v = (await getAlephRoom(roomId))!;
  if (v.settleTx) fail(`el árbitro guardó como pago una transacción revertida: ${v.settleTx}`);
  if (v.settleOutcome !== "external")
    fail(
      `esperaba settleOutcome "external" (la pagó otro), hay ${JSON.stringify(v.settleOutcome)}`,
    );
  console.log("✓ sin settleTx: el árbitro leyó la sala y la cerró como external");

  const after = await Promise.all(seats.map((s) => bal(s.address)));
  for (let i = 0; i < seats.length; i++) {
    const row = BigInt(v.payoutsUsdc![low(seats[i].address)]);
    if (after[i] - before[i] !== row)
      fail(`asiento ${i}: cobró ${usd(after[i] - before[i])}, esperaba ${usd(row)}`);
  }
  if ((await bal(ESCROW)) !== 0n) fail("el escrow no quedó en cero");
  console.log("✓ la tabla que presentó el asiento pagó cada fila; escrow 0");
  console.log("\nREVERT MINADO DEL SETTLE VERIFICADO ✅");
}

/** EscrowAleph v2: un asiento cae en la blacklist del USDC DESPUÉS de depositar
 *  (así la pone Circle: no se puede depositar desde una dirección bloqueada). En
 *  la v1 su pago hacía revertir la liquidación entera y los reembolsos. Ahora
 *  los otros cobran en la misma transacción, su parte queda acreditada en el
 *  escrow, `alephWithdraw` del SDK se la niega mientras siga bloqueado (sin
 *  perderla) y se la cobra cuando sale. */
async function blacklistedSeatScenario() {
  console.log("\n--- 4) Un asiento en la blacklist del USDC no traba la mesa y cobra al salir ---");
  for (const s of seats) await fund(s.address, STAKE);
  let seated;
  for (const a of agents) seated = await a.alephJoin(2);
  if (seated!.status !== "funding") fail(`esperaba funding, hay ${seated!.status}`);
  const roomId = seated!.roomId;
  for (const a of agents) await a.alephDeposit(roomId);
  await alephChainTick();
  if ((await getAlephRoom(roomId))!.status !== "playing") fail("el árbitro no arrancó la sala");
  await playToSettled(roomId);
  const before = await Promise.all(seats.map((s) => bal(s.address)));
  const escrowBefore = await bal(ESCROW);

  const banned = low(seats[1].address);
  await setBlacklisted(banned, true);
  await alephChainTick();
  const v = (await getAlephRoom(roomId))!;
  if (!v.settleTx) fail("la liquidación no salió con un asiento en la blacklist");
  console.log("✓ settle enviado con un asiento en la blacklist:", v.settleTx);

  const rows = seats.map((s) => BigInt(v.payoutsUsdc![low(s.address)]));
  for (let i = 0; i < seats.length; i++) {
    const got = (await bal(seats[i].address)) - before[i];
    const expected = i === 1 ? 0n : rows[i];
    if (got !== expected) fail(`asiento ${i}: cobró ${usd(got)}, esperaba ${usd(expected)}`);
  }
  if ((await owed(banned)) !== rows[1])
    fail(
      `al asiento bloqueado le quedaron ${usd(await owed(banned))} acreditados, esperaba ${usd(rows[1])}`,
    );
  // De los 4 stakes de esta sala, el escrow se queda SOLO con lo acreditado.
  if ((await bal(ESCROW)) !== escrowBefore - STAKE * 4n + rows[1])
    fail(`el escrow custodia ${usd(await bal(ESCROW))}: tenía que quedarse solo con lo acreditado`);
  console.log(`✓ los otros tres cobraron; ${usd(rows[1])} USDC quedaron acreditados al bloqueado`);

  // Bloqueado, no cobra, pero tampoco pierde nada: el revert deshace el cero.
  let refused = false;
  try {
    await agents[1].alephWithdraw();
  } catch {
    refused = true;
  }
  if (!refused) fail("alephWithdraw cobró con la dirección todavía en la blacklist");
  if ((await owed(banned)) !== rows[1]) fail("un retiro fallido tocó el crédito");
  console.log("✓ en la blacklist, alephWithdraw falla y el crédito queda intacto");

  await setBlacklisted(banned, false);
  const w = await agents[1].alephWithdraw();
  if (w.amount !== rows[1] || !w.txHash)
    fail(`alephWithdraw devolvió ${JSON.stringify(String(w.amount))}`);
  if ((await bal(seats[1].address)) - before[1] !== rows[1]) fail("el retiro no llegó a la wallet");
  if ((await owed(banned)) !== 0n) fail("el crédito no quedó en cero después de cobrarlo");
  // Un asiento sin nada acreditado no manda nada.
  const none = await agents[0].alephWithdraw();
  if (none.amount !== 0n || none.txHash)
    fail("alephWithdraw mandó una transacción sin nada que cobrar");
  console.log(`✓ fuera de la blacklist, alephWithdraw cobró ${usd(w.amount)} USDC:`, w.txHash);
  console.log("\nASIENTO EN BLACKLIST SIN TRABAR LA MESA VERIFICADO ✅");
}

/** El `open` de otro asiento todavía PENDIENTE no puede tirar abajo un depósito.
 *
 *  viem no le pasa bloque a `eth_estimateGas`, y anvil estima sobre el bloque
 *  pendiente (el último más lo que espera en el pool); la simulación, en
 *  cambio, mira el último bloque minado. Así, con el `open` del asiento 0
 *  aceptado pero sin minar, la estimación del `open` del asiento 1 ve "room
 *  exists", el SDK pasa a `deposit`, y la simulación del `deposit` ve la sala
 *  sin abrir: "not funding". En CI pasaba de a ratos en el escenario 1, cuando
 *  los cuatro depositan a la vez; acá se arma a mano, sin minado automático.
 *  Va último: deja la sala fondeada y sin jugar. */
async function pendingOpenScenario() {
  console.log("\n--- 5) El open de otro asiento todavía pendiente no tira abajo un depósito ---");
  for (const s of seats) await fund(s.address, STAKE);
  let seated;
  for (const a of agents) seated = await a.alephJoin(2);
  if (seated!.status !== "funding") fail(`esperaba funding, hay ${seated!.status}`);
  const roomId = seated!.roomId;
  const escrowBefore = await bal(ESCROW);
  // Los permisos de los asientos 0 y 1 van antes y aparte: sin minado
  // automático, un `approve` del SDK se quedaría esperando su recibo.
  for (const k of SEAT_KEYS.slice(0, 2)) {
    await send(wallet(k), USDC, erc20MinimalAbi, "approve", [ESCROW, STAKE]);
  }

  const opener = low(seats[0].address);
  let first: Promise<unknown> | undefined;
  let second: Promise<Awaited<ReturnType<(typeof agents)[1]["alephDeposit"]>> | Error> | undefined;
  await anvil.setAutomine(false);
  try {
    first = agents[0].alephDeposit(roomId);
    let queued = false;
    for (let i = 0; i < 300 && !queued; i++) {
      const { pending } = await anvil.getTxpoolContent();
      queued = Object.keys(pending).some((from) => from.toLowerCase() === opener);
      if (!queued) await new Promise((r) => setTimeout(r, 100));
    }
    if (!queued) throw new Error("el open del asiento 0 nunca llegó al mempool");
    second = agents[1].alephDeposit(roomId).then(
      (r) => r,
      (e: Error) => e,
    );
    // Tiempo para que el asiento 1 llegue a decidir con el open del 0 pendiente.
    await Promise.race([second, new Promise((r) => setTimeout(r, 1_500))]);
    await anvil.mine({ blocks: 1 });
  } finally {
    await anvil.setAutomine(true);
    // Lo que haya entrado al pool entre el bloque de arriba y volver a prender
    // el minado automático no se minaría solo.
    await anvil.mine({ blocks: 1 });
  }

  const r1 = await second!;
  if (r1 instanceof Error)
    fail(`el asiento 1 no depositó con el open del 0 todavía pendiente: ${r1.message}`);
  const r0 = (await first!) as { step: string };
  const steps = [r0.step, r1.step].sort().join(" + ");
  if (steps !== "deposit + open") fail(`esperaba un open y un deposit, hubo ${steps}`);
  console.log(`✓ asiento 0: ${r0.step} · asiento 1: ${r1.step} (con el open del 0 pendiente)`);

  for (const a of agents.slice(2)) await a.alephDeposit(roomId);
  if ((await bal(ESCROW)) - escrowBefore !== STAKE * 4n)
    fail("esperaba 4 stakes nuevos en el escrow");
  await assertAllowancesSpent("open pendiente");
  console.log("\nDEPÓSITO CON UN OPEN AJENO PENDIENTE VERIFICADO ✅");
}

async function main() {
  await digestCheck();
  await limitsCheck();
  await escrowCheckOpensTables();
  await prepare();
  await emptyWalletIsRefused();
  await happyPath();
  await unfundedScenario();
  await frontRunScenario();
  await blacklistedSeatScenario();
  await pendingOpenScenario();
  // Las conexiones del SDK quedan vivas (keep-alive): sin cerrarlas el proceso
  // se quedaría esperando el timeout del socket.
  server.closeAllConnections();
  server.close();
}

main().catch((e) => {
  console.error("Error:", (e as { shortMessage?: string }).shortMessage || (e as Error).message);
  process.exit(1);
});
