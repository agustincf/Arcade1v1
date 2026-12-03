// Política de prueba para la CLI: la estrategia de esquina de la casa.
import { getStrategy, defaultParams } from "@arcade1v1/strategies";

const corner = getStrategy("2048.corner");

export const game = "2048";
export function strategy(seed) {
  return corner.play(seed, defaultParams(corner));
}
