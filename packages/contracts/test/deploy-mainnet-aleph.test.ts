// El deploy a mainnet de EscrowAleph (C10 de docs/MAINNET.md): el mismo
// instalador que el del 1v1 (deploy-mainnet.ts) con otro contrato. Acá, lo que
// cambia entre los dos: la build aprobada, la mesa, el dominio de las firmas, el
// script de Solidity y las variables que se pegan después. Lo que es igual lo
// prueba deploy-mainnet.test.ts; con cadena, check-mainnet-deploy.sh --aleph.
//
// Correr: node --import tsx --test packages/contracts/test/deploy-mainnet-aleph.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { alephDomain } from "../../../apps/server/src/sign.js";
import {
  BASE_CHAIN_ID,
  USDC_BASE,
  FEE_BPS,
  STAKES_USDC,
  ESCROW_1V1,
  ESCROW_ALEPH,
  contractFromArgs,
  nextSteps,
  readApproved,
  preflightChecks,
  deploymentChecks,
  installFromBroadcast,
  type BuildInfo,
  type Check,
  type PreflightFacts,
  type DeployExpect,
  type DeployFacts,
} from "../deploy-mainnet.js";

const A = (c: string) => "0x" + c.repeat(40);
const K = (c: string) => "0x" + c.repeat(64);
const BUILD: BuildInfo = {
  creationCodeHash: K("a"),
  codeWithoutMetadata: K("c"),
  solc: "0.8.24+commit.e11b9ed9",
  settings: {},
  sources: { "src/EscrowAleph.sol": K("1") },
};
const ENV = {
  DEPLOYER_ADDRESS: A("1"),
  ARBITER_ADDRESS: A("2"),
  PLATFORM_WALLET: A("3"),
  SAFE_ADDRESS: A("5"),
  ETHERSCAN_API_KEY: "clave",
};
const GOOD: PreflightFacts = {
  env: ENV,
  forgeVersion: "1.8.3",
  git: { dirty: [], headInMain: true },
  build: BUILD,
  approved: { ...BUILD, commit: "abc1234", forge: "1.8.3", basis: "revisión X" },
  chainId: BASE_CHAIN_ID,
  usdcHasCode: true,
  safe: { hasCode: true, threshold: 2, owners: [A("6"), A("7"), A("8")] },
  installerCarries: true,
  accounts: { deployerIsContract: false, arbiterHasCode: false },
  balance: { wei: 10n ** 18n, requiredWei: 10n ** 16n },
};
const ESCROW = A("e");
const EXPECT: DeployExpect = {
  escrow: ESCROW,
  arbiter: ENV.ARBITER_ADDRESS,
  platform: ENV.PLATFORM_WALLET,
  safe: ENV.SAFE_ADDRESS,
};
type Reads = Exclude<DeployFacts["reads"], { error: string }>;
const READS: Reads = {
  usdc: USDC_BASE,
  arbiter: ENV.ARBITER_ADDRESS,
  platformWallet: ENV.PLATFORM_WALLET,
  feeBps: FEE_BPS,
  allowedStakes: [2],
  owner: A("d"),
  ownerIsInstaller: true,
  pendingOwner: ENV.SAFE_ADDRESS,
  domain: {
    name: "Arcade1v1EscrowAleph",
    version: "2",
    chainId: BASE_CHAIN_ID,
    verifyingContract: ESCROW,
  },
};
const DEPLOYED: DeployFacts = {
  chainId: BASE_CHAIN_ID,
  code: { matches: true },
  reads: READS,
  basescan: { verified: true, compiler: "v0.8.24" },
  buildApproved: true,
};
const failed = (checks: Check[]) => checks.filter((c) => c.status === "fail").map((c) => c.id);
const msgOf = (checks: Check[], id: string) => checks.find((c) => c.id === id)?.msg ?? "";

test("sin decir nada se despliega Escrow1v1; Aleph hay que pedirlo", () => {
  assert.deepEqual(contractFromArgs([]), { spec: ESCROW_1V1, args: [] });
  assert.deepEqual(contractFromArgs(["verificar", ESCROW]), {
    spec: ESCROW_1V1,
    args: ["verificar", ESCROW],
  });
  assert.deepEqual(contractFromArgs(["--aleph", "chequeos"]), {
    spec: ESCROW_ALEPH,
    args: ["chequeos"],
  });
  // Un error de tipeo no puede terminar desplegando el otro contrato.
  assert.throws(() => contractFromArgs(["--alef", "desplegar"]), /--alef/);
});

test("Aleph sin build aprobada: no se firma, y dice en qué archivo falta", () => {
  assert.deepEqual(failed(preflightChecks(GOOD, ESCROW_ALEPH)), []);
  const c = preflightChecks({ ...GOOD, approved: null }, ESCROW_ALEPH);
  assert.deepEqual(failed(c), ["build"]);
  assert.match(msgOf(c, "build"), /build-aprobada-aleph\.json/);
});

test("cada build aprobada es la de su contrato, en su propio archivo", () => {
  assert.notEqual(ESCROW_1V1.approvedFile, ESCROW_ALEPH.approvedFile);
  for (const spec of [ESCROW_1V1, ESCROW_ALEPH]) {
    const a = readApproved(spec);
    if (!a) continue; // vacía: el instalador se niega (el caso de arriba)
    const target = (a.settings as { compilationTarget: Record<string, string> }).compilationTarget;
    assert.deepEqual(target, { [`src/${spec.contract}.sol`]: spec.contract });
  }
  assert.ok(readApproved(ESCROW_1V1), "la del 1v1 sigue aprobada");
});

test("la comisión no puede ir al USDC ni al propio escrow (AL-06)", () => {
  // El constructor también lo rechaza; el instalador lo dice antes de firmar.
  const env = { ...ENV, PLATFORM_WALLET: USDC_BASE.toLowerCase() };
  const pre = preflightChecks({ ...GOOD, env }, ESCROW_ALEPH);
  assert.deepEqual(failed(pre), ["env"]);
  assert.match(msgOf(pre, "env"), /PLATFORM_WALLET/);
  for (const platform of [USDC_BASE, ESCROW]) {
    const c = deploymentChecks(
      { ...EXPECT, platform },
      { ...DEPLOYED, reads: { ...READS, platformWallet: platform } },
      ESCROW_ALEPH,
    );
    assert.deepEqual(failed(c), ["plataforma"], platform);
  }
});

test("la relectura espera la mesa y el dominio de Aleph, no los del 1v1", () => {
  assert.deepEqual(failed(deploymentChecks(EXPECT, DEPLOYED, ESCROW_ALEPH)), []);
  const with1v1 = (patch: Partial<Reads>) =>
    failed(deploymentChecks(EXPECT, { ...DEPLOYED, reads: { ...READS, ...patch } }, ESCROW_ALEPH));
  assert.deepEqual(with1v1({ allowedStakes: STAKES_USDC }), ["mesas"]);
  assert.deepEqual(with1v1({ allowedStakes: [] }), ["mesas"]);
  assert.deepEqual(with1v1({ domain: { ...READS.domain, name: "Arcade1v1Escrow" } }), ["dominio"]);
  // Y al revés: un EscrowAleph no pasa por un Escrow1v1.
  assert.deepEqual(failed(deploymentChecks(EXPECT, DEPLOYED, ESCROW_1V1)), ["mesas", "dominio"]);
});

test("Basescan sin verificar: manda a reintentar con el lanzador de Aleph", () => {
  const f = { ...DEPLOYED, basescan: { verified: false, compiler: "" } };
  assert.match(
    msgOf(deploymentChecks(EXPECT, f, ESCROW_ALEPH), "basescan"),
    /deploy-base-mainnet-aleph\.sh fuente/,
  );
  assert.match(msgOf(deploymentChecks(EXPECT, f), "basescan"), /deploy-base-mainnet\.sh fuente/);
});

test("la dirección sale del registro solo si es del instalador pedido", () => {
  const run = {
    transactions: [
      { transactionType: "CREATE", contractName: "InstaladorAleph", contractAddress: A("d") },
    ],
  };
  assert.equal(installFromBroadcast(run, ESCROW_ALEPH)?.installer, A("d"));
  assert.equal(installFromBroadcast(run), null);
});

test("los pasos que siguen nombran solo variables de Aleph", () => {
  const steps = nextSteps(ESCROW_ALEPH, ESCROW);
  for (const v of [
    `ALEPH_CHAIN_ID=${BASE_CHAIN_ID}`,
    `ALEPH_ESCROW_ADDRESS=${ESCROW}`,
    "ALEPH_RPC_URL=",
    "ALEPH_STAKES=0,2",
    "ALEPH_MAX_AT_STAKE_USDC=",
  ])
    assert.ok(steps.includes(v), v);
  // Pegar la dirección de Aleph en las variables del 1v1 cerraría sus mesas.
  assert.doesNotMatch(steps, /(?<![A-Z_])(CHAIN_ID|ESCROW_ADDRESS|RPC_URL)=/);
  assert.doesNotMatch(steps, /NEXT_PUBLIC_/);
  assert.match(nextSteps(ESCROW_1V1, ESCROW), /NEXT_PUBLIC_ESCROW_ADDRESS=/);
});

test("el script de Solidity usa las mismas constantes que el verificador", () => {
  const sol = readFileSync(new URL("../script/DeployMainnetAleph.s.sol", import.meta.url), "utf8");
  const num = (re: RegExp) => Number(re.exec(sol)?.[1]?.replace(/_/g, ""));
  assert.equal(num(/FEE_BPS\s*=\s*([\d_]+);/), FEE_BPS);
  assert.equal(num(/BASE_CHAIN_ID\s*=\s*([\d_]+);/), BASE_CHAIN_ID);
  assert.equal(/USDC_BASE\s*=\s*(0x[0-9a-fA-F]{40});/.exec(sol)?.[1], USDC_BASE);
  const installers = readFileSync(new URL("../script/Instaladores.sol", import.meta.url), "utf8");
  const body = installers.split(/^contract /m).find((c) => c.startsWith("InstaladorAleph ")) ?? "";
  const stakes = [...body.matchAll(/setAllowedStake\(([\d_]+), true\)/g)].map(
    (m) => Number(m[1].replace(/_/g, "")) / 1_000_000,
  );
  assert.deepEqual(stakes, ESCROW_ALEPH.stakes);
  assert.match(sol, new RegExp(`contract ${ESCROW_ALEPH.script} is Script`));
});

test("el dominio que se espera es el que firma el árbitro", () => {
  const d = alephDomain();
  assert.equal(ESCROW_ALEPH.eip712Name, d.name);
  assert.equal("2", d.version);
});

test("cada contrato tiene su lanzador", () => {
  for (const spec of [ESCROW_1V1, ESCROW_ALEPH])
    assert.ok(existsSync(new URL(`../${spec.launcher}`, import.meta.url)), spec.launcher);
});
