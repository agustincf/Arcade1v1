/** ¿La persona pidió menos movimiento en su sistema? Lo consultan los juegos y
 *  el reproductor: lo que se mueve en un canvas no lo alcanza la regla de CSS
 *  de `globals.css`. En el servidor, no. */
export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}
