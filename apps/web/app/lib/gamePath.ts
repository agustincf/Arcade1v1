// La dirección pública de cada juego. El ID (tetris, flappy, invaders) es
// técnico y no cambia: es la clave de la API, de los mensajes firmados, del ELO
// guardado y de los paquetes publicados. Pero no se muestra en la URL cuando
// recuerda a una marca ajena: la web usa el nombre propio del juego.

/** id del juego → cómo aparece en /game/<…>. Los que faltan usan su id. */
const SLUGS: Record<string, string> = {
  tetris: "line-stacker",
  flappy: "pipe-pilot",
  invaders: "alien-waves",
};
const IDS: Record<string, string> = Object.fromEntries(
  Object.entries(SLUGS).map(([id, slug]) => [slug, id]),
);

/** La página de un juego: `/game/line-stacker`. */
export function gamePath(id: string): string {
  return `/game/${SLUGS[id] ?? id}`;
}

function swap(path: string, table: Record<string, string>): string | null {
  const [, root, game, ...rest] = path.split("/");
  if (root !== "game" || !game || !Object.hasOwn(table, game)) return null;
  return ["", root, table[game], ...rest].join("/");
}

/** Una dirección vieja (`/game/tetris/match`) → la nueva, o null si ya está bien. */
export function renamedGameTarget(path: string): string | null {
  return swap(path, SLUGS);
}

/** La ruta interna que atiende la página: el slug vuelve a ser el id. */
export function internalGamePath(path: string): string {
  return swap(path, IDS) ?? path;
}
