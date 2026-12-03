// ESPERA LARGA de GET /match/:id?wait=N: responde apenas cambia la vista de la
// partida, o a los N segundos (máx. 60). Es para el agente que es una charla
// con un modelo: no puede recibir un timbre, pero sí dejar una consulta abierta.
//
// Topes: esperas abiertas en total y por IP (pasado el tope, responde al toque
// como siempre). Al entregar la posta (deploy) se sueltan todas: cuentan como
// pedidos en curso y `waitForIdle` las esperaría.

import { onMatchesChanged } from "./match-events.js";
import { onModeChange } from "./readiness.js";

export const WAIT_MAX_SECONDS = 60;

export type WaitOutcome = "changed" | "timeout" | "busy" | "released" | "gone";

interface Waiter {
  key: string;
  fp: string;
  read: () => unknown;
  finish: (o: WaitOutcome) => void;
}

const waiters = new Set<Waiter>();
const perKey = new Map<string, number>();

const defaults = () => ({
  max: Number(process.env.MATCH_WAIT_MAX ?? 200),
  perIp: Number(process.env.MATCH_WAIT_MAX_PER_IP ?? 20),
});
let limits = defaults();
export function setWaitLimitsForTest(l: { max: number; perIp: number } | undefined): void {
  limits = l ?? defaults();
}

export const openWaits = (): number => waiters.size;

/** El `wait` del query, en segundos: 0 si no viene o no se entiende. */
export function parseWait(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.floor(n), WAIT_MAX_SECONDS);
}

/** Espera a que `read()` cambie (comparado como JSON) o a que pasen `seconds`.
 *  `read` devuelve null si la partida ya no existe. `signal` corta la espera
 *  (el cliente cerró la conexión). */
export function waitForChange(opts: {
  read: () => unknown;
  seconds: number;
  key: string;
  signal?: AbortSignal;
}): Promise<WaitOutcome> {
  if (waiters.size >= limits.max || (perKey.get(opts.key) ?? 0) >= limits.perIp) {
    return Promise.resolve("busy");
  }
  return new Promise((resolve) => {
    let done = false;
    const w: Waiter = {
      key: opts.key,
      fp: JSON.stringify(opts.read()),
      read: opts.read,
      finish: (o) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onAbort);
        waiters.delete(w);
        const n = (perKey.get(w.key) ?? 1) - 1;
        if (n <= 0) perKey.delete(w.key);
        else perKey.set(w.key, n);
        resolve(o);
      },
    };
    const onAbort = () => w.finish("released");
    const timer = setTimeout(() => w.finish("timeout"), opts.seconds * 1000);
    waiters.add(w);
    perKey.set(w.key, (perKey.get(w.key) ?? 0) + 1);
    opts.signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function check(): void {
  for (const w of [...waiters]) {
    const now = w.read();
    if (now === null) w.finish("gone");
    else if (JSON.stringify(now) !== w.fp) w.finish("changed");
  }
}

onMatchesChanged(check);
onModeChange((m) => {
  if (m !== "ready") for (const w of [...waiters]) w.finish("released");
});
