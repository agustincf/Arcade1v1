// "Algo cambió en las partidas del 1v1". Lo dispara `persist()` de
// matchmaking.ts (todo cambio de estado se guarda, así que todo cambio pasa por
// ahí) y lo escuchan el timbre de `notifyUrl` y las esperas largas de
// GET /match/:id?wait=. Varios cambios seguidos se juntan en un solo aviso.
// Sin imports a propósito: lo usan módulos que se importan entre sí.

type Listener = () => void;
const listeners = new Set<Listener>();
let scheduled = false;

export function onMatchesChanged(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function emitMatchesChanged(): void {
  if (scheduled) return;
  scheduled = true;
  setImmediate(() => {
    scheduled = false;
    for (const fn of listeners) {
      try {
        fn();
      } catch (e) {
        console.error("[partidas] aviso de cambio:", e);
      }
    }
  });
}
