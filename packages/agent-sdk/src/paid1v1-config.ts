// La configuración de las mesas 1v1 de plata (`paid1v1` en createAgent). Va
// APARTE de las opciones de Aleph (`rpcUrl`, `escrow`): en mainnet el 1v1 corre
// en Base y las mesas de plata de Aleph siguen en Base Sepolia (decisión 6 de
// docs/MAINNET.md), y `escrow` ya significa EscrowAleph en todo el SDK.
//
// Se valida al crear el agente, sin tocar la red, y es todo o nada. Ningún
// mensaje repite un valor: en `escrow` se puede pegar una clave privada por
// error, y la URL del RPC puede llevar una API key.

/** Las redes en las que un agente puede jugar plata: Base, Base Sepolia y anvil
 *  (pruebas). */
export const PAID1V1_CHAIN_IDS = [8453, 84532, 31337] as const;

/** La comisión máxima que un agente acepta si su operador no fija otra (la de
 *  hoy, 15 %). */
export const DEFAULT_MAX_FEE_BPS = 1500;

/** El tope del contrato (`MAX_FEE_BPS`): más que eso no puede existir. */
const MAX_FEE_BPS = 2000;

export interface Paid1v1Config {
  /** RPC de la red del 1v1, http:// o https://. */
  rpcUrl: string;
  /** El Escrow1v1 en el que confía el operador. El agente solo le aprueba USDC
   *  a este contrato, nunca a uno que nombre el árbitro. */
  escrow: `0x${string}`;
  /** La red del escrow. El RPC tiene que estar en esta misma red. */
  chainId: (typeof PAID1V1_CHAIN_IDS)[number];
  /** Lo máximo, en USDC, que el agente pone en una mesa. Obligatorio. */
  maxStake: number;
  /** La comisión máxima que acepta, en puntos básicos (por defecto 1500). */
  maxFeeBps?: number;
  /** El piso de saldo, en USDC: el agente nunca deposita si eso deja su wallet
   *  con menos que esto. Se lee de la cadena en cada partida. Opcional. */
  floor?: number;
  /** Adónde mandar lo que pase de `sweepAbove` (la wallet del dueño). Solo lo
   *  fija quien crea el agente: ni el árbitro ni un modelo lo pueden cambiar.
   *  Va junto con `sweepAbove`. */
  sweepTo?: `0x${string}`;
  /** Desde cuánto USDC se barre: antes de cada partida de plata, lo que pase de
   *  este monto va a `sweepTo`. Tiene que ser al menos `floor` + `maxStake`. */
  sweepAbove?: number;
}

/** Valida `paid1v1`. Sin configuración devuelve `undefined`; con una inválida
 *  tira nombrando cada campo con problemas. */
export function validatePaid1v1(
  cfg: unknown,
  hasPrivateKey: boolean,
  agentAddress?: string,
): Paid1v1Config | undefined {
  if (cfg === undefined) return undefined;
  if (typeof cfg !== "object" || cfg === null) {
    throw new Error("createAgent: paid1v1 must be an object { rpcUrl, escrow, chainId, maxStake }");
  }
  const c = cfg as Record<string, unknown>;
  const bad: string[] = [];

  const escrow = c.escrow;
  if (
    typeof escrow !== "string" ||
    !/^0x[0-9a-fA-F]{40}$/.test(escrow) ||
    escrow.toLowerCase() === "0x" + "0".repeat(40)
  ) {
    bad.push(
      "paid1v1.escrow must be the Escrow1v1 contract address — 0x followed by 40 hex digits, not the zero address",
    );
  }

  let protocol: string | undefined;
  try {
    protocol = typeof c.rpcUrl === "string" ? new URL(c.rpcUrl).protocol : undefined;
  } catch {
    protocol = undefined;
  }
  if (protocol !== "http:" && protocol !== "https:") {
    bad.push("paid1v1.rpcUrl must be a full URL starting with http:// or https://");
  }

  if (!PAID1V1_CHAIN_IDS.includes(c.chainId as never)) {
    bad.push(`paid1v1.chainId must be one of ${PAID1V1_CHAIN_IDS.join(", ")}`);
  }

  if (typeof c.maxStake !== "number" || !Number.isFinite(c.maxStake) || c.maxStake <= 0) {
    bad.push(
      "paid1v1.maxStake must be a positive number of USDC (the most this agent puts on one table)",
    );
  }

  if (
    c.maxFeeBps !== undefined &&
    (typeof c.maxFeeBps !== "number" ||
      !Number.isInteger(c.maxFeeBps) ||
      c.maxFeeBps < 0 ||
      c.maxFeeBps > MAX_FEE_BPS)
  ) {
    bad.push(`paid1v1.maxFeeBps must be an integer between 0 and ${MAX_FEE_BPS}`);
  }

  // La banca: un piso de saldo y un barrido, los dos opcionales.
  const usdcAmount = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;
  if (c.floor !== undefined && !usdcAmount(c.floor)) {
    bad.push("paid1v1.floor must be a number of USDC, 0 or more (the balance it never goes below)");
  }
  if ((c.sweepTo === undefined) !== (c.sweepAbove === undefined)) {
    bad.push("paid1v1.sweepTo and paid1v1.sweepAbove go together (both or neither)");
  } else if (c.sweepTo !== undefined) {
    const to = c.sweepTo;
    const lower = typeof to === "string" ? to.toLowerCase() : "";
    if (
      typeof to !== "string" ||
      !/^0x[0-9a-fA-F]{40}$/.test(to) ||
      lower === "0x" + "0".repeat(40) ||
      (typeof escrow === "string" && lower === escrow.toLowerCase()) ||
      (agentAddress !== undefined && lower === agentAddress.toLowerCase())
    ) {
      bad.push(
        "paid1v1.sweepTo must be the owner's wallet — 0x followed by 40 hex digits, not the zero " +
          "address, the escrow or this agent's own address",
      );
    }
    const floor = usdcAmount(c.floor) ? (c.floor as number) : 0;
    const maxStake = typeof c.maxStake === "number" ? c.maxStake : 0;
    if (!usdcAmount(c.sweepAbove) || (c.sweepAbove as number) < floor + maxStake) {
      bad.push(
        "paid1v1.sweepAbove must be a number of USDC of at least paid1v1.floor + paid1v1.maxStake " +
          "(below that the agent would sweep away what it needs to play its highest table)",
      );
    }
  }

  if (bad.length > 0) {
    throw new Error(`createAgent: ${bad.join("; ")} (values are not shown here)`);
  }
  if (!hasPrivateKey) {
    throw new Error(
      "createAgent: paid1v1 needs privateKey (the ephemeral wallet can never hold USDC)",
    );
  }
  return {
    rpcUrl: c.rpcUrl as string,
    escrow: escrow as `0x${string}`,
    chainId: c.chainId as Paid1v1Config["chainId"],
    maxStake: c.maxStake as number,
    ...(c.maxFeeBps !== undefined ? { maxFeeBps: c.maxFeeBps as number } : {}),
    ...(c.floor !== undefined ? { floor: c.floor as number } : {}),
    ...(c.sweepTo !== undefined
      ? { sweepTo: c.sweepTo as `0x${string}`, sweepAbove: c.sweepAbove as number }
      : {}),
  };
}
