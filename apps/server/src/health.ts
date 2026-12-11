// Lo que contesta GET /health. En módulo aparte para que el e2e y las pruebas
// sirvan la misma respuesta que producción.
import { RULES_V } from "@arcade1v1/game-sdk/rules";
import { getMode } from "./readiness.js";
import { deployedCommit } from "./version.js";
import { escrowGate } from "./escrow-check.js";
import { escrowAddress, onchainEnabled } from "./onchain.js";
import { chainIdFromEnv } from "./env.js";
import { networkSwitchPending } from "./network-switch.js";
import { openPaidMatches, paidAtStake, paidMaxAtStake } from "./matchmaking.js";

const COMMIT = deployedCommit();

/** `escrow` (solo con el escrow del 1v1 activo): "ok", "blocked" o
 *  "unverified", el veredicto del chequeo contra la cadena (escrow-check.ts).
 *  `rules`: la versión de reglas de cada juego, para que un agente compruebe
 *  ANTES de sentarse a una mesa de plata que juega las mismas reglas.
 *  `paidOpen` (con el escrow activo): las mesas de plata que todavía no
 *  cerraron en la cadena; tiene que estar en 0 antes de cambiar de red.
 *  `networkSwitch`: el árbitro arrancó con otra red y quedan partidas de plata
 *  de la anterior; mientras tanto `escrow` dice "blocked" (network-switch.ts).
 *  `network` (con el escrow activo): la red y el escrow de las mesas de plata
 *  del 1v1. Es pública (la web la trae en su bundle) y sirve para que un
 *  agente note, ANTES de sentarse, que su configuración apunta a otra red: el
 *  día que el árbitro pase a mainnet, uno que quedó en testnet pasaba todos
 *  sus chequeos (misma llave del árbitro) y abandonaba el asiento. No
 *  reemplaza el pin del agente: si no coinciden, el agente frena.
 *  `paidCap` (con el escrow activo y un tope): los USDC en juego ahora en mesas
 *  1v1 de plata (`atStake`, el pozo entero de cada una abierta) y el tope
 *  (`max`). Con `atStake + 2 × stake > max` no se abre una mesa nueva de ese
 *  stake (PAID_TABLES_FULL); sentarse frente a quien espera sí. */
export function healthBody(): {
  ok: true;
  commit: string | null;
  mode: string;
  escrow?: string;
  paidOpen?: number;
  networkSwitch?: { from: string; to: string; open: number };
  network?: { chainId: number; escrow: string };
  paidCap?: { max: number; atStake: number };
  rules: Record<string, number>;
} {
  const sw = networkSwitchPending();
  return {
    ok: true,
    commit: COMMIT,
    mode: getMode(),
    ...(onchainEnabled()
      ? {
          escrow: sw ? "blocked" : escrowGate().status,
          paidOpen: openPaidMatches().length,
          ...(sw ? { networkSwitch: sw } : {}),
          network: { chainId: chainIdFromEnv(), escrow: escrowAddress().toLowerCase() },
          ...(paidMaxAtStake() > 0
            ? { paidCap: { max: paidMaxAtStake(), atStake: paidAtStake() } }
            : {}),
        }
      : {}),
    rules: RULES_V,
  };
}
