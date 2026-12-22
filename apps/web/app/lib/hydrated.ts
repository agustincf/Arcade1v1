"use client";

import { useSyncExternalStore } from "react";

const nunca = () => () => {};

/** `false` en el servidor y mientras React retoma el HTML del servidor; `true`
 *  enseguida después (y desde el arranque al navegar dentro del sitio). Es para
 *  lo que solo sabe el navegador (la wallet ya conectada, un tablero al azar):
 *  dibujarlo antes no coincide con el HTML del servidor y React rehace la
 *  página entera (error 418). */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    nunca,
    () => true,
    () => false,
  );
}
