// Deploy de Escrow1v1 a Base MAINNET (W7 de docs/MAINNET.md; pre-auditoría
// DEP-1 a DEP-6). Lo corre `deploy-base-mainnet.sh`, que carga `.env.mainnet`:
//
//   bash packages/contracts/deploy-base-mainnet.sh              # = desplegar
//   bash packages/contracts/deploy-base-mainnet.sh chequeos     # solo los chequeos
//   bash packages/contracts/deploy-base-mainnet.sh verificar [dirección]
//   bash packages/contracts/deploy-base-mainnet.sh fuente <dirección>   # reintenta Basescan
//   bash packages/contracts/deploy-base-mainnet.sh hash         # para build-aprobada.json
//
// EscrowAleph (las mesas de plata de Aleph, C10) se despliega con este mismo
// instalador y los mismos comandos: `deploy-base-mainnet-aleph.sh`, que le pasa
// `--aleph`. Lo que cambia entre los dos contratos está en ESCROW_1V1 y
// ESCROW_ALEPH (la build aprobada, la mesa, el dominio y los pasos que siguen).
//
// Antes de firmar nada (chequeos): el código compilado es EXACTAMENTE el
// aprobado (build-aprobada.json: el hash del bytecode de creación, que cubre la
// fuente, las librerías, el compilador y su configuración), el árbol está limpio
// y el commit está en main, la red es Base mainnet con el USDC real, la Safe es
// una Safe, la llave del árbitro no tiene código, y alcanza el gas.
// La firma: UNA transacción, que crea el instalador (script/Instaladores.sol) y
// con él el escrow, sus mesas y el traspaso a la Safe. O queda todo o nada.
// Después de firmar (verificar): relee el contrato desplegado —el código contra
// el compilado, cada parámetro, las mesas, el dominio EIP-712 y el traspaso a la
// Safe— y comprueba que la fuente quedó verificada en Basescan.
//
// Las funciones puras (preflightChecks, deploymentChecks, ...) tienen sus tests
// en test/deploy-mainnet.test.ts; el camino con cadena lo ensaya
// check-mainnet-deploy.sh en una copia de Base.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  createPublicClient,
  encodeAbiParameters,
  formatEther,
  getContractAddress,
  http,
  isAddress,
  keccak256,
  parseAbi,
  zeroAddress,
  type Hex,
  type PublicClient,
} from "viem";

export const BASE_CHAIN_ID = 8453;
/** El USDC de Circle en Base. */
export const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
/** La comisión (15%) y las mesas: las de script/DeployMainnet.s.sol y las que
 *  muestra la web. test/deploy-mainnet.test.ts ata las tres. */
export const FEE_BPS = 1500;
export const STAKES_USDC = [1, 2, 5, 10];
/** La versión del dominio con el que firma el árbitro (apps/server/src/sign.ts),
 *  la misma en los dos contratos. */
const EIP712_VERSION = "2";

/** Lo que distingue a cada contrato que se despliega a mainnet. */
export interface ContractSpec {
  contract: "Escrow1v1" | "EscrowAleph";
  /** El nombre del dominio EIP-712: el de `escrowDomain`/`alephDomain`. */
  eip712Name: string;
  /** Mesas que habilita el script, en USDC. */
  stakes: number[];
  /** El script de Solidity, que se llama igual que su contrato. */
  script: string;
  /** El contrato que lo instala en una transacción (script/Instaladores.sol). */
  installer: "Instalador1v1" | "InstaladorAleph";
  launcher: string;
  /** La build que se puede desplegar. Sin ella, el instalador se niega. */
  approvedFile: string;
  /** Por qué puede faltar. */
  noBuild: string;
}

export const ESCROW_1V1: ContractSpec = {
  contract: "Escrow1v1",
  eip712Name: "Arcade1v1Escrow",
  stakes: STAKES_USDC,
  script: "DeployMainnet",
  installer: "Instalador1v1",
  launcher: "deploy-base-mainnet.sh",
  approvedFile: "build-aprobada.json",
  noBuild: "se completa cuando se cierra la auditoría",
};

export const ESCROW_ALEPH: ContractSpec = {
  contract: "EscrowAleph",
  eip712Name: "Arcade1v1EscrowAleph",
  stakes: [2],
  script: "DeployMainnetAleph",
  installer: "InstaladorAleph",
  launcher: "deploy-base-mainnet-aleph.sh",
  approvedFile: "build-aprobada-aleph.json",
  noBuild:
    "está vacía hasta que el dueño apruebe la build del contrato corregido (docs/auditorias/2026-12-21-revision-escrow-aleph.md)",
};

/** Qué contrato pide la línea de comandos: `--aleph` primero, o el del 1v1. */
export function contractFromArgs(argv: string[]): { spec: ContractSpec; args: string[] } {
  const [first, ...rest] = argv;
  if (first === "--aleph") return { spec: ESCROW_ALEPH, args: rest };
  if (first?.startsWith("--")) throw new Error(`no conozco "${first}": la única opción es --aleph`);
  return { spec: ESCROW_1V1, args: argv };
}

export type Status = "ok" | "fail" | "pending" | "skipped";
export interface Check {
  id: string;
  status: Status;
  msg: string;
}

/** Lo que identifica una build: el hash del bytecode de creación (cubre la
 *  fuente, las librerías, el compilador y sus opciones, porque la metadata va
 *  adentro) y, para explicar una diferencia, el código sin esa metadata, el
 *  compilador, sus opciones y el keccak256 de cada archivo fuente. */
export interface BuildInfo {
  creationCodeHash: string;
  codeWithoutMetadata: string;
  solc: string;
  settings: unknown;
  sources: Record<string, string>;
}

/** La build que se puede desplegar (build-aprobada.json). */
export interface ApprovedBuild extends BuildInfo {
  commit: string;
  forge: string;
  basis: string;
}

/** Las librerías exactas: las que clona CI (.github/workflows/ci.yml) y pide
 *  AUDIT.md §7. Un test las ata a CI. */
export const LIBS = [
  { dir: "lib/forge-std", repo: "https://github.com/foundry-rs/forge-std", tag: "v1.16.1" },
  {
    dir: "lib/openzeppelin-contracts",
    repo: "https://github.com/OpenZeppelin/openzeppelin-contracts",
    tag: "v5.6.1",
  },
];

/** JSON con las claves ordenadas: dos configuraciones iguales dan el mismo texto. */
const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b)))
      : x,
  );

/** Por qué la build compilada no es la aprobada, y qué hacer. */
export function explainBuildMismatch(
  local: BuildInfo,
  approved: ApprovedBuild,
  forgeVersion: string | null,
): string {
  const files = [...new Set([...Object.keys(local.sources), ...Object.keys(approved.sources)])];
  const differ = files.filter((f) => local.sources[f] !== approved.sources[f]).sort();
  const own = differ.filter((f) => !f.startsWith("lib/"));
  const libs = differ.filter((f) => f.startsWith("lib/"));
  if (own.length) return `el contrato no es el aprobado: cambió ${own.join(", ")}`;
  if (libs.length) {
    const sameCode = same(local.codeWithoutMetadata, approved.codeWithoutMetadata)
      ? " (el código que se ejecuta es el mismo, pero la build aprobada exige los archivos exactos)"
      : "";
    const list =
      libs.slice(0, 3).join(", ") + (libs.length > 3 ? `, y ${libs.length - 3} más` : "");
    const reinstall = [
      `rm -rf ${LIBS.map((l) => l.dir).join(" ")}`,
      ...LIBS.map((l) => `git clone --depth 1 --branch ${l.tag} ${l.repo} ${l.dir}`),
    ].join(" && ");
    return (
      `las librerías no son las aprobadas: ${list}${sameCode}. ` +
      `Reinstalalas exactas, desde packages/contracts: ${reinstall}`
    );
  }
  if (local.solc !== approved.solc || canonical(local.settings) !== canonical(approved.settings)) {
    return `la configuración del compilador no es la aprobada (solc ${local.solc}; mirá foundry.toml)`;
  }
  if (forgeVersion !== approved.forge) {
    return (
      `misma fuente y configuración, pero compilaste con forge ${forgeVersion ?? "?"} y la aprobada ` +
      `con ${approved.forge}: instalá esa versión (foundryup --install v${approved.forge}) y probá de nuevo`
    );
  }
  return "misma fuente, configuración y forge, pero otro bytecode: no despliegues y avisá";
}

export interface PreflightFacts {
  env: Record<string, string | undefined>;
  forgeVersion: string | null;
  /** `headInMain` null: no se pudo traer origin/main. */
  git: { dirty: string[]; headInMain: boolean | null };
  build: BuildInfo | { error: string };
  approved: ApprovedBuild | null;
  /** ¿El instalador compilado lleva adentro, entero, el código de creación del
   *  escrow compilado? null: no compiló. */
  installerCarries: boolean | null;
  /** null: el nodo no contestó (o faltan direcciones para preguntar). */
  chainId: number | null;
  usdcHasCode: boolean | null;
  safe: { hasCode: boolean; threshold: number | null; owners: string[] } | null;
  accounts: { deployerIsContract: boolean; arbiterHasCode: boolean } | null;
  balance: { wei: bigint; requiredWei: bigint } | null;
}

const same = (a: string | undefined, b: string | undefined) =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase();
const ok = (id: string, msg: string): Check => ({ id, status: "ok", msg });
const fail = (id: string, msg: string): Check => ({ id, status: "fail", msg });
const skipped = (id: string, msg: string): Check => ({ id, status: "skipped", msg });

/** ¿Es el código de un contrato? Una delegación EIP-7702 (la "smart account" de
 *  MetaMask: 0xef0100 y una dirección) no lo es: la cuenta sigue firmando con su
 *  llave, y en el deploy no manda sobre nada. */
export function isContractCode(code: string | undefined): boolean {
  if (!code || code === "0x") return false;
  return !/^0xef0100[0-9a-f]{40}$/i.test(code);
}

/** Las cuatro direcciones que pide el deploy. */
const ADDRESS_VARS = ["DEPLOYER_ADDRESS", "ARBITER_ADDRESS", "PLATFORM_WALLET", "SAFE_ADDRESS"];

function envProblems(env: Record<string, string | undefined>): string[] {
  const p: string[] = [];
  for (const v of ADDRESS_VARS) {
    const val = env[v];
    if (!val) p.push(`falta ${v}`);
    else if (!isAddress(val, { strict: false })) p.push(`${v} no es una dirección ("${val}")`);
  }
  const { DEPLOYER_ADDRESS: dep, ARBITER_ADDRESS: arb, PLATFORM_WALLET: plat } = env;
  // El árbitro firma desde un servidor: su llave no puede ser la cuenta que
  // despliega (la de MetaMask), ni la
  // Safe, ni la que junta la comisión.
  if (same(arb, dep)) p.push("ARBITER_ADDRESS es la cuenta de MetaMask que despliega");
  if (same(arb, env.SAFE_ADDRESS)) p.push("ARBITER_ADDRESS es la Safe");
  if (same(arb, plat)) p.push("ARBITER_ADDRESS es la wallet de la comisión");
  // Lo que llegara ahí no se recupera. Los dos contratos lo rechazan en su
  // constructor ("bad wallet"); acá se avisa antes de pedir ninguna firma.
  if (same(plat, USDC_BASE)) p.push("PLATFORM_WALLET es el contrato del USDC, no una wallet");
  // Variables de la versión anterior del deploy: el script ya no las lee, y un
  // valor distinto del fijo pasaría sin que nadie se entere.
  if (env.OWNER_ADDRESS) {
    p.push(
      "OWNER_ADDRESS ya no se usa: la cuenta de MetaMask que firma va en DEPLOYER_ADDRESS y la dueña final es SAFE_ADDRESS",
    );
  }
  if (env.USDC_ADDRESS && !same(env.USDC_ADDRESS, USDC_BASE)) {
    p.push(
      `USDC_ADDRESS=${env.USDC_ADDRESS}, pero el deploy usa siempre el USDC real (${USDC_BASE})`,
    );
  }
  if (env.FEE_BPS && Number(env.FEE_BPS) !== FEE_BPS) {
    p.push(
      `FEE_BPS=${env.FEE_BPS}, pero la comisión está fija en ${FEE_BPS} (la que muestra la web)`,
    );
  }
  return p;
}

/** Los chequeos de antes de firmar. Cualquier "fail" frena el deploy. */
export function preflightChecks(f: PreflightFacts, spec: ContractSpec = ESCROW_1V1): Check[] {
  const checks: Check[] = [];
  const envP = envProblems(f.env);
  checks.push(
    envP.length ? fail("env", envP.join("; ")) : ok("env", "variables completas y bien formadas"),
  );
  checks.push(
    f.env.ETHERSCAN_API_KEY
      ? ok("basescan", "hay clave para verificar la fuente (ETHERSCAN_API_KEY)")
      : fail("basescan", "falta ETHERSCAN_API_KEY: sin ella la fuente no se verifica en Basescan"),
  );

  if (f.git.dirty.length) {
    const list = f.git.dirty.slice(0, 5).join(", ") + (f.git.dirty.length > 5 ? ", …" : "");
    checks.push(fail("git", `hay cambios sin commitear en packages/contracts: ${list}`));
  } else if (f.git.headInMain === null) {
    checks.push(fail("git", "no se pudo traer origin/main para comparar (git fetch)"));
  } else if (!f.git.headInMain) {
    checks.push(
      fail("git", "este commit no está en origin/main: se despliega solo lo que entró a main"),
    );
  } else {
    checks.push(ok("git", "árbol limpio y commit en main"));
  }

  if (!f.approved) {
    checks.push(
      fail(
        "build",
        `no hay build aprobada: packages/contracts/${spec.approvedFile} ${spec.noBuild}`,
      ),
    );
  } else if ("error" in f.build) {
    checks.push(fail("build", `no compiló: ${f.build.error}`));
  } else if (!same(f.build.creationCodeHash, f.approved.creationCodeHash)) {
    const why = explainBuildMismatch(f.build, f.approved, f.forgeVersion);
    checks.push(fail("build", `el código compilado no es el aprobado: ${why}`));
  } else {
    checks.push(
      ok("build", `el código es el aprobado (commit ${f.approved.commit}; ${f.approved.basis})`),
    );
  }

  if (f.installerCarries === null) {
    checks.push(skipped("instalador", "sin compilar"));
  } else if (!f.installerCarries) {
    checks.push(
      fail("instalador", `${spec.installer} no lleva adentro el ${spec.contract} compilado`),
    );
  } else {
    checks.push(
      ok("instalador", `${spec.installer} instala exactamente ese ${spec.contract}, en una firma`),
    );
  }

  if (f.chainId === null) {
    checks.push(fail("red", "no se pudo leer la red (BASE_MAINNET_RPC_URL)"));
  } else if (f.chainId !== BASE_CHAIN_ID) {
    checks.push(
      fail("red", `el nodo está en la red ${f.chainId}, no en Base mainnet (${BASE_CHAIN_ID})`),
    );
  } else {
    checks.push(ok("red", `Base mainnet (${BASE_CHAIN_ID})`));
  }

  if (f.usdcHasCode === null) checks.push(skipped("usdc", "sin red"));
  else if (!f.usdcHasCode) checks.push(fail("usdc", `no hay contrato en ${USDC_BASE}`));
  else checks.push(ok("usdc", `el USDC de Circle (${USDC_BASE})`));

  if (!f.safe) {
    checks.push(skipped("safe", "sin red o sin SAFE_ADDRESS"));
  } else if (!f.safe.hasCode) {
    checks.push(
      fail("safe", "SAFE_ADDRESS no es un contrato: tiene que ser la dirección de la Safe"),
    );
  } else if (f.safe.threshold === null || f.safe.threshold < 1) {
    checks.push(fail("safe", "SAFE_ADDRESS no contesta como una Safe (getThreshold)"));
  } else {
    const single =
      f.safe.threshold === 1 ? " (con una sola firma no protege más que una wallet común)" : "";
    checks.push(
      ok(
        "safe",
        `Safe que pide ${f.safe.threshold} de ${f.safe.owners.length} firmas${single}: ${f.safe.owners.join(", ")}`,
      ),
    );
  }

  if (!f.accounts) {
    checks.push(skipped("cuentas", "sin red o sin direcciones"));
  } else {
    const p: string[] = [];
    if (f.accounts.deployerIsContract)
      p.push("DEPLOYER_ADDRESS es un contrato: tiene que ser la cuenta de MetaMask que firma");
    // Una cuenta con código (también una delegación EIP-7702) la puede mover un
    // contrato además de su llave, y el árbitro firma los pagos.
    if (f.accounts.arbiterHasCode)
      p.push("ARBITER_ADDRESS tiene código: tiene que ser una llave común");
    checks.push(
      p.length
        ? fail("cuentas", p.join("; "))
        : ok("cuentas", "firma una cuenta, y el árbitro es una llave común"),
    );
  }

  if (!f.balance) {
    checks.push(skipped("saldo", "sin red o sin DEPLOYER_ADDRESS"));
  } else if (f.balance.wei < f.balance.requiredWei) {
    checks.push(
      fail(
        "saldo",
        `la cuenta de MetaMask tiene ${formatEther(f.balance.wei)} ETH y el deploy pide al menos ${formatEther(f.balance.requiredWei)}`,
      ),
    );
  } else {
    checks.push(
      ok("saldo", `${formatEther(f.balance.wei)} ETH en la cuenta de MetaMask (alcanza)`),
    );
  }
  return checks;
}

/** Saldo pedido para el gas: tres veces lo que costarían 4 M de gas (el deploy
 *  gasta menos: ~2,7 M el del 1v1 y ~3,3 M el de Aleph), con un piso de 0,003 ETH por la
 *  parte de la tarifa que Base paga en L1. */
export function requiredBalanceWei(gasPriceWei: bigint): bigint {
  const floor = 3n * 10n ** 15n;
  const estimate = gasPriceWei * 4_000_000n * 3n;
  return estimate > floor ? estimate : floor;
}

/** Saldo pedido para la prueba en Sepolia: diez veces lo que costarían 4 M de
 *  gas (el deploy gasta ~2,7 M). Sin piso: es ETH de faucet, que
 *  se consigue de a poco. */
export function requiredTestBalanceWei(gasPriceWei: bigint): bigint {
  return gasPriceWei * 4_000_000n * 10n;
}

export interface DeployExpect {
  escrow: string;
  arbiter: string;
  platform: string;
  safe: string;
}

export interface DeployFacts {
  chainId: number;
  code: { matches: boolean; detail?: string };
  reads:
    | {
        usdc: string;
        arbiter: string;
        platformWallet: string;
        feeBps: number;
        /** De las mesas del contrato (`ContractSpec.stakes`), las que permite. */
        allowedStakes: number[];
        owner: string;
        /** ¿`owner` es el instalador que creó este escrow, con su código? */
        ownerIsInstaller: boolean;
        pendingOwner: string;
        domain: { name: string; version: string; chainId: number; verifyingContract: string };
      }
    | { error: string };
  /** null: sin ETHERSCAN_API_KEY no se preguntó. */
  basescan: { verified: boolean; compiler: string } | { error: string } | null;
  /** ¿El compilado contra el que se comparó es la build aprobada? null: todavía
   *  no hay build aprobada. */
  buildApproved: boolean | null;
}

/** La relectura del contrato desplegado. */
export function deploymentChecks(
  e: DeployExpect,
  f: DeployFacts,
  spec: ContractSpec = ESCROW_1V1,
): Check[] {
  const checks: Check[] = [];
  checks.push(
    f.chainId === BASE_CHAIN_ID
      ? ok("red", `Base mainnet (${BASE_CHAIN_ID})`)
      : fail("red", `la red es ${f.chainId}, no Base mainnet`),
  );
  checks.push(
    f.code.matches
      ? ok("codigo", "el código desplegado es el compilado (salvo los inmutables, releídos abajo)")
      : fail(
          "codigo",
          `el código desplegado NO es el compilado${f.code.detail ? `: ${f.code.detail}` : ""}`,
        ),
  );

  if (f.buildApproved === null) {
    checks.push(
      skipped("build", `todavía no hay build aprobada para comparar (${spec.approvedFile})`),
    );
  } else if (f.buildApproved) {
    checks.push(ok("build", `y el compilado es la build aprobada (${spec.approvedFile})`));
  } else {
    checks.push(
      fail(
        "build",
        `el compilado contra el que se comparó NO es la build aprobada (${spec.approvedFile})`,
      ),
    );
  }
  if ("error" in f.reads) {
    checks.push(fail("lecturas", `no se pudo leer el contrato: ${f.reads.error}`));
  } else {
    const r = f.reads;
    const eq = (id: string, label: string, got: string, want: string) =>
      checks.push(
        same(got, want)
          ? ok(id, `${label}: ${want}`)
          : fail(id, `${label} es ${got}, se esperaba ${want}`),
      );
    eq("usdc", "USDC", r.usdc, USDC_BASE);
    eq("arbitro", "árbitro", r.arbiter, e.arbiter);
    if (same(r.platformWallet, USDC_BASE) || same(r.platformWallet, e.escrow)) {
      checks.push(
        fail(
          "plataforma",
          `la wallet de la comisión es ${same(r.platformWallet, e.escrow) ? "el propio escrow" : "el USDC"}: lo que cobre no se recupera`,
        ),
      );
    } else {
      eq("plataforma", "wallet de la comisión", r.platformWallet, e.platform);
    }
    checks.push(
      r.feeBps === FEE_BPS
        ? ok("comision", `comisión ${FEE_BPS} bps (15%)`)
        : fail("comision", `comisión ${r.feeBps} bps, se esperaba ${FEE_BPS}`),
    );
    const stakesOk =
      r.allowedStakes.length === spec.stakes.length &&
      spec.stakes.every((s) => r.allowedStakes.includes(s));
    checks.push(
      stakesOk
        ? ok("mesas", `mesas habilitadas: ${spec.stakes.join(", ")} USDC`)
        : fail(
            "mesas",
            `mesas habilitadas: ${r.allowedStakes.join(", ") || "ninguna"}; se esperaban ${spec.stakes.join(", ")}`,
          ),
    );
    const d = r.domain;
    checks.push(
      d.name === spec.eip712Name &&
        d.version === EIP712_VERSION &&
        d.chainId === BASE_CHAIN_ID &&
        same(d.verifyingContract, e.escrow)
        ? ok(
            "dominio",
            `dominio EIP-712 ("${d.name}", "${d.version}", ${d.chainId}): el que firma el árbitro`,
          )
        : fail(
            "dominio",
            `dominio EIP-712 ("${d.name}", "${d.version}", ${d.chainId}, ${d.verifyingContract}) no es el del árbitro`,
          ),
    );
    if (same(r.owner, e.safe) && same(r.pendingOwner, zeroAddress)) {
      checks.push(ok("duenio", `la dueña es la Safe (${e.safe})`));
    } else if (r.ownerIsInstaller && same(r.pendingOwner, e.safe)) {
      checks.push({
        id: "duenio",
        status: "pending",
        msg: `falta que la Safe acepte: hasta que firme acceptOwnership() en ${e.escrow}, el dueño es el instalador (${r.owner}), que no puede cambiar nada`,
      });
    } else {
      checks.push(
        fail(
          "duenio",
          `dueña ${r.owner}, pendiente ${r.pendingOwner}: no es el traspaso a la Safe (${e.safe})`,
        ),
      );
    }
  }

  if (f.basescan === null) {
    checks.push(skipped("basescan", "sin ETHERSCAN_API_KEY no se comprobó"));
  } else if ("error" in f.basescan) {
    checks.push(skipped("basescan", `no se pudo consultar Basescan: ${f.basescan.error}`));
  } else if (f.basescan.verified) {
    checks.push(ok("basescan", `fuente verificada en Basescan (${f.basescan.compiler})`));
  } else {
    checks.push(
      fail(
        "basescan",
        `la fuente no está verificada en Basescan: reintentalo con \`${spec.launcher} fuente <dirección>\``,
      ),
    );
  }
  return checks;
}

type ImmutableRefs = Record<string, { start: number; length: number }[]>;

/** ¿El código desplegado es el compilado? Los inmutables (el USDC, el dominio
 *  EIP-712 en caché) los escribe el constructor: se comparan aparte, releídos. */
export function runtimeCodeMatches(
  onchain: string,
  compiled: string,
  refs: ImmutableRefs,
): boolean {
  const a = onchain.toLowerCase().replace(/^0x/, "");
  const b = compiled.toLowerCase().replace(/^0x/, "");
  if (!a || a.length !== b.length) return false;
  const mask = (s: string) => {
    const chars = s.split("");
    for (const list of Object.values(refs)) {
      for (const { start, length } of list) {
        for (let i = start * 2; i < (start + length) * 2; i++) chars[i] = "0";
      }
    }
    return chars.join("");
  };
  return mask(a) === mask(b);
}

/** Lo que dejó un `forge script --broadcast` del instalador. */
export interface Install {
  installer: string;
  escrow: string;
  /** null: forge anotó la transacción pero no llegó a mandarla. */
  txHash: string | null;
  reverted: boolean;
}

/** El escrow que crea un instalador: su primera creación (nonce 1). */
const escrowOf = (installer: string) =>
  getContractAddress({ from: installer as Hex, nonce: 1n }) as string;

/** El deploy en el registro de forge. OJO: forge anota la dirección al simular,
 *  antes de mandar nada; si el contrato existe lo dice la cadena (sendOutcome). */
export function installFromBroadcast(
  run: unknown,
  spec: ContractSpec = ESCROW_1V1,
): Install | null {
  const { transactions = [], receipts = [] } = (run ?? {}) as {
    transactions?: {
      hash?: string | null;
      transactionType?: string;
      contractName?: string;
      contractAddress?: string;
    }[];
    receipts?: { transactionHash?: string; status?: string; contractAddress?: string | null }[];
  };
  const tx = transactions.find(
    (t) => t.transactionType === "CREATE" && t.contractName === spec.installer && t.contractAddress,
  );
  if (!tx) return null;
  const receipt = receipts.find((x) => same(x.transactionHash, tx.hash ?? undefined));
  const installer = receipt?.contractAddress ?? tx.contractAddress!;
  return {
    installer,
    escrow: escrowOf(installer),
    txHash: tx.hash ?? null,
    reverted: receipt?.status === "0x0",
  };
}

/** Qué pasó con la transacción, según el registro de forge y si hay código en
 *  la dirección del escrow. */
export function sendOutcome(
  install: Install | null,
  hasCodeOnChain: boolean,
): { landed: boolean; msg: string } {
  if (install && hasCodeOnChain) return { landed: true, msg: `desplegado: ${install.escrow}` };
  if (!install || !install.txHash) {
    return {
      landed: false,
      msg:
        "no se mandó ninguna transacción que forge haya registrado. Mirá en la actividad de MetaMask " +
        "que no haya quedado una a medias; si no hay nada, no se gastó nada y podés volver a correrlo",
    };
  }
  if (install.reverted) {
    return {
      landed: false,
      msg: `la transacción ${install.txHash} falló en la red: no quedó ningún contrato`,
    };
  }
  return {
    landed: false,
    msg:
      `la transacción ${install.txHash} se mandó, pero el contrato todavía no figura: no lo corras de nuevo. ` +
      `Mirala en el explorador y, cuando se confirme, releé el contrato ${install.escrow}`,
  };
}

/** La respuesta de `getsourcecode` de la API de Etherscan v2 (Basescan). */
export function basescanStatus(resp: unknown): { verified: boolean; compiler: string } {
  const r = (resp as { result?: { SourceCode?: string; CompilerVersion?: string }[] })?.result?.[0];
  return { verified: !!r?.SourceCode, compiler: r?.CompilerVersion ?? "" };
}

// ---- Lo que habla con git, forge y la cadena ----------------------------------

const DIR = dirname(fileURLToPath(import.meta.url));
const TOOL_ENV = { ...process.env, PATH: `${homedir()}/.foundry/bin:${process.env.PATH ?? ""}` };

/** `--browser` abre solo el navegador por defecto. Con NO_ABRIR_NAVEGADOR=1 no
 *  lo abre: la página queda en http://127.0.0.1:9545 para abrirla en el que
 *  tenga MetaMask. */
const browserFlags = () =>
  process.env.NO_ABRIR_NAVEGADOR === "1" ? ["--browser", "--browser-disable-open"] : ["--browser"];

/** Los pasos en la página de firma de forge, para la red `network`. */
const signingSteps = (network: string, chainId: number) => `
    Se abre una página en el navegador: http://127.0.0.1:9545 (abrila en Chrome,
    donde está la extensión de MetaMask; hay unos 5 minutos para conectar).
     1. En MetaMask, elegí la red ${network} ANTES de conectar.
     2. En la página: MetaMask → Connect Wallet → Confirm Connection. El recuadro
        "Connected" tiene que decir tu cuenta y ${network} (${chainId}). Si dice otra
        red, tocá Disconnect y volvé al paso 1.
     3. Sign & Send, y confirmá en MetaMask. Es UNA sola firma: crea el contrato
        con todo configurado, o no crea nada.
    En "Network fee" tiene que haber un monto en ETH: si dice "Paid by MetaMask",
    tocalo y elegí ETH. No cierres la pestaña ni la terminal hasta que termine.
`;

const rpcUrl = () => process.env.BASE_MAINNET_RPC_URL || "https://mainnet.base.org";
const client = () => createPublicClient({ transport: http(rpcUrl()) });

function run(cmd: string, args: string[]): string {
  return execFileSync(cmd, args, {
    cwd: DIR,
    env: TOOL_ENV,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function forgeVersion(): string | null {
  try {
    return /(\d+\.\d+\.\d+)/.exec(run("forge", ["--version"]))?.[1] ?? null;
  } catch {
    return null;
  }
}

interface Artifact {
  bytecode: { object: Hex };
  deployedBytecode: { object: Hex; immutableReferences?: ImmutableRefs };
  metadata?: {
    compiler: { version: string };
    settings: unknown;
    sources: Record<string, { keccak256: string }>;
  };
}

/** El código de creación sin la metadata que solc le pega al final (CBOR; sus
 *  dos últimos bytes dicen cuánto mide). Dos builds con la misma fuente pueden
 *  diferir solo ahí si cambia algo de la metadata y no el código. */
export function withoutMetadata(code: Hex): Hex {
  const hex = code.replace(/^0x/, "");
  const cborBytes = parseInt(hex.slice(-4), 16) + 2;
  return `0x${hex.slice(0, hex.length - cborBytes * 2)}`;
}

/** Compila (sin los tests) y devuelve el artefacto del contrato. */
function build(spec: ContractSpec): Artifact {
  run("forge", ["build", "--skip", "test"]);
  const file = join(DIR, `out/${spec.contract}.sol/${spec.contract}.json`);
  return JSON.parse(readFileSync(file, "utf8")) as Artifact;
}

/** El instalador del contrato, ya compilado por `build`. */
function installerArtifact(spec: ContractSpec): Artifact {
  const file = join(DIR, `out/Instaladores.sol/${spec.installer}.json`);
  return JSON.parse(readFileSync(file, "utf8")) as Artifact;
}

function buildInfo(a: Artifact): BuildInfo {
  if (!a.metadata) throw new Error("el artefacto del contrato no trae la metadata");
  return {
    creationCodeHash: keccak256(a.bytecode.object),
    codeWithoutMetadata: keccak256(withoutMetadata(a.bytecode.object)),
    solc: a.metadata.compiler.version,
    settings: a.metadata.settings,
    sources: Object.fromEntries(
      Object.entries(a.metadata.sources).map(([file, s]) => [file, s.keccak256]),
    ),
  };
}

function gitFacts(): PreflightFacts["git"] {
  const dirty = run("git", ["status", "--porcelain", "--", "."])
    .split("\n")
    .filter(Boolean)
    .map((l) => l.slice(3));
  let headInMain: boolean | null;
  try {
    run("git", ["fetch", "--quiet", "origin", "main"]);
    const r = spawnSync("git", ["merge-base", "--is-ancestor", "HEAD", "origin/main"], {
      cwd: DIR,
    });
    headInMain = r.status === 0 ? true : r.status === 1 ? false : null;
  } catch {
    headInMain = null;
  }
  return { dirty, headInMain };
}

export function readApproved(spec: ContractSpec): ApprovedBuild | null {
  const j = JSON.parse(readFileSync(join(DIR, spec.approvedFile), "utf8")) as {
    aprobada?: ApprovedBuild | null;
  };
  const a = j.aprobada ?? null;
  const fields = ["commit", "forge", "basis", "creationCodeHash", "codeWithoutMetadata", "solc"];
  if (a && (fields.some((k) => !(a as unknown as Record<string, unknown>)[k]) || !a.sources)) {
    throw new Error(
      `${spec.approvedFile} incompleto: van ${fields.join(", ")}, settings y sources (los da "hash")`,
    );
  }
  return a;
}

type CodeReader = { getCode: PublicClient["getCode"] };

const hasCode = async (address: string, c: CodeReader = client()) => {
  const code = await c.getCode({ address: address as Hex });
  return !!code && code !== "0x";
};

const isContract = async (address: string, c: CodeReader = client()) =>
  isContractCode(await c.getCode({ address: address as Hex }));

/** ¿Está el contrato? Un nodo público puede ir unos bloques atrás del que tomó
 *  la transacción, o fallar justo ahí: se insiste un rato antes de decir que no. */
async function waitForCode(address: string, c: CodeReader = client()): Promise<boolean> {
  for (let i = 0; ; i++) {
    if (await hasCode(address, c).catch(() => false)) return true;
    if (i === 10) return false;
    await new Promise((done) => setTimeout(done, 3_000));
  }
}

const safeAbi = [
  {
    type: "function",
    name: "getThreshold",
    inputs: [],
    outputs: [{ type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getOwners",
    inputs: [],
    outputs: [{ type: "address[]" }],
    stateMutability: "view",
  },
] as const;

async function chainFacts(env: Record<string, string | undefined>) {
  const c = client();
  const valid = (v: string) => !!env[v] && isAddress(env[v]!, { strict: false });
  let chainId: number | null = null;
  try {
    chainId = await c.getChainId();
  } catch {
    return { chainId, usdcHasCode: null, safe: null, accounts: null, balance: null };
  }
  const usdcHasCode = await hasCode(USDC_BASE);
  let safe: PreflightFacts["safe"] = null;
  if (valid("SAFE_ADDRESS")) {
    const address = env.SAFE_ADDRESS as Hex;
    const code = await hasCode(address);
    let threshold: number | null = null;
    let owners: string[] = [];
    if (code) {
      try {
        threshold = Number(
          await c.readContract({ address, abi: safeAbi, functionName: "getThreshold" }),
        );
        owners = [...(await c.readContract({ address, abi: safeAbi, functionName: "getOwners" }))];
      } catch {
        threshold = null;
      }
    }
    safe = { hasCode: code, threshold, owners };
  }
  const accounts =
    valid("DEPLOYER_ADDRESS") && valid("ARBITER_ADDRESS")
      ? {
          deployerIsContract: await isContract(env.DEPLOYER_ADDRESS!),
          arbiterHasCode: await hasCode(env.ARBITER_ADDRESS!),
        }
      : null;
  const balance = valid("DEPLOYER_ADDRESS")
    ? {
        wei: await c.getBalance({ address: env.DEPLOYER_ADDRESS as Hex }),
        requiredWei: requiredBalanceWei(await c.getGasPrice()),
      }
    : null;
  return { chainId, usdcHasCode, safe, accounts, balance };
}

async function gatherPreflight(spec: ContractSpec): Promise<PreflightFacts> {
  const env = process.env;
  let buildFacts: PreflightFacts["build"];
  let installerCarries: boolean | null = null;
  try {
    const artifact = build(spec);
    buildFacts = buildInfo(artifact);
    installerCarries = installerArtifact(spec).bytecode.object.includes(
      artifact.bytecode.object.slice(2),
    );
  } catch (e) {
    buildFacts = { error: (e as Error).message.split("\n")[0] };
  }
  return {
    env,
    forgeVersion: forgeVersion(),
    git: gitFacts(),
    build: buildFacts,
    approved: readApproved(spec),
    installerCarries,
    ...(await chainFacts(env)),
  };
}

const escrowAbi = [
  {
    type: "function",
    name: "usdc",
    inputs: [],
    outputs: [{ type: "address" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "arbiter",
    inputs: [],
    outputs: [{ type: "address" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "platformWallet",
    inputs: [],
    outputs: [{ type: "address" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "feeBps",
    inputs: [],
    outputs: [{ type: "uint16" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "owner",
    inputs: [],
    outputs: [{ type: "address" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "pendingOwner",
    inputs: [],
    outputs: [{ type: "address" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "allowedStake",
    inputs: [{ type: "uint256" }],
    outputs: [{ type: "bool" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "eip712Domain",
    inputs: [],
    outputs: [
      { type: "bytes1" },
      { type: "string" },
      { type: "string" },
      { type: "uint256" },
      { type: "address" },
      { type: "bytes32" },
      { type: "uint256[]" },
    ],
    stateMutability: "view",
  },
] as const;

async function gatherDeployment(escrow: Hex, spec: ContractSpec): Promise<DeployFacts> {
  const c = client();
  const artifact = build(spec);
  const onchain = (await c.getCode({ address: escrow })) ?? "0x";
  const code =
    onchain === "0x"
      ? { matches: false, detail: "no hay código en esa dirección" }
      : {
          matches: runtimeCodeMatches(
            onchain,
            artifact.deployedBytecode.object,
            artifact.deployedBytecode.immutableReferences ?? {},
          ),
        };
  let reads: DeployFacts["reads"];
  try {
    const read = <
      F extends "usdc" | "arbiter" | "platformWallet" | "feeBps" | "owner" | "pendingOwner",
    >(
      functionName: F,
    ) => c.readContract({ address: escrow, abi: escrowAbi, functionName });
    const allowed = await Promise.all(
      spec.stakes.map((s) =>
        c.readContract({
          address: escrow,
          abi: escrowAbi,
          functionName: "allowedStake",
          args: [BigInt(s * 1_000_000)],
        }),
      ),
    );
    const [, name, version, chainId, verifyingContract] = await c.readContract({
      address: escrow,
      abi: escrowAbi,
      functionName: "eip712Domain",
    });
    const owner = await read("owner");
    const installer = installerArtifact(spec);
    const ownerIsInstaller =
      same(escrowOf(owner), escrow) &&
      runtimeCodeMatches(
        (await c.getCode({ address: owner })) ?? "0x",
        installer.deployedBytecode.object,
        installer.deployedBytecode.immutableReferences ?? {},
      );
    reads = {
      usdc: await read("usdc"),
      arbiter: await read("arbiter"),
      platformWallet: await read("platformWallet"),
      feeBps: Number(await read("feeBps")),
      allowedStakes: spec.stakes.filter((_, i) => allowed[i]),
      owner,
      ownerIsInstaller,
      pendingOwner: await read("pendingOwner"),
      domain: { name, version, chainId: Number(chainId), verifyingContract },
    };
  } catch (e) {
    reads = { error: (e as Error).message.split("\n")[0] };
  }
  let basescan: DeployFacts["basescan"] = null;
  const key = process.env.ETHERSCAN_API_KEY;
  if (key) {
    try {
      const url =
        `https://api.etherscan.io/v2/api?chainid=${BASE_CHAIN_ID}&module=contract` +
        `&action=getsourcecode&address=${escrow}&apikey=${key}`;
      basescan = basescanStatus(await (await fetch(url)).json());
    } catch (e) {
      basescan = { error: (e as Error).message };
    }
  }
  const approved = readApproved(spec);
  const buildApproved = approved
    ? same(keccak256(artifact.bytecode.object), approved.creationCodeHash)
    : null;
  return { chainId: await c.getChainId(), code, reads, basescan, buildApproved };
}

const ICON: Record<Status, string> = { ok: "✓", fail: "✗", pending: "⏳", skipped: "–" };
const print = (checks: Check[]) => {
  for (const c of checks) console.log(`${ICON[c.status]} [${c.id}] ${c.msg}`);
};
const anyFail = (checks: Check[]) => checks.some((c) => c.status === "fail");

/** El último deploy que registró forge. `notBefore` (epoch ms): si el registro es
 *  anterior, es de otro intento (forge falló antes de mandar nada) y no cuenta. */
export function lastInstall({
  spec = ESCROW_1V1,
  notBefore,
  script = spec.script,
  chainId = BASE_CHAIN_ID,
}: {
  spec?: ContractSpec;
  notBefore?: number;
  script?: string;
  chainId?: number;
} = {}): Install | null {
  const dir = process.env.FOUNDRY_BROADCAST || join(DIR, "broadcast");
  const file = join(dir, `${script}.s.sol`, String(chainId), "run-latest.json");
  if (!existsSync(file)) return null;
  if (notBefore !== undefined && statSync(file).mtimeMs < notBefore) return null;
  return installFromBroadcast(JSON.parse(readFileSync(file, "utf8")), spec);
}

function deployExpect(escrow: string): DeployExpect {
  const missing = ["ARBITER_ADDRESS", "PLATFORM_WALLET", "SAFE_ADDRESS"].filter(
    (v) => !process.env[v],
  );
  if (missing.length)
    throw new Error(`faltan ${missing.join(", ")} (las del .env.mainnet del deploy)`);
  return {
    escrow,
    arbiter: process.env.ARBITER_ADDRESS!,
    platform: process.env.PLATFORM_WALLET!,
    safe: process.env.SAFE_ADDRESS!,
  };
}

async function verify(spec: ContractSpec, escrowArg?: string): Promise<boolean> {
  const escrow = escrowArg ?? lastInstall({ spec })?.escrow;
  if (!escrow || !isAddress(escrow, { strict: false })) {
    throw new Error("¿qué contrato? pasá la dirección: verificar <dirección>");
  }
  console.log(`${spec.contract}: ${escrow}`);
  const facts = await gatherDeployment(escrow as Hex, spec);
  const checks = deploymentChecks(deployExpect(escrow), facts, spec);
  print(checks);
  return !anyFail(checks);
}

/** El instalador que creó `escrow`: el del registro de forge o, si la Safe
 *  todavía no aceptó, el dueño actual. */
async function installerOf(spec: ContractSpec, escrow: string): Promise<string> {
  const last = lastInstall({ spec });
  if (last && same(last.escrow, escrow)) return last.installer;
  const owner = await client().readContract({
    address: escrow as Hex,
    abi: escrowAbi,
    functionName: "owner",
  });
  if (same(escrowOf(owner), escrow)) return owner;
  throw new Error(
    `no sé qué instalador creó ${escrow}: corré "fuente" desde la máquina que hizo el deploy (usa packages/contracts/broadcast)`,
  );
}

/** Los del constructor, iguales en los dos contratos: el dueño inicial es el
 *  instalador. */
function constructorArgs(installer: string): Hex {
  const e = deployExpect(zeroAddress);
  return encodeAbiParameters(
    [
      { type: "address" },
      { type: "address" },
      { type: "address" },
      { type: "uint16" },
      { type: "address" },
    ],
    [USDC_BASE, e.arbiter as Hex, e.platform as Hex, FEE_BPS, installer as Hex],
  );
}

/** Verifica la fuente en Basescan (también la intenta `forge script --verify`). */
async function verifySource(spec: ContractSpec, escrow: string): Promise<boolean> {
  const installer = await installerOf(spec, escrow);
  const r = spawnSync(
    "forge",
    [
      "verify-contract",
      escrow,
      `src/${spec.contract}.sol:${spec.contract}`,
      "--chain",
      String(BASE_CHAIN_ID),
      "--etherscan-api-key",
      process.env.ETHERSCAN_API_KEY ?? "",
      "--constructor-args",
      constructorArgs(installer),
      "--watch",
    ],
    { cwd: DIR, env: TOOL_ENV, stdio: "inherit" },
  );
  return r.status === 0;
}

/** Lo que falta después de desplegar: la Safe acepta y el árbitro apunta al
 *  contrato. Las variables de cada contrato son otras: la dirección de Aleph en
 *  las del 1v1 (o al revés) cierra las mesas de plata del que quedó mal. */
export function nextSteps(spec: ContractSpec, escrow: string): string {
  const common = `
Próximos pasos:
 1. En la Safe (app.safe.global, red Base): Nueva transacción → Transaction Builder
    → dirección ${escrow} → método acceptOwnership() → firmala con las firmas que pida.
 2. Volvé a correr: bash packages/contracts/${spec.launcher} verificar ${escrow}
    (tiene que decir ✓ [duenio] la dueña es la Safe).`;
  if (spec.contract === "EscrowAleph") {
    return `${common}
 3. Árbitro (Render), las cinco juntas: ALEPH_CHAIN_ID=${BASE_CHAIN_ID}, ALEPH_ESCROW_ADDRESS=${escrow},
    ALEPH_RPC_URL=<tu nodo de Base mainnet>, ALEPH_STAKES=0,${spec.stakes.join(",")} y
    ALEPH_MAX_AT_STAKE_USDC=<el tope de USDC en juego; sin ella, 100>.
    Después: curl -s https://<árbitro>/health tiene que dar "aleph":{"escrow":"ok",...}.
 4. La web no cambia: lee la red y el contrato de cada sala.
 5. Anotá la dirección en docs/MAINNET.md.`;
  }
  return `${common}
 3. Árbitro (Render): CHAIN_ID=${BASE_CHAIN_ID}, ESCROW_ADDRESS=${escrow}, RPC_URL=<tu nodo de Base mainnet>.
    Después: curl -s https://<árbitro>/health tiene que dar "escrow":"ok".
 4. Web (Vercel): NEXT_PUBLIC_CHAIN_ID=${BASE_CHAIN_ID}, NEXT_PUBLIC_ESCROW_ADDRESS=${escrow},
    NEXT_PUBLIC_USDC_ADDRESS=${USDC_BASE}.
 5. Anotá la dirección en docs/MAINNET.md (y en el informe de la auditoría).`;
}

async function deploy(spec: ContractSpec): Promise<boolean> {
  const facts = await gatherPreflight(spec);
  const checks = preflightChecks(facts, spec);
  print(checks);
  if (anyFail(checks)) {
    console.log("\n❌ No se despliega: arreglá lo marcado con ✗ y volvé a correrlo.");
    return false;
  }
  const env = process.env;
  console.log(`
⚠️  ESTÁS POR DESPLEGAR EN BASE MAINNET — ESTO MANEJA DINERO REAL.
    Contrato                                 : ${spec.contract}
    Firma (no queda con ningún poder)        : ${env.DEPLOYER_ADDRESS}  ← tu MetaMask
    Dueña final (Safe)                       : ${env.SAFE_ADDRESS}
    Árbitro (firma resultados y asientos)    : ${env.ARBITER_ADDRESS}
    Wallet de la comisión                    : ${env.PLATFORM_WALLET}
    Comisión                                 : ${FEE_BPS} bps (15%)
    Mesas                                    : ${spec.stakes.join(", ")} USDC
    USDC                                     : ${USDC_BASE}
    Build                                    : commit ${facts.approved?.commit} (${facts.approved?.basis})
${signingSteps("Base", BASE_CHAIN_ID)}`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question("Escribí MAINNET en mayúsculas para confirmar: ");
  rl.close();
  if (answer.trim() !== "MAINNET") {
    console.log("Cancelado.");
    return false;
  }

  // Cada valor va explícito: forge además carga solo el .env de testnet de esta
  // carpeta, y una variable que faltara se tomaría de ahí.
  const started = Date.now();
  const r = spawnSync(
    "forge",
    [
      "script",
      `script/${spec.script}.s.sol:${spec.script}`,
      "--rpc-url",
      rpcUrl(),
      ...browserFlags(),
      "--sender",
      env.DEPLOYER_ADDRESS!,
      "--broadcast",
      "--verify",
      "--etherscan-api-key",
      env.ETHERSCAN_API_KEY!,
      "-vv",
    ],
    {
      cwd: DIR,
      stdio: "inherit",
      env: {
        ...TOOL_ENV,
        ARBITER_ADDRESS: env.ARBITER_ADDRESS,
        PLATFORM_WALLET: env.PLATFORM_WALLET,
        SAFE_ADDRESS: env.SAFE_ADDRESS,
      },
    },
  );
  const install = lastInstall({ spec, notBefore: started });
  const outcome = sendOutcome(install, install ? await waitForCode(install.escrow) : false);
  if (!install || !outcome.landed) {
    console.log(`\n❌ forge terminó con código ${r.status}: ${outcome.msg}.`);
    if (install?.txHash && !install.reverted) {
      console.log(`   bash packages/contracts/${spec.launcher} verificar ${install.escrow}`);
    }
    return false;
  }
  const { escrow } = install;
  if (r.status !== 0) {
    console.log(
      `\n⚠️  forge terminó con código ${r.status}, pero el contrato está en la red: releyéndolo.`,
    );
  }

  console.log("\n--- Relectura del contrato desplegado ---");
  const good = await verify(spec, escrow);
  console.log(nextSteps(spec, escrow));
  return good;
}

// ---- Ensayo de la firma con MetaMask, en Base Sepolia -------------------------

export const BASE_SEPOLIA_CHAIN_ID = 84532;
const SEPOLIA_RPC = () => process.env.BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org";

/** Manda la misma transacción que el deploy real (PruebaMetaMask.s.sol), firmada
 *  con MetaMask como el día del deploy (`--browser --sender`),
 *  en Base Sepolia: sin plata real y sin la Safe. Después relee el contrato. */
async function pruebaMetaMask(cuenta: string | undefined): Promise<boolean> {
  if (!cuenta || !isAddress(cuenta, { strict: false })) {
    console.log("❌ Pasá la dirección de tu cuenta de MetaMask: prueba-metamask 0x...");
    return false;
  }
  const c = createPublicClient({ transport: http(SEPOLIA_RPC()) });
  const chainId = await c.getChainId();
  if (chainId !== BASE_SEPOLIA_CHAIN_ID) {
    console.log(`❌ El nodo dice red ${chainId}, no Base Sepolia (${BASE_SEPOLIA_CHAIN_ID}).`);
    return false;
  }
  if (await isContract(cuenta, c)) {
    console.log("❌ Esa dirección es un contrato, no una cuenta de MetaMask.");
    return false;
  }
  const wei = await c.getBalance({ address: cuenta as Hex });
  const minimo = requiredTestBalanceWei(await c.getGasPrice());
  if (wei < minimo) {
    console.log(
      `❌ La cuenta tiene ${formatEther(wei)} ETH en Base Sepolia; hace falta al menos ${formatEther(minimo)} (de un faucet, es gratis).`,
    );
    return false;
  }
  console.log(`
Prueba de la firma con MetaMask, en Base Sepolia (testnet, sin plata real).
    Cuenta: ${cuenta}  (${formatEther(wei)} ETH de prueba)
${signingSteps("Base Sepolia", BASE_SEPOLIA_CHAIN_ID)}`);
  const started = Date.now();
  const r = spawnSync(
    "forge",
    [
      "script",
      "script/PruebaMetaMask.s.sol:PruebaMetaMask",
      "--rpc-url",
      SEPOLIA_RPC(),
      ...browserFlags(),
      "--sender",
      cuenta,
      "--broadcast",
      "-vv",
    ],
    { cwd: DIR, stdio: "inherit", env: TOOL_ENV },
  );
  const install = lastInstall({
    notBefore: started,
    script: "PruebaMetaMask",
    chainId: BASE_SEPOLIA_CHAIN_ID,
  });
  const outcome = sendOutcome(install, install ? await waitForCode(install.escrow, c) : false);
  if (!install || !outcome.landed) {
    console.log(`\n❌ forge terminó con código ${r.status}: ${outcome.msg}.`);
    return false;
  }
  const { escrow, installer } = install;
  const abi = parseAbi([
    "function owner() view returns (address)",
    "function pendingOwner() view returns (address)",
    "function allowedStake(uint256) view returns (bool)",
  ]);
  const at = escrow as Hex;
  const [owner, pending, ...mesas] = await Promise.all([
    c.readContract({ address: at, abi, functionName: "owner" }),
    c.readContract({ address: at, abi, functionName: "pendingOwner" }),
    ...STAKES_USDC.map((usdc) =>
      c.readContract({
        address: at,
        abi,
        functionName: "allowedStake",
        args: [BigInt(usdc) * 1_000_000n],
      }),
    ),
  ]);
  const good =
    r.status === 0 &&
    same(owner as string, installer) &&
    same(pending as string, cuenta) &&
    mesas.every(Boolean);
  console.log(`
${good ? "✓" : "✗"} contrato de prueba: ${escrow}
${same(owner as string, installer) ? "✓" : "✗"} dueño: ${owner} (el instalador, que no puede cambiar nada)
${same(pending as string, cuenta) ? "✓" : "✗"} dueño pendiente (el paso que el día real va a la Safe): ${pending}
${mesas.every(Boolean) ? "✓" : "✗"} mesas habilitadas: ${STAKES_USDC.filter((_, i) => mesas[i]).join(", ")} USDC
    https://sepolia.basescan.org/address/${escrow}
${good ? "\n✅ La firma con MetaMask anda: el día del deploy es igual, en la red Base." : "\n❌ Algo no salió como el deploy real: no sigas y avisá."}`);
  return good;
}

async function main(): Promise<number> {
  const { spec, args } = contractFromArgs(process.argv.slice(2));
  const [cmd = "desplegar", arg] = args;
  switch (cmd) {
    case "desplegar":
      return (await deploy(spec)) ? 0 : 1;
    case "chequeos": {
      const checks = preflightChecks(await gatherPreflight(spec), spec);
      print(checks);
      return anyFail(checks) ? 1 : 0;
    }
    case "verificar":
      return (await verify(spec, arg)) ? 0 : 1;
    case "fuente":
      if (!arg) throw new Error("fuente <dirección>");
      return (await verifySource(spec, arg)) ? 0 : 1;
    case "prueba-metamask":
      // Prueba la firma, no el contrato: es una sola para los dos.
      return (await pruebaMetaMask(arg)) ? 0 : 1;
    case "hash": {
      // Lo que va en "aprobada" del archivo de su contrato (falta "basis": qué la
      // aprobó, p. ej. el informe de la auditoría).
      const commit = run("git", ["rev-parse", "--short", "HEAD"]).trim();
      const info = buildInfo(build(spec));
      console.log(JSON.stringify({ commit, forge: forgeVersion(), basis: "", ...info }, null, 2));
      return 0;
    }
    default:
      throw new Error(
        `no conozco "${cmd}": desplegar, chequeos, verificar, fuente, prueba-metamask o hash`,
      );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error(`❌ ${(e as Error).message}`);
      process.exit(1);
    },
  );
}
