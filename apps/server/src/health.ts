// Lo que contesta GET /health. En módulo aparte para que el e2e y las pruebas
// sirvan la misma respuesta que producción.
import { RULES_V } from "@arcade1v1/game-sdk/rules";
import { getMode } from "./readiness.js";
import { deployedCommit } from "./version.js";
import { escrowGate } from "./escrow-check.js";
import { escrowAddress, onchainEnabled } from "./onchain.js";
import { chainIdFromEnv } from "./env.js";
import { alephNetworkSwitch, networkSwitchPending } from "./network-switch.js";
import { openPaidMatches, paidAtStake, paidMaxAtStake } from "./matchmaking.js";
import {
  ALEPH_STAKES,
  alephAtStake,
  alephEnabled,
  alephEscrowCheck,
  openAlephPaidRooms,
} from "./aleph.js";
import { alephChainId, alephEscrowAddress, alephOnchainEnabled } from "./aleph-chain.js";
import { alephMaxAtStake } from "./aleph-limits.js";

const COMMIT = deployedCommit();

interface NetworkSwitchInfo {
  from: string;
  to: string;
  open: number;
}

/** El estado de las mesas de plata de un contrato, como lo publica /health. */
interface PaidInfo {
  escrow: string;
  paidOpen: number;
  networkSwitch?: NetworkSwitchInfo;
  network: { chainId: number; escrow: string };
  paidCap?: { max: number; atStake: number };
}

/** Lo mismo que el 1v1 publica suelto, para las mesas de plata de Aleph: son
 *  otro contrato, puede estar en otra red y tiene su propio tope. Una sala
 *  cuenta en `atStake` por la mesa llena mientras es un lobby y por sus asientos
 *  después. Sin mesas de plata, no aparece. */
function alephPaid(): PaidInfo | undefined {
  const offers = alephEnabled() && ALEPH_STAKES.some((s) => s > 0);
  const open = openAlephPaidRooms().length;
  if (!alephOnchainEnabled() || (!offers && open === 0)) return undefined;
  const sw = alephNetworkSwitch.pending();
  const max = alephMaxAtStake();
  return {
    escrow: sw ? "blocked" : alephEscrowCheck.gate().status,
    paidOpen: open,
    ...(sw ? { networkSwitch: sw } : {}),
    network: { chainId: alephChainId(), escrow: alephEscrowAddress().toLowerCase() },
    ...(max > 0 ? { paidCap: { max, atStake: alephAtStake() } } : {}),
  };
}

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
 *  stake (PAID_TABLES_FULL); sentarse frente a quien espera sí.
 *  `aleph` (con mesas de plata de Aleph): lo mismo, de su contrato. */
export function healthBody(): {
  ok: true;
  commit: string | null;
  mode: string;
  escrow?: string;
  paidOpen?: number;
  networkSwitch?: NetworkSwitchInfo;
  network?: { chainId: number; escrow: string };
  paidCap?: { max: number; atStake: number };
  aleph?: PaidInfo;
  rules: Record<string, number>;
} {
  const sw = networkSwitchPending();
  const aleph = alephPaid();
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
    ...(aleph ? { aleph } : {}),
    rules: RULES_V,
  };
}
