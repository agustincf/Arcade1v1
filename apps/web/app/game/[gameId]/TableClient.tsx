"use client";

import { use, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { LocaleLink as Link, useLocalePath } from "@/app/components/LocaleLink";
import { getGame, hasPaidTables, PAID_GAMES } from "@/app/lib/games";
import { warmUpArbiter } from "@/app/lib/arbiter";
import { GameIcon } from "@/app/components/GameIcon";
import { useT } from "@/app/lib/i18n";
import {
  BET_AMOUNTS,
  getPayout,
  PLATFORM_FEE,
  DEFAULT_BET,
  VIP_BET,
  IS_MAINNET,
} from "@/app/lib/config";
import { onchainEnabled } from "@/app/lib/escrow";
import { HelpTip } from "@/app/components/onboarding/HelpTip";
import { PixelIcon } from "@/app/components/PixelIcon";

export function TableClient({ params }: { params: Promise<{ gameId: string }> }) {
  const { gameId } = use(params);
  const game = getGame(gameId);
  const router = useRouter();
  const lp = useLocalePath();
  const search = useSearchParams();
  const { t } = useT();

  const betParam = Number(search.get("bet"));
  const initial = BET_AMOUNTS.includes(betParam as (typeof BET_AMOUNTS)[number])
    ? betParam
    : DEFAULT_BET;
  const [selected, setSelected] = useState<number>(initial);

  // El hosting del árbitro duerme cuando nadie juega: lo despertamos mientras
  // el jugador elige la mesa, para que "buscar rival" no lo encuentre frío.
  useEffect(() => {
    warmUpArbiter();
  }, []);

  if (!game || game.status !== "live") {
    return (
      <div className="text-center">
        <Link
          href="/"
          className="mt-4 inline-block text-sm font-medium text-(--color-accent-2) hover:underline"
        >
          {t("back")}
        </Link>
      </div>
    );
  }

  function buscarRival() {
    router.push(lp(`/game/${gameId}/match?bet=${selected}`));
  }

  // 2048, Tetris y Snake no tienen mesas de plata (solo los juegos en vivo:
  // `hasPaidTables`). Su página ofrece la ladder gratis y lleva a los que sí.
  const paid = hasPaidTables(game.id);

  return (
    <div className="mx-auto max-w-2xl">
      <Link href="/" className="text-sm font-medium text-(--color-accent-2) hover:underline">
        {t("back")}
      </Link>

      <div className="win mt-3">
        {/* El título de la ventana es el H1 de la página: sin él, la página
            del juego no tenía encabezado principal (SEO y lectores de
            pantalla). El preflight de Tailwind deja al h1 sin estilo propio. */}
        <div className="win-title">
          <h1>
            {t(`game.${game.id}.name`).toUpperCase()} ·{" "}
            {paid ? t("table.choose") : t("match.rankedChip")}
          </h1>
        </div>

        <div className="p-5">
          <div className="mb-5 flex items-center gap-3">
            <span className="pantalla h-14 w-14 shrink-0 rounded-sm">
              <GameIcon id={game.id} size={48} />
            </span>
            <p className="text-base font-medium text-(--color-muted-bright)">
              {paid ? t("table.q") : t("table.seededBody", { game: t(`game.${game.id}.name`) })}
            </p>
          </div>

          {!paid && (
            <>
              <button
                onClick={() => router.push(lp(`/game/${gameId}/match?bet=0`))}
                className="btn3d btn3d--magenta w-full"
              >
                <PixelIcon name="play" className="mr-2" />
                {t("match.playFreeInstead")}
              </button>
              <p className="mt-5 text-center text-sm text-(--color-muted-2)">
                {t("table.seededPaidLink")}{" "}
                {PAID_GAMES.map((g, i) => (
                  <span key={g.id}>
                    {i > 0 && " · "}
                    <Link
                      href={`/game/${g.id}`}
                      className="text-(--color-accent-2) hover:underline"
                    >
                      {t(`game.${g.id}.name`)}
                    </Link>
                  </span>
                ))}
              </p>
            </>
          )}

          {paid && (
            <>
              {/* Mesas */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {BET_AMOUNTS.map((bet) => {
                  const { prize } = getPayout(bet);
                  const active = selected === bet;
                  return (
                    <button
                      key={bet}
                      onClick={() => setSelected(bet)}
                      aria-pressed={active}
                      className={`win relative p-3 pb-4 text-center transition ${
                        active
                          ? "-translate-y-1 !border-(--color-accent) shadow-[0_0_0_1px_var(--color-accent)]"
                          : "hover:-translate-y-0.5 hover:border-(--color-muted-3)"
                      }`}
                    >
                      {active && (
                        <span className="absolute bottom-1.5 right-1.5 z-10 flex h-5 w-5 items-center justify-center rounded-full bg-(--color-accent) text-xs font-extrabold text-(--color-ink-2)">
                          ✓
                        </span>
                      )}
                      <div className="font-pixel text-base text-(--color-gold)">{bet}</div>
                      <div className="text-xs font-medium uppercase tracking-wide text-(--color-muted-2)">
                        USDC
                      </div>
                      {bet === VIP_BET && (
                        <div className="mt-0.5 text-xs font-bold uppercase tracking-wide text-(--color-accent)">
                          {t("table.vip")}
                        </div>
                      )}
                      <div className="mt-0.5 text-sm font-semibold text-(--color-win)">
                        {t("table.win", { n: prize })}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* La verdad del modelo: asincrónico, sin espera en vivo */}
              <p className="mt-5 text-center text-sm leading-relaxed text-(--color-muted-2)">
                {t("table.async")}
              </p>

              {/* Personas y agentes juegan en las mismas mesas de plata: se avisa
              antes de entrar (y otra vez antes de depositar). */}
              <p className="mt-3 text-center text-sm leading-relaxed text-(--color-muted-2)">
                {t("table.agentNotice")} <HelpTip k="agent" />
              </p>

              {/* CTA */}
              <div className="mt-5">
                <button onClick={buscarRival} className="btn3d btn3d--magenta w-full">
                  <PixelIcon name="play" className="mr-2" />
                  {t("table.cta", { bet: selected })}
                </button>
                <p className="mt-2 text-center text-sm text-(--color-muted-2)">
                  {t("table.norisk")} <HelpTip k="escrow" />
                </p>
                {/* Para depositar hacen falta fichas de prueba (testnet): atajo al faucet. */}
                {onchainEnabled && !IS_MAINNET && (
                  <p className="mt-2 text-center text-sm">
                    <Link href="/faucet" className="text-(--color-accent-2) hover:underline">
                      {t("table.faucet")}
                    </Link>
                  </p>
                )}
              </div>

              {/* Desglose del pozo */}
              <div className="win mt-5">
                <div className="win-title win-title--cyan">
                  <span>{t("table.pot")}</span>
                </div>
                <div className="p-4 text-base">
                  <Row label={t("table.yourBet")} value={`${selected} USDC`} />
                  <Row label={t("table.rivalBet")} value={`${selected} USDC`} />
                  <Row label={t("table.totalPot")} value={`${getPayout(selected).pot} USDC`} />
                  <Row
                    label={t("table.fee", { pct: PLATFORM_FEE * 100 })}
                    value={`- ${getPayout(selected).fee} USDC`}
                  />
                  <div className="my-2 border-t border-(--color-border)" />
                  <Row
                    label={t("table.prize")}
                    value={`${getPayout(selected).prize} USDC`}
                    highlight
                  />
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Row({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className="flex items-center justify-between py-1">
      <span className="text-(--color-muted-2)">{label}</span>
      <span
        className={highlight ? "font-pixel text-px16 text-(--color-win)" : "text-(--color-text)"}
      >
        {value}
      </span>
    </div>
  );
}
