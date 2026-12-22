// EL CAMBIO DE RED DEL 1v1 (testnet → mainnet) SIN PARTIDAS DE PLATA COLGADAS.
//
// Las partidas no guardan en qué red se jugaron, y el árbitro de mainnet usa el
// mismo Redis que el de testnet. Si se cambia `CHAIN_ID`/`ESCROW_ADDRESS` con
// mesas de plata todavía abiertas, esas partidas quedan en manos del árbitro
// nuevo: no existen en el contrato nuevo, así que no hay plata real en juego
// (no se puede emparejar con ellas ni liquidarlas ahí), pero el árbitro las
// reintenta con errores hasta que vencen (hasta ~3 h) y las cierra como "nadie
// depositó", y los depósitos de prueba quedan en el contrato viejo hasta que
// alguien pida el reembolso ahí.
//
// Lo que corresponde es vaciar la red vieja ANTES de cambiar (DEPLOY.md, "Pasar
// a DINERO REAL"): `/health` dice cuántas quedan abiertas (`paidOpen`). Esto es
// la red de seguridad por si ese paso se olvida: el árbitro anota en Redis la
// red con la que trabaja (cadena + contrato). Si arranca con otra y quedan
// partidas de plata sin cerrar, las mesas de plata siguen cerradas en la red
// nueva hasta que esas partidas terminen solas, `/health` lo dice
// (`escrow: "blocked"`, `networkSwitch`) y el log lista cuáles reembolsar a mano
// en la red vieja. Cuando no queda ninguna, anota la red nueva y abre.

//
// Aleph tiene su propio contrato y puede cambiar de red otro día: usa la misma
// red de seguridad con su propia anotación (`alephNetworkSwitch`).

export const NETWORK_KEY = "arcade:network1v1";
export const ALEPH_NETWORK_KEY = "arcade:networkAleph";

/** La red de trabajo como texto estable: cadena y contrato (minúsculas). */
export const networkTag = (chainId: number, escrow: string) => `${chainId}:${escrow.toLowerCase()}`;

export interface NetworkSwitchDeps {
  /** La red con la que arrancó este árbitro (`networkTag`). */
  current: string;
  read: (key: string) => Promise<string | null>;
  write: (key: string, value: string) => Promise<void>;
  /** Las partidas de plata que todavía no cerraron en la cadena. */
  openPaid: () => string[];
  log?: (msg: string) => void;
}

export interface NetworkSwitchState {
  from: string;
  to: string;
  open: number;
}

export interface NetworkSwitch {
  /** El cambio en curso, si lo hay: mientras exista, las mesas de plata de ese
   *  contrato están cerradas. */
  pending(): NetworkSwitchState | null;
  /** Compara la red anotada con la actual y decide. Se llama al arrancar
   *  (después de restaurar las partidas) y después en cada vuelta, hasta que el
   *  cambio se complete. Un error de Redis se propaga: al arrancar, aborta como
   *  cualquier otra restauración; en una vuelta, se reintenta en la siguiente. */
  review(d: NetworkSwitchDeps): Promise<void>;
  /** Para las pruebas: vuelve al estado inicial. */
  reset(): void;
}

/** `what`: qué queda abierto. `hours`: cuánto tardan en cerrarse solas. */
export function createNetworkSwitch(key: string, what: string, hours: number): NetworkSwitch {
  let pending: NetworkSwitchState | null = null;
  return {
    pending: () => pending,
    reset: () => void (pending = null),
    async review(d) {
      const log = d.log ?? console.log;
      const stored = await d.read(key);
      if (stored === d.current) {
        pending = null;
        return;
      }
      const open = d.openPaid();
      if (stored === null || open.length === 0) {
        await d.write(key, d.current);
        if (stored !== null)
          log(`[cambio-de-red] completo: de ${stored} a ${d.current}; las mesas de plata abren`);
        pending = null;
        return;
      }
      const first = !pending || pending.from !== stored || pending.open !== open.length;
      pending = { from: stored, to: d.current, open: open.length };
      if (first)
        log(
          `[cambio-de-red] el árbitro pasó de ${stored} a ${d.current} con ${open.length} ` +
            `${what} de plata de la red anterior sin cerrar: las mesas de plata siguen ` +
            `cerradas hasta que terminen solas (hasta ~${hours} h). Sus depósitos quedan en el ` +
            `contrato viejo: reembolsarlos ahí (refundUnfunded/refundExpired). ` +
            `Cuáles: ${open.join(", ")}`,
        );
    },
  };
}

const switch1v1 = createNetworkSwitch(NETWORK_KEY, "partida(s)", 3);

/** El cambio de red del 1v1 en curso (ver `paidTableClosed`, escrow-check.ts). */
export const networkSwitchPending = switch1v1.pending;
export const reviewNetworkSwitch = switch1v1.review;
export const resetNetworkSwitchForTest = switch1v1.reset;

/** El de las mesas de plata de Aleph (ver `alephTableClosed`, aleph.ts). */
export const alephNetworkSwitch = createNetworkSwitch(ALEPH_NETWORK_KEY, "sala(s)", 4);
