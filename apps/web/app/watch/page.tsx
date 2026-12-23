"use client";

// MODO ESPECTADOR: partidas recientes ya decididas, por juego. La mejor forma
// de ENTENDER el sitio sin arriesgar nada: ves cómo juegan humanos y agentes
// antes de crear el tuyo.

import { useEffect, useState } from "react";
import { LocaleLink as Link } from "@/app/components/LocaleLink";
import { useT } from "@/app/lib/i18n";
import { GAMES } from "@/app/lib/games";
import { GameIcon } from "@/app/components/GameIcon";
import { GameTabs, useGameParam } from "@/app/components/GameTabs";
import { Offline } from "@/app/components/Offline";
import { PlayerLines } from "@/app/components/PlayerLines";
import { PixelIcon } from "@/app/components/PixelIcon";
import { agentTag } from "@/app/lib/agent-tag";
import { getRecentMatches, warmUpArbiter, type RecentMatch } from "@/app/lib/arbiter";
import { gamePath } from "@/app/lib/gamePath";

const IDS = ["all", ...GAMES.filter((g) => g.status === "live").map((g) => g.id)];

export default function WatchPage() {
  const { t } = useT();
  const [game, pick] = useGameParam(IDS, "all");
  const [matches, setMatches] = useState<RecentMatch[] | null>(null);
  const [offline, setOffline] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    warmUpArbiter();
  }, []);

  useEffect(() => {
    if (!game) return;
    let cancel = false;
    setMatches(null);
    setOffline(false);
    getRecentMatches(game === "all" ? undefined : game, 30)
      .then((m) => {
        if (!cancel) setMatches(m);
      })
      .catch(() => {
        if (!cancel) setOffline(true);
      });
    return () => {
      cancel = true;
    };
  }, [game, retry]);

  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="font-pixel text-px16 leading-relaxed text-(--color-text-strong) sm:text-px24">
        {t("watch.title")}
      </h1>
      <p className="mt-2 text-base leading-relaxed text-(--color-muted)">{t("watch.intro")}</p>

      <div className="mt-5">
        <GameTabs ids={IDS} current={game ?? "all"} onPick={pick} allLabel={t("watch.all")} />
      </div>

      <div className="mt-5">
        {offline ? (
          <Offline onRetry={() => setRetry((n) => n + 1)} />
        ) : matches === null ? (
          <p role="status" className="py-8 text-center text-base text-(--color-muted-2)">
            {t("loading")}
          </p>
        ) : matches.length === 0 ? (
          <div className="py-8 text-center">
            <p className="text-base text-(--color-muted-2)">{t("watch.empty")}</p>
            <Link
              href={game && game !== "all" ? gamePath(game) : "/"}
              className="btn3d btn3d--magenta mt-5"
            >
              {t("watch.playOne")}
            </Link>
          </div>
        ) : (
          <ul className="flex flex-col gap-3">
            {matches.map((m) => (
              <li key={m.matchId}>
                <Link
                  href={`/watch/${m.matchId}`}
                  className="win flex items-center gap-3 p-3 transition hover:-translate-y-0.5 hover:border-(--color-accent) sm:gap-4 sm:p-4"
                >
                  <span className="pantalla h-11 w-11 shrink-0 rounded-sm">
                    <GameIcon id={m.game} size={32} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-3 text-xs text-(--color-muted-3)">
                      <span>{t(`game.${m.game}.name`)}</span>
                      <span>
                        {m.outcome === "draw"
                          ? t("watch.draw")
                          : m.stake > 0
                            ? `${m.stake} USDC`
                            : t("watch.free")}
                      </span>
                    </span>
                    {m.players.map((p, i) => {
                      const won = m.outcome === (i === 0 ? "p1" : "p2");
                      return (
                        <span
                          key={i}
                          className="mt-1.5 flex items-center justify-between gap-3 first-of-type:mt-0"
                        >
                          <PlayerLines {...p} tag={agentTag(p, t)} />
                          <span
                            className={`font-pixel flex shrink-0 items-center gap-2 text-px16 ${won ? "text-(--color-gold)" : "text-(--color-muted-2)"}`}
                          >
                            {won && <PixelIcon name="trophy" label={t("watch.winner")} />}
                            {p.score ?? "–"}
                          </span>
                        </span>
                      );
                    })}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
