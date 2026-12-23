// W7 (pre-auditoría DEP-1 a DEP-6): la lógica del deploy a mainnet, sin cadena.
// Los chequeos de antes de firmar (preflightChecks), la relectura del contrato
// desplegado (deploymentChecks), la comparación del código con el compilado y
// que las constantes del script, del verificador y de la web sean las mismas.
// Con la cadena (una copia de Base), lo ensaya check-mainnet-deploy.sh.
//
// Correr: node --import tsx --test packages/contracts/test/deploy-mainnet.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getContractAddress } from "viem";
import { BET_AMOUNTS, PLATFORM_FEE } from "../../../apps/web/app/lib/config.js";
import {
  BASE_CHAIN_ID,
  USDC_BASE,
  FEE_BPS,
  STAKES_USDC,
  preflightChecks,
  deploymentChecks,
  runtimeCodeMatches,
  installFromBroadcast,
  lastInstall,
  sendOutcome,
  isContractCode,
  basescanStatus,
  requiredBalanceWei,
  requiredTestBalanceWei,
  withoutMetadata,
  explainBuildMismatch,
  LIBS,
  type BuildInfo,
  type Check,
  type PreflightFacts,
  type DeployExpect,
  type DeployFacts,
} from "../deploy-mainnet.js";

const A = (c: string) => "0x" + c.repeat(40);
const HASH = "0x" + "ab".repeat(32);
const K = (c: string) => "0x" + c.repeat(64);

/** La build aprobada: el hash y, para explicar una diferencia, el compilador,
 *  sus opciones y cada archivo fuente. */
const BUILD: BuildInfo = {
  creationCodeHash: HASH,
  codeWithoutMetadata: K("c"),
  solc: "0.8.24+commit.e11b9ed9",
  settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "cancun" },
  sources: {
    "src/Escrow1v1.sol": K("1"),
    "lib/openzeppelin-contracts/contracts/token/ERC20/utils/SafeERC20.sol": K("2"),
  },
};

const ENV = {
  DEPLOYER_ADDRESS: A("1"),
  ARBITER_ADDRESS: A("2"),
  PLATFORM_WALLET: A("3"),
  SAFE_ADDRESS: A("5"),
  ETHERSCAN_API_KEY: "clave",
};

/** Todo en orden: lo que tiene que pasar para que el deploy se pueda firmar. */
const GOOD: PreflightFacts = {
  env: ENV,
  forgeVersion: "1.8.3",
  git: { dirty: [], headInMain: true },
  build: BUILD,
  approved: { ...BUILD, commit: "abc1234", forge: "1.8.3", basis: "auditoría X" },
  chainId: BASE_CHAIN_ID,
  usdcHasCode: true,
  safe: { hasCode: true, threshold: 2, owners: [A("6"), A("7"), A("8")] },
  installerCarries: true,
  accounts: { deployerIsContract: false, arbiterHasCode: false },
  balance: { wei: 10n ** 18n, requiredWei: 10n ** 16n },
};

/** Las mesas que habilita un instalador (script/Instaladores.sol), en USDC. */
function installerStakes(name: string): number[] {
  const sol = readFileSync(new URL("../script/Instaladores.sol", import.meta.url), "utf8");
  const body = sol.split(/^contract /m).find((c) => c.startsWith(`${name} `)) ?? "";
  return [...body.matchAll(/setAllowedStake\(([\d_]+), true\)/g)].map(
    (m) => Number(m[1].replace(/_/g, "")) / 1_000_000,
  );
}

const failed = (checks: Check[]) => checks.filter((c) => c.status === "fail").map((c) => c.id);
const msgOf = (checks: Check[], id: string) => checks.find((c) => c.id === id)?.msg ?? "";

test("todo en orden: ningún chequeo falla", () => {
  assert.deepEqual(failed(preflightChecks(GOOD)), []);
});

test("sin build aprobada, el deploy no se puede firmar", () => {
  const c = preflightChecks({ ...GOOD, approved: null });
  assert.deepEqual(failed(c), ["build"]);
  assert.match(msgOf(c, "build"), /build-aprobada\.json/);
});

test("otro código que el aprobado: el deploy no se firma y dice por qué", () => {
  const c = preflightChecks({ ...GOOD, build: { ...BUILD, creationCodeHash: K("d") } });
  assert.deepEqual(failed(c), ["build"]);
  assert.match(msgOf(c, "build"), /no es el aprobado/);
});

test("por qué no coincide: el contrato, las librerías, el compilador o forge", () => {
  const approved = GOOD.approved!;
  const other = (patch: Partial<BuildInfo>) => ({ ...BUILD, creationCodeHash: K("d"), ...patch });

  const src = explainBuildMismatch(
    other({ sources: { ...BUILD.sources, "src/Escrow1v1.sol": K("9") } }),
    approved,
    "1.8.3",
  );
  assert.match(src, /src\/Escrow1v1\.sol/);
  assert.doesNotMatch(src, /git clone/);

  // Una librería que no es la exacta (o un archivo de más): cómo reinstalarlas,
  // y si el código que se ejecuta es el mismo, lo dice.
  const lib = explainBuildMismatch(
    other({
      sources: {
        ...BUILD.sources,
        "lib/openzeppelin-contracts/contracts/token/ERC20/utils/SafeERC20.sol": K("9"),
        "lib/openzeppelin-contracts/contracts/interfaces/IERC20Metadata.sol": K("8"),
      },
    }),
    approved,
    "1.7.1",
  );
  assert.match(lib, /SafeERC20\.sol/);
  assert.match(lib, /git clone --depth 1 --branch v5\.6\.1 /);
  assert.match(lib, /el código que se ejecuta es el mismo/);
  assert.doesNotMatch(lib, /foundryup/, "no culpa a forge si cambió una librería");

  const settings = explainBuildMismatch(
    other({ settings: { optimizer: { enabled: true, runs: 1000 }, evmVersion: "cancun" } }),
    approved,
    "1.8.3",
  );
  assert.match(settings, /compilador/);

  const forge = explainBuildMismatch(other({}), approved, "1.9.0");
  assert.match(forge, /foundryup --install v1\.8\.3/);
});

test("las librerías exactas son las que instala CI", () => {
  const ci = readFileSync(new URL("../../../.github/workflows/ci.yml", import.meta.url), "utf8");
  const fromCi = [
    ...ci.matchAll(
      /--branch (v[\d.]+) \\\s+(https:\/\/\S+)\s+\\\s+packages\/contracts\/(lib\/\S+)/g,
    ),
  ].map((m) => `${m[3]} ${m[2]} ${m[1]}`);
  assert.ok(fromCi.length >= 2, "CI clona las librerías");
  for (const l of LIBS) assert.ok(fromCi.includes(`${l.dir} ${l.repo} ${l.tag}`), l.dir);
});

test("árbol con cambios, o un commit que no está en main: no", () => {
  const dirty = preflightChecks({
    ...GOOD,
    git: { dirty: ["src/Escrow1v1.sol"], headInMain: true },
  });
  assert.deepEqual(failed(dirty), ["git"]);
  assert.match(msgOf(dirty, "git"), /src\/Escrow1v1\.sol/);
  assert.deepEqual(failed(preflightChecks({ ...GOOD, git: { dirty: [], headInMain: false } })), [
    "git",
  ]);
});

test("otra red, sin USDC o sin nodo: no", () => {
  assert.deepEqual(failed(preflightChecks({ ...GOOD, chainId: 84532 })), ["red"]);
  assert.deepEqual(failed(preflightChecks({ ...GOOD, usdcHasCode: false })), ["usdc"]);
  const noRpc = preflightChecks({
    ...GOOD,
    chainId: null,
    usdcHasCode: null,
    safe: null,
    accounts: null,
    balance: null,
  });
  assert.ok(failed(noRpc).includes("red"));
});

test("la Safe tiene que ser un contrato que conteste como una Safe", () => {
  const eoa = preflightChecks({ ...GOOD, safe: { hasCode: false, threshold: null, owners: [] } });
  assert.deepEqual(failed(eoa), ["safe"]);
  const notSafe = preflightChecks({
    ...GOOD,
    safe: { hasCode: true, threshold: null, owners: [] },
  });
  assert.deepEqual(failed(notSafe), ["safe"]);
  // Una Safe de una sola firma pasa, pero el chequeo lo dice.
  const single = preflightChecks({
    ...GOOD,
    safe: { hasCode: true, threshold: 1, owners: [A("6")] },
  });
  assert.deepEqual(failed(single), []);
  assert.match(msgOf(single, "safe"), /1 de 1/);
});

test("la llave del árbitro no puede tener código, y la cuenta del deploy no puede ser un contrato", () => {
  const dep = preflightChecks({
    ...GOOD,
    accounts: { deployerIsContract: true, arbiterHasCode: false },
  });
  assert.deepEqual(failed(dep), ["cuentas"]);
  assert.match(msgOf(dep, "cuentas"), /DEPLOYER_ADDRESS/);
  const arb = preflightChecks({
    ...GOOD,
    accounts: { deployerIsContract: false, arbiterHasCode: true },
  });
  assert.deepEqual(failed(arb), ["cuentas"]);
  assert.match(msgOf(arb, "cuentas"), /ARBITER_ADDRESS/);
});

test("la smart account de MetaMask (delegación EIP-7702) no es un contrato: puede firmar el deploy", () => {
  assert.equal(isContractCode(undefined), false);
  assert.equal(isContractCode("0x"), false);
  assert.equal(isContractCode("0xef010063c0c19a282a1b52b07dd5a65b58948a07dae32b"), false);
  assert.equal(isContractCode("0x6080604052"), true);
  // El prefijo solo, o con otro largo, no es una delegación.
  assert.equal(isContractCode("0xef0100"), true);
});

test("el instalador tiene que llevar adentro el contrato aprobado", () => {
  const c = preflightChecks({ ...GOOD, installerCarries: false });
  assert.deepEqual(failed(c), ["instalador"]);
  const noBuild = preflightChecks({ ...GOOD, build: { error: "x" }, installerCarries: null });
  assert.deepEqual(failed(noBuild), ["build"]);
});

test("saldo que no alcanza para el gas: no", () => {
  const c = preflightChecks({ ...GOOD, balance: { wei: 1n, requiredWei: 10n ** 16n } });
  assert.deepEqual(failed(c), ["saldo"]);
});

test("variables: faltantes, mal formadas, repetidas o de la versión vieja", () => {
  const without = { ...ENV } as Record<string, string | undefined>;
  delete without.SAFE_ADDRESS;
  assert.deepEqual(failed(preflightChecks({ ...GOOD, env: without })), ["env"]);
  assert.deepEqual(failed(preflightChecks({ ...GOOD, env: { ...ENV, ARBITER_ADDRESS: "0x12" } })), [
    "env",
  ]);
  // El árbitro firma con una llave caliente: no puede ser la cuenta del deploy ni la Safe.
  const same = preflightChecks({ ...GOOD, env: { ...ENV, ARBITER_ADDRESS: ENV.DEPLOYER_ADDRESS } });
  assert.deepEqual(failed(same), ["env"]);
  // OWNER_ADDRESS, USDC_ADDRESS y FEE_BPS ya no se configuran: si quedaron con
  // otro valor, el deploy no las usaría y nadie se enteraría.
  const legacy = preflightChecks({ ...GOOD, env: { ...ENV, FEE_BPS: "1000" } });
  assert.deepEqual(failed(legacy), ["env"]);
  assert.match(msgOf(legacy, "env"), /FEE_BPS/);
  assert.deepEqual(failed(preflightChecks({ ...GOOD, env: { ...ENV, FEE_BPS: "1500" } })), []);
  const usdc = preflightChecks({ ...GOOD, env: { ...ENV, USDC_ADDRESS: A("9") } });
  assert.deepEqual(failed(usdc), ["env"]);
  const owner = preflightChecks({ ...GOOD, env: { ...ENV, OWNER_ADDRESS: A("1") } });
  assert.deepEqual(failed(owner), ["env"]);
  assert.match(msgOf(owner, "env"), /DEPLOYER_ADDRESS/);
});

test("sin clave de Basescan no se puede verificar la fuente: no", () => {
  const env = { ...ENV } as Record<string, string | undefined>;
  delete env.ETHERSCAN_API_KEY;
  assert.deepEqual(failed(preflightChecks({ ...GOOD, env })), ["basescan"]);
});

test("el saldo pedido: tres veces el gas del deploy, con un piso", () => {
  assert.equal(requiredBalanceWei(0n), 3n * 10n ** 15n); // piso: 0,003 ETH
  assert.equal(requiredBalanceWei(10n ** 9n), 4_000_000n * 10n ** 9n * 3n); // 1 gwei
});

test("la prueba en Sepolia pide saldo según el gas del momento, sin piso", () => {
  assert.equal(requiredTestBalanceWei(6_000_000n), 240_000_000_000_000n); // 0,006 gwei: 0,00024 ETH
  assert.equal(requiredTestBalanceWei(10n ** 9n), 40n * 10n ** 15n); // 1 gwei: 0,04 ETH
});

// ---- Después del deploy -------------------------------------------------------

const INSTALLER = A("d");
/** El escrow lo crea el instalador, con su primer nonce. */
const ESCROW = getContractAddress({ from: INSTALLER as `0x${string}`, nonce: 1n });
const EXPECT: DeployExpect = {
  escrow: ESCROW,
  arbiter: ENV.ARBITER_ADDRESS,
  platform: ENV.PLATFORM_WALLET,
  safe: ENV.SAFE_ADDRESS,
};

/** Recién desplegado: la Safe todavía no aceptó. */
const DEPLOYED: DeployFacts = {
  chainId: BASE_CHAIN_ID,
  code: { matches: true },
  reads: {
    usdc: USDC_BASE,
    arbiter: ENV.ARBITER_ADDRESS.toUpperCase().replace("0X", "0x"),
    platformWallet: ENV.PLATFORM_WALLET,
    feeBps: FEE_BPS,
    allowedStakes: STAKES_USDC,
    owner: INSTALLER,
    ownerIsInstaller: true,
    pendingOwner: ENV.SAFE_ADDRESS,
    domain: {
      name: "Arcade1v1Escrow",
      version: "2",
      chainId: BASE_CHAIN_ID,
      verifyingContract: ESCROW,
    },
  },
  basescan: { verified: true, compiler: "v0.8.24+commit.e11b9ed9" },
  buildApproved: true,
};

const statusOf = (checks: Check[], id: string) => checks.find((c) => c.id === id)?.status;

test("recién desplegado: todo coincide y falta que la Safe acepte", () => {
  const c = deploymentChecks(EXPECT, DEPLOYED);
  assert.deepEqual(failed(c), []);
  assert.equal(statusOf(c, "duenio"), "pending");
  assert.match(msgOf(c, "duenio"), /acceptOwnership/);
});

test("la Safe aceptó: la dueña es la Safe", () => {
  const reads = {
    ...DEPLOYED.reads,
    owner: ENV.SAFE_ADDRESS,
    ownerIsInstaller: false,
    pendingOwner: A("0"),
  };
  const c = deploymentChecks(EXPECT, { ...DEPLOYED, reads } as DeployFacts);
  assert.equal(statusOf(c, "duenio"), "ok");
});

test("cada parámetro que no coincide falla con su nombre", () => {
  const base = DEPLOYED.reads as Exclude<DeployFacts["reads"], { error: string }>;
  const cases: [Partial<typeof base>, string][] = [
    [{ usdc: A("9") }, "usdc"],
    [{ arbiter: A("9") }, "arbitro"],
    [{ platformWallet: A("9") }, "plataforma"],
    [{ feeBps: 1000 }, "comision"],
    [{ allowedStakes: [1, 2, 10] }, "mesas"],
    [{ owner: A("9"), ownerIsInstaller: false, pendingOwner: A("0") }, "duenio"],
    // La dueña es una cuenta y no el instalador, aunque la Safe esté pendiente:
    // mientras tanto podría cambiar el árbitro o la wallet de la comisión.
    [{ owner: ENV.DEPLOYER_ADDRESS, ownerIsInstaller: false }, "duenio"],
    // El instalador sigue de dueño pero el traspaso no se hizo (o va a otro lado).
    [{ pendingOwner: A("0") }, "duenio"],
    [{ pendingOwner: A("9") }, "duenio"],
    [{ domain: { ...base.domain, version: "1" } }, "dominio"],
  ];
  for (const [patch, id] of cases) {
    const c = deploymentChecks(EXPECT, { ...DEPLOYED, reads: { ...base, ...patch } });
    assert.deepEqual(failed(c), [id], JSON.stringify(patch));
  }
  assert.deepEqual(failed(deploymentChecks(EXPECT, { ...DEPLOYED, chainId: 1 })), ["red"]);
  assert.deepEqual(failed(deploymentChecks(EXPECT, { ...DEPLOYED, code: { matches: false } })), [
    "codigo",
  ]);
});

test("la build: la aprobada, otra, o sin build aprobada todavía", () => {
  assert.equal(statusOf(deploymentChecks(EXPECT, DEPLOYED), "build"), "ok");
  const other = deploymentChecks(EXPECT, { ...DEPLOYED, buildApproved: false });
  assert.deepEqual(failed(other), ["build"]);
  assert.equal(
    statusOf(deploymentChecks(EXPECT, { ...DEPLOYED, buildApproved: null }), "build"),
    "skipped",
  );
});

test("si no se pudo leer el contrato, falla sin romperse", () => {
  const c = deploymentChecks(EXPECT, {
    ...DEPLOYED,
    code: { matches: false, detail: "no hay código" },
    reads: { error: "execution reverted" },
  });
  assert.ok(failed(c).includes("codigo"));
  assert.ok(failed(c).includes("lecturas"));
});

test("Basescan: verificado, sin verificar, o sin clave (no se comprobó)", () => {
  assert.equal(statusOf(deploymentChecks(EXPECT, DEPLOYED), "basescan"), "ok");
  const unverified = { ...DEPLOYED, basescan: { verified: false, compiler: "" } };
  assert.deepEqual(failed(deploymentChecks(EXPECT, unverified)), ["basescan"]);
  assert.equal(
    statusOf(deploymentChecks(EXPECT, { ...DEPLOYED, basescan: null }), "basescan"),
    "skipped",
  );
});

test("el código desplegado se compara con el compilado salvo los inmutables", () => {
  // 6 bytes; un inmutable de 2 bytes en el offset 2.
  const compiled = "0x" + "6080" + "0000" + "f3fe";
  const refs = { "7": [{ start: 2, length: 2 }] };
  assert.equal(runtimeCodeMatches("0x6080abcdf3fe", compiled, refs), true);
  assert.equal(runtimeCodeMatches("0x6081abcdf3fe", compiled, refs), false); // fuera del inmutable
  assert.equal(runtimeCodeMatches("0x6080abcdf3", compiled, refs), false); // otro largo
  assert.equal(runtimeCodeMatches("0x", compiled, refs), false); // sin código
});

test("el código sin la metadata que solc pega al final", () => {
  // 3 bytes de código + 4 de metadata (CBOR) + 2 que dicen que la metadata mide 4.
  assert.equal(withoutMetadata("0x600160aabbccdd0004"), "0x600160");
});

/** Lo que deja forge en run-latest.json con la única transacción del deploy. */
const HASH_TX = K("7");
const RUN = {
  transactions: [
    {
      hash: HASH_TX,
      transactionType: "CREATE",
      contractName: "Instalador1v1",
      contractAddress: INSTALLER,
    },
  ],
  receipts: [{ transactionHash: HASH_TX, status: "0x1", contractAddress: INSTALLER }],
};

test("el escrow sale del instalador que quedó en el registro de forge", () => {
  assert.deepEqual(installFromBroadcast(RUN), {
    installer: INSTALLER,
    escrow: ESCROW,
    txHash: HASH_TX,
    reverted: false,
  });
  assert.equal(installFromBroadcast({ transactions: [] }), null);
  // El recibo manda: si la cuenta usó otro nonce, la dirección real es la suya.
  const other = installFromBroadcast({
    ...RUN,
    receipts: [{ transactionHash: HASH_TX, status: "0x1", contractAddress: A("c") }],
  });
  assert.equal(other?.installer, A("c"));
  assert.equal(other?.escrow, getContractAddress({ from: A("c") as `0x${string}`, nonce: 1n }));
});

test("forge anota la dirección ANTES de mandar: sin código en la red, no hay deploy", () => {
  // Pasó en el ensayo del 2026-12-23: MetaMask estaba en otra red, no se mandó
  // nada, y el instalador siguió como si el contrato existiera.
  const unsent = installFromBroadcast({
    transactions: [{ ...RUN.transactions[0], hash: null }],
    receipts: [],
  });
  assert.equal(unsent?.txHash, null);
  const none = sendOutcome(unsent, false);
  assert.equal(none.landed, false);
  assert.match(none.msg, /no se mandó/);

  assert.equal(sendOutcome(null, false).landed, false);

  // Mandada y sin confirmar: repetirlo gastaría dos veces.
  const sent = sendOutcome(installFromBroadcast({ ...RUN, receipts: [] }), false);
  assert.equal(sent.landed, false);
  assert.match(sent.msg, new RegExp(HASH_TX));
  assert.match(sent.msg, /no lo corras de nuevo/);

  const reverted = sendOutcome(
    installFromBroadcast({
      ...RUN,
      receipts: [{ transactionHash: HASH_TX, status: "0x0", contractAddress: INSTALLER }],
    }),
    false,
  );
  assert.equal(reverted.landed, false);
  assert.match(reverted.msg, /falló en la red/);

  // Lo que dice la cadena manda sobre el registro.
  assert.equal(sendOutcome(unsent, true).landed, true);
  assert.equal(sendOutcome(installFromBroadcast(RUN), true).landed, true);
});

test("un registro de deploy anterior al que se acaba de correr no cuenta", () => {
  const dir = mkdtempSync(join(tmpdir(), "broadcast-"));
  const runDir = join(dir, "DeployMainnet.s.sol", String(BASE_CHAIN_ID));
  mkdirSync(runDir, { recursive: true });
  const file = join(runDir, "run-latest.json");
  writeFileSync(file, JSON.stringify(RUN));
  const old = new Date(Date.now() - 3_600_000);
  utimesSync(file, old, old);
  const prev = process.env.FOUNDRY_BROADCAST;
  process.env.FOUNDRY_BROADCAST = dir;
  try {
    assert.equal(lastInstall()?.escrow, ESCROW, "sin límite: el último registro");
    // forge falló antes de mandar nada: el registro es de un intento anterior.
    assert.equal(lastInstall({ notBefore: Date.now() - 60_000 }), null);
  } finally {
    if (prev === undefined) delete process.env.FOUNDRY_BROADCAST;
    else process.env.FOUNDRY_BROADCAST = prev;
  }
});

test("la respuesta de Basescan (API de Etherscan v2)", () => {
  const ok = {
    status: "1",
    result: [{ SourceCode: "contract X {}", CompilerVersion: "v0.8.24+commit.e11b9ed9" }],
  };
  assert.deepEqual(basescanStatus(ok), { verified: true, compiler: "v0.8.24+commit.e11b9ed9" });
  const not = { status: "1", result: [{ SourceCode: "", CompilerVersion: "" }] };
  assert.deepEqual(basescanStatus(not), { verified: false, compiler: "" });
});

// ---- Una sola verdad para la comisión, las mesas, la red y el USDC (DEP-6) ----

test("la comisión y las mesas del deploy son las que muestra la web", () => {
  assert.equal(FEE_BPS, Math.round(PLATFORM_FEE * 10_000));
  assert.deepEqual(STAKES_USDC, [...BET_AMOUNTS]);
});

test("el script de Solidity usa las mismas constantes que el verificador", () => {
  const sol = readFileSync(new URL("../script/DeployMainnet.s.sol", import.meta.url), "utf8");
  const num = (re: RegExp) => Number(re.exec(sol)?.[1]?.replace(/_/g, ""));
  assert.equal(num(/FEE_BPS\s*=\s*([\d_]+);/), FEE_BPS);
  assert.equal(num(/BASE_CHAIN_ID\s*=\s*([\d_]+);/), BASE_CHAIN_ID);
  assert.equal(/USDC_BASE\s*=\s*(0x[0-9a-fA-F]{40});/.exec(sol)?.[1], USDC_BASE);
  assert.match(sol, /new Instalador1v1\(USDC_BASE, arbiter, platform, FEE_BPS, safe\)/);
  assert.deepEqual(installerStakes("Instalador1v1"), STAKES_USDC);
});

test("el deploy y su ensayo mandan una sola transacción, la misma", () => {
  // Una llamada suelta la puede mandar MetaMask por su intermediario ("Paid by
  // MetaMask"), y el deploy queda a medias. Todo va en la creación.
  for (const [file, contract] of [
    ["DeployMainnet", "Instalador1v1"],
    ["PruebaMetaMask", "Instalador1v1"],
    ["DeployMainnetAleph", "InstaladorAleph"],
  ]) {
    const sol = readFileSync(new URL(`../script/${file}.s.sol`, import.meta.url), "utf8");
    const sent = /vm\.startBroadcast\(\w+\);([\s\S]*?)vm\.stopBroadcast\(\);/.exec(sol)?.[1] ?? "";
    const lines = sent.split("\n").filter((l) => l.trim() && !l.trim().startsWith("//"));
    assert.equal(lines.length, 1, `${file}: ${sent}`);
    assert.match(lines[0], new RegExp(`= new ${contract}\\(`));
  }
});
