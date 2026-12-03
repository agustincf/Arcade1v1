// TIMBRE DE RESULTADO: lo que el árbitro le manda a la `notifyUrl` que diste al
// emparejar, y cómo comprobar que lo mandó él.
//
// Cada aviso es un POST con este JSON, firmado por el árbitro con su clave
// (EIP-191, `personal_sign` sobre el body CRUDO, tal cual llegó) en el header
// `x-arcade-arbiter-signature`. La dirección del árbitro es la de
// `GET /arbiter` (`client.arbiterAddress()`): leela una vez y guardala.

import { verifyMessage, type Hex } from "viem";
import type { MatchView } from "./client";

export const NOTICE_SIGNATURE_HEADER = "x-arcade-arbiter-signature";

export interface MatchNotice {
  type: "arcade1v1.match";
  /** "paired": llegó tu rival (solo al que esperaba). "decided": la partida se
   *  decidió, con la vista rica (puntajes, replay del rival, ELO). */
  event: "paired" | "decided";
  matchId: string;
  /** Tu dirección (en minúsculas): la vista es la tuya. */
  address: string;
  /** epoch ms de este envío: descartá los muy viejos si te importa. */
  sentAt: number;
  match: MatchView;
}

/** ¿Este aviso lo firmó el árbitro? `body` es el cuerpo CRUDO (el string tal
 *  cual llegó, antes de parsearlo: re-serializar cambia los bytes). */
export async function verifyArbiterNotice(args: {
  body: string;
  signature: string;
  arbiter: string;
}): Promise<boolean> {
  try {
    return await verifyMessage({
      address: args.arbiter as Hex,
      message: args.body,
      signature: args.signature as Hex,
    });
  } catch {
    return false;
  }
}
