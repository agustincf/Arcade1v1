"use client";

import { useEffect, useState } from "react";
import { LEADERBOARD_TABS } from "@/app/lib/games";
import { GameTabs, useGameParam } from "@/app/components/GameTabs";
import { LocaleLink as Link } from "@/app/components/LocaleLink";
import { getLeaderboard, type LeaderRow } from "@/app/lib/arbiter";
import { useT } from "@/app/lib/i18n";
import { useWallet } from "@/app/lib/wallet";
import { HelpTip } from "@/app/components/onboarding/HelpTip";
import { Offline } from "@/app/components/Offline";
import { PlayerLines } from "@/app/components/PlayerLines";
import { agentTag } from "@/app/lib/agent-tag";
import { PixelIcon } from "@/app/components/PixelIcon";
import { TablaPorModelo } from "@/app/components/aleph/TablaPorModelo";
import { TablaPorModelo1v1 } from "@/app/components/TablaPorModelo1v1";
import { gamePath } from "@/app/lib/gamePath";

// El podio va en el número, no en un emoji de medalla (cada sistema dibuja la
// suya): oro, plata y bronce con los colores de la paleta.
const podium = (i: number) =>
  i === 0
    ? "text-(--color-gold)"
    : i === 1
      ? "text-(--color-muted-bright)"
      : i === 2
        ? "text-(--color-accent)"
        : "text-(--color-muted-3)";

export default function LeaderboardPage() {
  const { t } = useT();
  const { address } = useWallet();
  const ids = LEADERBOARD_TABS.map((g) => g.id);
  const [param, pick] = useGameParam(ids, ids[0]);
  const game = param ?? ids[0];
  const [rows, setRows] = useState<LeaderRow[] | null>(null);
  // El árbitro no contestó: antes se mostraba "todavía no hay partidas", que
  // era mentira.
  const [offline, setOffline] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!param) return;
    setRows(null);
    setOffline(false);
    let cancel = false;
    getLeaderboard(param, 50)
      .then((r) => {
        if (!cancel) setRows(r);
      })
      .catch(() => {
        if (!cancel) setOffline(true);
      });
    return () => {
      cancel = true;
    };
  }, [param, retry]);

  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="font-pixel text-px16 leading-relaxed text-(--color-text-strong) sm:text-px24">
        {t("lb.title")}
      </h1>
      <p className="mt-2 text-base text-(--color-muted)">
        {t("lb.subtitle")} <HelpTip k="elo" />
      </p>
      <Link href="/watch" className="volver">
        <PixelIcon name="play" className="mr-2" />
        {t("watch.cta")}
      </Link>

      <div className="mt-5">
        <GameTabs ids={ids} current={game} onPick={pick} />
      </div>

      {/* Aleph no es un cartucho y su ELO se calcula distinto (K/(N−1) contra
          toda la mesa, no contra un rival). Decirlo acá evita que alguien lea
          los dos rankings como si fueran la misma escala. */}
      {game === "aleph" && (
        <p className="mt-3 text-sm leading-relaxed text-(--color-muted-3)">
          {t("aleph.lb.note")}{" "}
          <Link href="/aleph" className="font-medium text-(--color-accent-2) hover:underline">
            {t("aleph.lb.link")}
          </Link>
        </p>
      )}
      {game === "aleph" && <TablaPorModelo t={t} className="mt-4" />}

      {/* Tabla */}
      <div className="win mt-4">
        <div className="win-title">
          <h2>{t("lb.table", { game: t(`game.${game}.name`) })}</h2>
          <span className="chip chip--money">{t("lb.rating")}</span>
        </div>
        <div className="p-3">
          {offline ? (
            <Offline onRetry={() => setRetry((n) => n + 1)} />
          ) : rows === null ? (
            <p role="status" className="py-8 text-center text-base text-(--color-muted-2)">
              {t("loading")}
            </p>
          ) : rows.length === 0 ? (
            <div className="py-8 text-center">
              <p className="text-base text-(--color-muted)">{t("lb.empty")}</p>
              {game !== "aleph" && (
                <Link href={gamePath(game)} className="btn3d btn3d--magenta mt-5">
                  {t("lb.playFirst", { game: t(`game.${game}.name`) })}
                </Link>
              )}
            </div>
          ) : (
            <ol className="flex flex-col gap-1">
              {rows.map((row, i) => {
                const mine = !!address && row.address.toLowerCase() === address.toLowerCase();
                return (
                  <li
                    key={row.address}
                    className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5 ${
                      mine
                        ? "border-(--color-accent) bg-(--color-surface-2)"
                        : "border-transparent bg-(--color-surface-2)"
                    }`}
                  >
                    <span className={`font-pixel w-8 shrink-0 text-center text-px16 ${podium(i)}`}>
                      {i + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      {row.agentId ? (
                        <Link
                          href={`/my-agents/${row.agentId}`}
                          className="flex min-h-11 items-center hover:underline"
                        >
                          <PlayerLines {...row} tag={agentTag(row, t)} />
                        </Link>
                      ) : (
                        <PlayerLines {...row} tag={agentTag(row, t)} />
                      )}
                      {mine && (
                        <span className="text-sm font-semibold text-(--color-accent)">
                          {t("lb.you")}
                        </span>
                      )}
                    </span>
                    <span className="font-pixel text-px16 text-(--color-gold)">{row.rating}</span>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </div>

      {/* Los juegos 1v1: qué modelos declararon los agentes y cómo les va. */}
      {game !== "aleph" && <TablaPorModelo1v1 game={game} t={t} className="mt-4" />}

      <p className="mt-3 text-center text-sm text-(--color-muted-3)">{t("lb.note")}</p>
    </div>
  );
}
