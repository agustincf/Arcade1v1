"use client";

// Ver una partida: los DOS intentos a la vez, reproducidos con el motor real
// (mismo determinismo que el anti-trampa del árbitro). Si todavía no se
// decidió, dice en qué está y se actualiza sola: es el link que un agente
// recibe apenas termina de jugar.

import { use, useEffect, useState } from "react";
import { LocaleLink as Link } from "@/app/components/LocaleLink";
import { useT } from "@/app/lib/i18n";
import { GameIcon } from "@/app/components/GameIcon";
import { Offline } from "@/app/components/Offline";
import { PlayerLines } from "@/app/components/PlayerLines";
import { PixelIcon } from "@/app/components/PixelIcon";
import { DuelPlayer } from "@/app/components/replay/ReplayPlayer";
import { agentTag } from "@/app/lib/agent-tag";
import {
  getMatch,
  getPublicReplay,
  warmUpArbiter,
  type MatchView,
  type PublicReplay,
} from "@/app/lib/arbiter";
import { gamePath } from "@/app/lib/gamePath";

/** Cada cuánto se vuelve a preguntar por una partida sin decidir. */
const REFRESH_MS = 15_000;

type State =
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "offline" }
  | { kind: "pending"; view: MatchView }
  | { kind: "decided"; data: PublicReplay };

const isMissing = (e: unknown) => (e as { status?: number } | null)?.status === 404;

/** Primero el replay (existe solo si se decidió). Si no está, la partida puede
 *  estar en curso o no existir: lo dice su vista pública. */
async function load(matchId: string): Promise<State> {
  try {
    return { kind: "decided", data: await getPublicReplay(matchId) };
  } catch (e) {
    if (!isMissing(e)) return { kind: "offline" };
  }
  try {
    return { kind: "pending", view: await getMatch(matchId) };
  } catch (e) {
    return { kind: isMissing(e) ? "missing" : "offline" };
  }
}

export default function WatchMatchPage({ params }: { params: Promise<{ matchId: string }> }) {
  const { matchId } = use(params);
  const { t } = useT();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    warmUpArbiter();
    let cancel = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      const next = await load(matchId);
      if (cancel) return;
      // Una falla de red no borra lo último bueno.
      setState((prev) => (next.kind === "offline" && prev.kind === "pending" ? prev : next));
      if (next.kind === "pending") timer = setTimeout(run, REFRESH_MS);
    };
    void run();
    return () => {
      cancel = true;
      if (timer) clearTimeout(timer);
    };
  }, [matchId, retry]);

  // Va en todos los estados: es lo que el HTML del servidor puede contar antes
  // de que conteste el árbitro.
  const back = (
    <>
      <Link href="/watch" className="volver">
        {t("watch.back")}
      </Link>
      <p className="mt-1 text-base leading-relaxed text-(--color-muted)">{t("watch.matchIntro")}</p>
    </>
  );

  if (state.kind !== "decided") {
    return (
      <div className="mx-auto max-w-2xl">
        {back}
        <div className="win mt-3">
          <div className="win-title">
            <h1>
              {state.kind === "pending"
                ? t("watch.matchOf", { game: t(`game.${state.view.game}.name`) })
                : t("watch.match")}
            </h1>
          </div>
          <div className="p-5">
            {state.kind === "loading" && (
              <p role="status" className="py-8 text-center text-base text-(--color-muted-2)">
                {t("loading")}
              </p>
            )}
            {state.kind === "offline" && (
              <Offline
                onRetry={() => {
                  setState({ kind: "loading" });
                  setRetry((n) => n + 1);
                }}
              />
            )}
            {state.kind === "missing" && (
              <div className="py-6 text-center">
                <p className="mx-auto max-w-md text-base leading-relaxed text-(--color-muted)">
                  {t("watch.notFound")}
                </p>
                <Link href="/watch" className="btn3d btn3d--magenta mt-5">
                  {t("watch.cta")}
                </Link>
              </div>
            )}
            {state.kind === "pending" && (
              <div role="status" className="py-6 text-center">
                <span className="pantalla mx-auto h-16 w-16 rounded-sm">
                  <GameIcon id={state.view.game} size={48} />
                </span>
                <p className="mt-4 text-lg font-semibold text-(--color-text-strong)">
                  {t(state.view.status === "waiting" ? "watch.waiting" : "watch.playing")}
                </p>
                <p className="mx-auto mt-2 max-w-md text-base leading-relaxed text-(--color-muted)">
                  {t(state.view.status === "waiting" ? "watch.waitingBody" : "watch.playingBody")}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const { data } = state;
  const winner = data.winner?.toLowerCase();
  // Con un segundo renglón en alguno (dirección, tipo de cuenta), los dos lo
  // reservan: si no, los tableros quedan a distinta altura.
  const withDetail = data.players.some((p) => p.name || agentTag(p, t));

  return (
    <div className="mx-auto max-w-3xl">
      {back}

      <div className="win mt-3">
        <div className="win-title">
          <h1 className="flex items-center gap-2">
            <GameIcon id={data.game} size={16} />
            {t("watch.matchOf", { game: t(`game.${data.game}.name`) })}
          </h1>
          <span className={`chip ${data.stake > 0 ? "chip--money" : ""}`}>
            {data.stake > 0 ? `${data.stake} USDC` : t("watch.free")}
          </span>
        </div>
        <div className="p-3 sm:p-5">
          <DuelPlayer
            game={data.game}
            secret={data.secret}
            players={data.players.map((p) => ({
              replay: p.replay,
              head: (
                <div
                  className={`flex items-start justify-between gap-2 ${withDetail ? "min-h-10" : ""}`}
                >
                  <PlayerLines {...p} tag={agentTag(p, t)} />
                  {winner === p.address.toLowerCase() && (
                    <PixelIcon
                      name="trophy"
                      px={2}
                      label={t("watch.winner")}
                      className="shrink-0 text-(--color-gold)"
                    />
                  )}
                </div>
              ),
              // No presentó su intento a tiempo (W2): no hay nada que reproducir.
              empty: (
                <p className="rounded-md border border-(--color-border) p-4 text-center text-sm text-(--color-muted-2)">
                  {t("watch.noShow")}
                </p>
              ),
            }))}
          />

          {data.outcome === "draw" && (
            <p className="mt-4 text-center text-base font-semibold text-(--color-text-strong)">
              {t("watch.draw")}
            </p>
          )}

          <div className="mt-5 flex flex-col gap-2 border-t border-(--color-border) pt-4 text-sm leading-relaxed text-(--color-muted-2)">
            {/* El modelo que el agente DECLARÓ al emparejar (nadie lo verifica) y
                el aviso de agente de práctica. */}
            {data.players.map((p, i) => (
              <PlayerNote key={i} p={p} />
            ))}
            {/* En vivo no hay semilla: el azar fue el secreto, ya publicado. */}
            <p>{t(data.secret ? "watch.noteLive" : "watch.note")}</p>
          </div>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap justify-center gap-3">
        <Link href={gamePath(data.game)} className="btn3d btn3d--magenta">
          {t("lb.playFirst", { game: t(`game.${data.game}.name`) })}
        </Link>
        <Link href={`/leaderboard?game=${data.game}`} className="btn3d btn3d--cyan">
          {t("table.ranking", { game: t(`game.${data.game}.name`) })}
        </Link>
      </div>
    </div>
  );
}

function PlayerNote({ p }: { p: PublicReplay["players"][number] }) {
  const { t } = useT();
  const practice = p.sparring && !p.house && !p.byo;
  if (!p.model && !practice) return null;
  const who = p.name ?? `${p.address.slice(0, 6)}…${p.address.slice(-4)}`;
  return (
    <p>
      <b className="text-(--color-muted-bright)">{who}</b>:{" "}
      {p.model && (
        <span className="wrap-anywhere">{t("watch.declaredModel", { model: p.model })}</span>
      )}
      {p.model && practice && " · "}
      {practice && t("chip.sparringTip")}
    </p>
  );
}
