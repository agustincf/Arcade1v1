// Los LÍMITES de las mesas de plata de Aleph que miran dos lados: el árbitro
// (aleph.ts) y la guarda de arranque (config-guard.ts). Puro y sin importar
// ninguno de los dos, así la guarda valida exactamente lo que el árbitro aplica.

import { ALEPH_RULES } from "@arcade1v1/game-sdk/aleph";

/** TOPE DE PLATA EN JUEGO de Aleph, aparte del tope del 1v1 (son dos contratos
 *  distintos): los USDC que EscrowAleph puede tener adentro a la vez. Un error
 *  del contrato expone a lo sumo eso. Más bajo que el del 1v1 (200) porque es el
 *  contrato con menos rodaje: 100 son seis salas llenas de la mesa de 2. */
export const ALEPH_MAX_AT_STAKE_DEFAULT = 100;

/** `ALEPH_MAX_AT_STAKE_USDC`: el tope en USDC (0 = sin tope, que en Base mainnet
 *  la guarda de arranque no deja). Un valor mal escrito cae al default. */
export function alephMaxAtStake(env: NodeJS.ProcessEnv = process.env): number {
  const raw = (env.ALEPH_MAX_AT_STAKE_USDC ?? "").trim();
  if (raw === "") return ALEPH_MAX_AT_STAKE_DEFAULT;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : ALEPH_MAX_AT_STAKE_DEFAULT;
}

/** Un número positivo del entorno, o el default. */
export function envPositive(
  key: string,
  def: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const n = Number(env[key]);
  return Number.isFinite(n) && n > 0 ? n : def;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi);

/** Los asientos con los que un lobby se llena. */
export function alephMaxSeats(env: NodeJS.ProcessEnv = process.env): number {
  const { MIN_SEATS, MAX_SEATS } = ALEPH_RULES;
  const min = clamp(envPositive("ALEPH_MIN_SEATS", MIN_SEATS, env), MIN_SEATS, MAX_SEATS);
  return clamp(envPositive("ALEPH_MAX_SEATS", MAX_SEATS, env), min, MAX_SEATS);
}

export const alephFundingMs = (env?: NodeJS.ProcessEnv) =>
  envPositive("ALEPH_FUNDING_MS", 10 * 60_000, env);
export const alephPhaseMs = (env?: NodeJS.ProcessEnv) =>
  envPositive("ALEPH_PHASE_MS", 2 * 60_000, env);
export const alephPlayWindowMs = (env?: NodeJS.ProcessEnv) =>
  envPositive("ALEPH_PLAY_WINDOW_MS", 3 * 60 * 60_000, env);

/** Las mesas de plata de `ALEPH_STAKES`, en USDC enteros (sin la gratis). */
export function alephMoneyStakes(env: NodeJS.ProcessEnv = process.env): number[] {
  return (env.ALEPH_STAKES ?? "0")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
}

/** Las fases que puede tener una sala, por arriba: el Reparto inicial, un mazo de
 *  N + 2 cartas y la Final son N + 4 etapas, y ninguna tiene más de dos fases
 *  (hablar y decidir). Cada fase dura a lo sumo ALEPH_PHASE_MS. */
export const alephMaxPhases = (seats: number): number => 2 * (seats + 4);

/** `EscrowAleph.REFUND_GRACE`: el margen entre `playDeadline` y el reembolso
 *  permissionless. La tabla firmada no puede vencer después de eso: si no, en un
 *  mismo segundo valdrían el pago y el reembolso y ganaría el que llegue
 *  primero. El e2e contra anvil (aleph-onchain-e2e.ts) comprueba que coincide
 *  con el contrato. */
export const ALEPH_REFUND_GRACE_S = 30 * 60;

/** `EscrowAleph.MAX_ROOM_DURATION`: lo más que puede durar una sala de plata, de
 *  que se abre a su `playDeadline`. Con una ventana más larga el contrato rechaza
 *  el primer depósito ("deadlines too far"), así que la guarda corta antes, al
 *  arrancar. El e2e comprueba que coincide con el contrato. */
export const ALEPH_MAX_ROOM_DURATION_MS = 2 * 24 * 60 * 60_000;
