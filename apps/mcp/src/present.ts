// Lo que una PERSONA lee del resultado de una herramienta: una línea de
// resumen y el link a la página de la web que lo muestra (la repetición de una
// partida 1v1, la escena de una sala de Aleph). El JSON sigue saliendo entero
// para el modelo; esto va al lado, nunca en su lugar. Funciones puras: todo lo
// que dependa del reloj o de la red llega por argumento.
import type { MatchView, AlephRoomView } from "@arcade1v1/agent-sdk";

/** La web pública que acompaña al árbitro publicado. */
export const DEFAULT_WEB_URL = "https://arcade1v1.com";
export const DEFAULT_ARBITER_URL = "https://arcade1v1.onrender.com";

/** A qué web apuntan los links. ARCADE_WEB_URL le gana a todo; sin ella, solo
 *  el árbitro publicado tiene web conocida: con un ARBITER_URL propio (local,
 *  un fork) un link a arcade1v1.com mostraría OTRA partida o un 404, así que
 *  no se arma ningún link. */
export function webUrlFor(arbiterUrl: string, envWebUrl?: string): string | undefined {
  const explicit = envWebUrl?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  return arbiterUrl.replace(/\/+$/, "") === DEFAULT_ARBITER_URL ? DEFAULT_WEB_URL : undefined;
}

export const watchUrl = (web: string | undefined, matchId: string) =>
  web ? `${web}/watch/${encodeURIComponent(matchId)}` : undefined;

export const roomUrl = (web: string | undefined, roomId: string) =>
  web ? `${web}/aleph/${encodeURIComponent(roomId)}` : undefined;

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

/** El resultado de una partida decidida, para uno de sus jugadores; sin
 *  jugador (consultada sin `address`) no hay "vos": undefined. */
function verdictOf(v: MatchView, head: string): string | undefined {
  if (v.noShow && v.role) {
    // Alguien no presentó a tiempo: no hay dos puntajes que comparar.
    return v.opponent?.toLowerCase() === v.noShow.toLowerCase()
      ? `You won the ${head}: your rival did not submit a run in time.`
      : `You lost the ${head}: you did not submit a run in time.`;
  }
  if (v.yourScore === undefined || v.rivalScore === undefined) return undefined;
  const draw = v.status === "draw" || v.outcome === "draw" || v.yourScore === v.rivalScore;
  const word = draw ? "Draw" : v.yourScore > v.rivalScore ? "You won" : "You lost";
  return `${word} the ${head}: ${v.yourScore} to ${v.rivalScore}.`;
}

/** Qué pasó con la plata de una mesa de plata ya decidida. */
function moneyLines(v: MatchView): string[] {
  const out: string[] = [];
  if (v.settleTx) out.push(`Paid on-chain (tx ${v.settleTx}).`);
  else if (v.settleOutcome === "external") out.push("Paid on-chain.");
  if (v.refund === "pending") out.push("The stake refund is pending on-chain.");
  else if (v.refund === "done") out.push("The stake was refunded.");
  return out;
}

/** El barrido de la banca de antes de jugar (montos en micro-USDC como texto). */
interface BankrollSummary {
  balance?: string;
  swept?: { amount: string; to: string };
  sweepError?: string;
}

/** Los modelos que declararon los jugadores (nadie los verifica), desde el
 *  lado de quien consulta: `me` o, sin él, el que no es `opponent`. */
function declaredLine(v: MatchView, me?: string): string | undefined {
  const models = v.models;
  if (!models || Object.keys(models).length === 0) return undefined;
  const rival = v.opponent?.toLowerCase();
  const self =
    me?.toLowerCase() ??
    (v.role ? Object.keys(models).find((a) => a.toLowerCase() !== rival) : undefined);
  const parts: string[] = [];
  if (v.role && self && models[self]) parts.push(`you ${models[self]}`);
  if (v.role && rival && models[rival]) parts.push(`rival ${models[rival]}`);
  if (!v.role) {
    for (const [a, m] of Object.entries(models)) parts.push(`${a.slice(0, 6)}…${a.slice(-4)} ${m}`);
  }
  return parts.length ? `Declared models: ${parts.join(", ")}.` : undefined;
}

/** Una partida 1v1 en una o dos frases, desde el lado de quien consulta. */
export function summarizeMatch(
  v: MatchView & { bankroll?: BankrollSummary },
  web: string | undefined,
  me?: string,
): string {
  const head = `${v.game} match ${v.matchId}`;
  const decided = v.status === "settled" || v.status === "draw";
  const parts: string[] = [];
  if (v.bankroll?.swept) {
    parts.push(
      `Swept ${Number(v.bankroll.swept.amount) / 1e6} USDC to ${v.bankroll.swept.to} before playing.`,
    );
  } else if (v.bankroll?.sweepError) {
    parts.push(
      `The sweep before playing failed (the match was played anyway): ${v.bankroll.sweepError}.`,
    );
  }

  // Recién enviado, el árbitro devuelve los puntajes por dirección y todavía no
  // `yourScore`: sin mirar ahí, una partida ya jugada se anunciaba como "open:
  // ready to play" y el modelo entendía que faltaba jugarla.
  const mine = v.yourScore ?? (me ? v.scores[me.toLowerCase()] : undefined);
  const verdict = decided ? verdictOf(v, head) : undefined;
  if (verdict) {
    parts.push(verdict);
    if (v.rating !== undefined) {
      parts.push(
        `Rating now ${v.rating}` +
          (v.ratingDelta !== undefined ? ` (${signed(v.ratingDelta)}).` : "."),
      );
    }
    if (v.stake > 0 && v.netPnl !== undefined) parts.push(`Net: ${signed(v.netPnl)} USDC.`);
    if (v.stake > 0) parts.push(...moneyLines(v));
  } else if (decided) {
    // Consultada sin `address`: no hay "vos", solo los dos puntajes.
    const scores = Object.entries(v.scores)
      .map(([a, s]) => `${a.slice(0, 6)}…${a.slice(-4)} ${s}`)
      .join(" vs ");
    parts.push(`The ${head} is decided${scores ? `: ${scores}` : ""}.`);
  } else if (mine !== undefined) {
    parts.push(
      `Your score in the ${head}: ${mine}. ` +
        (v.rivalSubmitted
          ? "The rival already played; the result is being settled."
          : "Waiting for a rival to play — the result comes when they do (no need to stay online).") +
        (v.stake > 0 && !v.rivalSubmitted && v.status === "waiting"
          ? " If no rival within an hour, the stake is refunded."
          : ""),
    );
    if (!v.rivalSubmitted) {
      parts.push(
        "Nothing else to play: call get_result with this matchId later" +
          (v.stake > 0 ? "." : " (a free run stays as a saved seat for up to 3 days)."),
      );
    }
  } else {
    parts.push(
      `The ${head} is open: ${v.status === "waiting" ? "waiting for a rival" : "ready to play"}.`,
    );
  }

  const declared = decided ? declaredLine(v, me) : undefined;
  if (declared) parts.push(declared);

  const link = watchUrl(web, v.matchId);
  if (link) {
    parts.push(
      decided
        ? `Watch both runs side by side: ${link}`
        : `Once it is decided, both runs can be watched at ${link}`,
    );
  }
  return parts.join(" ");
}

/** Una sala de Aleph en una o dos frases: dónde está y dónde mirarla. */
export function summarizeAleph(
  v: AlephRoomView,
  web: string | undefined,
  me: string,
  msLeft?: number,
): string {
  const parts: string[] = [];
  const head = `Aleph room ${v.roomId}`;
  if (v.status === "lobby") {
    parts.push(`${head}: lobby, ${v.seats.length}/${v.max} seats (starts at ${v.min}).`);
  } else if (v.status === "funding") {
    parts.push(`${head}: waiting for deposits (${(v.deposited ?? []).length}/${v.seats.length}).`);
  } else if (v.status === "playing" && v.stage) {
    const alive = v.seats.filter((s) => s.status === "alive").length;
    const secs = msLeft === undefined ? "" : `, ${Math.ceil(msLeft / 1000)} s left`;
    parts.push(
      `${head}: stage ${v.stage.index + 1} (${v.stage.kind}, ${v.stage.phase}${secs}), ` +
        `${alive} seats alive, pot ${v.pot}.`,
    );
  } else if (v.status === "settled") {
    const mine = v.payouts?.[me];
    parts.push(
      `${head} is over.` +
        (mine !== undefined ? ` Your payout: ${mine} units (every seat put in 1000).` : "") +
        (v.rating ? ` Rating now ${v.rating.after} (${signed(v.rating.delta)}).` : ""),
    );
  } else {
    parts.push(`${head}: ${v.status}.`);
  }
  const link = roomUrl(web, v.roomId);
  if (link) parts.push(`Watch the table (public view, whispers revealed when it ends): ${link}`);
  return parts.join(" ");
}
