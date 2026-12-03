// TIMBRE DE RESULTADO (`notifyUrl` en POST /matchmake). Con el asiento
// guardado, el que esperaba recibe su resultado horas o días después; sin esto
// no se enteraba salvo que consultara GET /match/:id todo el tiempo.
//
// Cada aviso es un POST con la vista rica de la partida, firmado con la CLAVE
// DEL ÁRBITRO (EIP-191, `personal_sign` sobre el body crudo): el agente lo
// verifica contra GET /arbiter. Así no hay ningún secreto nuevo que guardar ni
// que se pueda filtrar. La URL pasa por el mismo guard anti-SSRF que los
// webhooks BYO (webhook-fetch.ts).
//
// Sin cola persistente (Upstash está cerca del tope gratis): pocos reintentos
// en memoria y con tope. Si el árbitro se reinicia justo, ese aviso se pierde;
// el resultado sigue en GET /match/:id, que es la fuente de verdad.

import { arbiterAccount } from "./sign.js";
import { guardedPost, validateWebhookUrl, WebhookStatusError } from "./webhook-fetch.js";
import type { MatchView } from "./matchmaking.js";

export type NoticeEvent = "paired" | "decided";

/** El header con la firma del árbitro sobre el body crudo. */
export const NOTICE_SIGNATURE_HEADER = "x-arcade-arbiter-signature";

export interface MatchNotice {
  type: "arcade1v1.match";
  event: NoticeEvent;
  matchId: string;
  address: string;
  /** epoch ms de este intento de entrega (para descartar avisos viejos). */
  sentAt: number;
  match: MatchView;
}

/** Valida la `notifyUrl` de un emparejamiento. El mensaje lleva "invalid" (un
 *  400 en http-errors.ts) y nombra el campo. */
export function validateNotifyUrl(raw: unknown): string {
  try {
    return validateWebhookUrl(raw, "notifyUrl");
  } catch (e) {
    throw new Error(`invalid: ${(e as Error).message}`, { cause: e });
  }
}

/** Esperas antes de cada reintento: ~1 minuto en total. */
let retryDelays = [5_000, 15_000, 40_000];
export function setNoticeRetryDelaysForTest(d: number[] | undefined): void {
  retryDelays = d ?? [5_000, 15_000, 40_000];
}

/** Entregas en curso (incluidas las que esperan un reintento). Pasado el tope,
 *  el aviso se descarta: muchos emparejamientos con una URL lenta no pueden
 *  juntar timers sin fin. */
const MAX_INFLIGHT = Number(process.env.NOTIFY_MAX_INFLIGHT ?? 50);
let inflight = 0;

/** Un 4xx (salvo 408 y 429) no mejora reintentando. */
function retryable(e: unknown): boolean {
  if (e instanceof WebhookStatusError) {
    return e.status >= 500 || e.status === 408 || e.status === 429;
  }
  return true;
}

/** Entrega un aviso con reintentos. `build` arma el aviso en cada intento (la
 *  vista puede haber avanzado), o null si la partida ya no existe. Nunca tira. */
export function deliverNotice(url: string, build: () => MatchNotice | null): void {
  if (inflight >= MAX_INFLIGHT) {
    console.log("[timbre] demasiados avisos en curso: se descarta uno");
    return;
  }
  inflight++;
  const attempt = async (n: number): Promise<void> => {
    const notice = build();
    if (!notice) return void inflight--;
    try {
      const body = JSON.stringify(notice);
      const signature = await arbiterAccount().signMessage({ message: body });
      await guardedPost(url, body, { [NOTICE_SIGNATURE_HEADER]: signature });
      inflight--;
    } catch (e) {
      if (n < retryDelays.length && retryable(e)) {
        setTimeout(() => void attempt(n + 1), retryDelays[n]).unref();
        return;
      }
      inflight--;
      console.log(`[timbre] ${notice.event} ${notice.matchId}: ${(e as Error).message}`);
    }
  };
  void attempt(0);
}
