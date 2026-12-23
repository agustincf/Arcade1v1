"use client";

import { useState } from "react";
import { LocaleLink as Link } from "@/app/components/LocaleLink";
import { HOME_GAMES } from "@/app/lib/games";
import { GameIcon } from "@/app/components/GameIcon";
import { PixelIcon } from "@/app/components/PixelIcon";
import { Dialog } from "@/app/components/Dialog";
import { useT } from "@/app/lib/i18n";
import { gamePath } from "@/app/lib/gamePath";

/** Las dos puertas de la portada: crear un agente o probar los juegos, y nada
 *  más. El stake se elige en la mesa de cada juego (con premio a la vista), así
 *  que acá no compite con la decisión principal. */
export function BetQuickPlay() {
  const { t } = useT();
  const [picking, setPicking] = useState(false);
  // Mismo orden que la grilla de la portada: el juego destacado primero.
  const live = HOME_GAMES.filter((g) => g.status === "live");

  return (
    <>
      <div className="mt-7 flex flex-col items-center justify-center gap-3 sm:flex-row sm:gap-4 lg:justify-start">
        <Link href="/build" className="btn3d btn3d--magenta whitespace-nowrap">
          <PixelIcon name="agent" className="mr-2" />
          {t("build.cta")}
        </Link>
        <span className="rotulo flex items-center gap-3 text-(--color-muted-3)">
          <span aria-hidden className="h-px w-10 bg-(--color-border) sm:hidden" />
          {t("hero.or")}
          <span aria-hidden className="h-px w-10 bg-(--color-border) sm:hidden" />
        </span>
        <button
          type="button"
          onClick={() => setPicking(true)}
          className="btn3d btn3d--cyan whitespace-nowrap"
        >
          <PixelIcon name="gamepad" className="mr-2" />
          {t("free.btn")}
        </button>
      </div>
      {picking && (
        <Dialog title={t("quick.titleFree")} onClose={() => setPicking(false)}>
          {/* "Probar gratis" va a la LADDER GRATIS (bet=0): rival real + ELO,
              sin depósito. El modo práctica offline sigue vivo en ?free=1. */}
          <div className="grid grid-cols-1 gap-3">
            {live.map((g) => (
              <Link
                key={g.id}
                href={`${gamePath(g.id)}/match?bet=0`}
                className="win flex items-center gap-3 p-2 pr-3 transition hover:-translate-y-0.5 hover:border-(--color-accent)"
              >
                <span className="pantalla h-10 w-10 shrink-0 rounded-sm">
                  <GameIcon id={g.id} size={32} />
                </span>
                <span className="font-pixel text-px8 leading-relaxed text-(--color-text)">
                  {t(`game.${g.id}.name`)}
                </span>
              </Link>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setPicking(false)}
            className="btn3d btn3d--cyan mt-4 w-full"
          >
            {t("cancel")}
          </button>
        </Dialog>
      )}
    </>
  );
}
