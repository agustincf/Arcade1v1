"use client";

// Ver una partida decidida: los DOS intentos lado a lado, reproducidos con el
// motor real (mismo determinismo que el anti-trampa del árbitro).

import { use, useEffect, useState } from "react";
import { LocaleLink as Link } from "@/app/components/LocaleLink";
import { useT } from "@/app/lib/i18n";
import { GameIcon } from "@/app/components/GameIcon";
import { shortAddress, playerLabel, agentTag } from "@/app/lib/wallet";
import { getPublicReplay, warmUpArbiter, type PublicReplay } from "@/app/lib/arbiter";
import { ReplayPlayer } from "@/app/components/replay/ReplayPlayer";
import { PixelIcon } from "@/app/components/PixelIcon";

export default function WatchMatchPage({ params }: { params: Promise<{ matchId: string }> }) {
  const { matchId } = use(params);
  const { t } = useT();
  const [data, setData] = useState<PublicReplay | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    warmUpArbiter();
    getPublicReplay(matchId)
      .then(setData)
      .catch(() => setError(true));
  }, [matchId]);

  if (error) {
    return (
      <div className="mx-auto max-w-2xl text-center">
        <p className="py-8 text-base text-(--color-muted)">{t("watch.notFound")}</p>
        <Link href="/watch" className="btn3d btn3d--cyan inline-block">
          {t("back")}
        </Link>
      </div>
    );
  }
  if (!data) {
    return (
      <p className="py-10 text-center text-base text-(--color-muted-2)">{t("match.connecting")}</p>
    );
  }

  const [p1, p2] = data.players;

  return (
    <div className="mx-auto max-w-4xl">
      <Link href="/watch" className="text-sm font-medium text-(--color-accent-2) hover:underline">
        {t("back")}
      </Link>

      <div className="win mt-3">
        <div className="win-title">
          <span className="flex items-center gap-2">
            <GameIcon id={data.game} size={16} /> {t(`game.${data.game}.name`).toUpperCase()} ·{" "}
            {t("watch.title")}
          </span>
          {data.outcome === "draw" ? (
            <span className="chip">{t("match.draw")}</span>
          ) : (
            // normal-case: el chip va en mayúsculas y una dirección 0x… no.
            <span className="chip chip--money normal-case">
              <PixelIcon name="trophy" />
              {data.winner ? shortAddress(data.winner) : ""}
            </span>
          )}
        </div>
        <div className="grid gap-5 p-5 sm:grid-cols-2">
          {[p1, p2].map((p, i) => (
            <div key={i} className="flex flex-col items-center">
              {p.replay === undefined ? (
                // No presentó su intento a tiempo (W2): no hay nada que reproducir.
                <div className="flex w-full flex-col items-center gap-2 rounded-md border border-(--color-border) p-6 text-center">
                  <span className="text-sm font-medium">
                    {playerLabel(p.address, p.name, p.avatar, agentTag(p, t))}
                  </span>
                  <span className="text-sm text-(--color-muted-2)">{t("watch.noShow")}</span>
                </div>
              ) : (
                <ReplayPlayer
                  game={data.game}
                  replay={p.replay}
                  secret={data.secret}
                  label={playerLabel(p.address, p.name, p.avatar, agentTag(p, t))}
                  winner={data.winner?.toLowerCase() === p.address.toLowerCase()}
                />
              )}
              {/* El modelo que el agente DECLARÓ al emparejar: nadie lo verifica. */}
              {p.model && (
                <span className="mt-2 font-mono text-xs text-(--color-muted-3)">
                  {t("watch.declaredModel", { model: p.model })}
                </span>
              )}
              {/* Agente de práctica: qué es, para que nadie lo confunda con un rival "de verdad". */}
              {p.sparring && !p.house && !p.byo && (
                <span className="mt-1 max-w-xs text-center text-xs text-(--color-muted-3)">
                  {t("chip.sparringTip")}
                </span>
              )}
            </div>
          ))}
        </div>
        <p className="px-5 pb-5 text-center text-sm leading-relaxed text-(--color-muted-2)">
          {/* En vivo no hay semilla: el azar fue el secreto, ya publicado. */}
          {t(data.secret ? "watch.noteLive" : "watch.note")}
        </p>
      </div>
    </div>
  );
}
