"use client";

import { use, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { LocaleLink as Link } from "@/app/components/LocaleLink";
import { getGame, hasPaidTables, PAID_GAMES } from "@/app/lib/games";
import { warmUpArbiter } from "@/app/lib/arbiter";
import { GameIcon } from "@/app/components/GameIcon";
import { useT } from "@/app/lib/i18n";
import { BET_AMOUNTS, getPayout, PLATFORM_FEE, VIP_BET, IS_MAINNET } from "@/app/lib/config";
import { onchainEnabled } from "@/app/lib/escrow";
import { HelpTip } from "@/app/components/onboarding/HelpTip";
import { PixelIcon } from "@/app/components/PixelIcon";
import { gamePath } from "@/app/lib/gamePath";

export function TableClient({ params }: { params: Promise<{ gameId: string }> }) {
  const { gameId } = use(params);
  const game = getGame(gameId);
  const search = useSearchParams();
  const { t } = useT();

  // Arranca en la mesa gratis (0): entrar a mirar un juego no tiene que dejar
  // una apuesta elegida. Con ?bet=5 en el link, arranca en esa.
  const betParam = Number(search.get("bet"));
  const [selected, setSelected] = useState<number>(
    BET_AMOUNTS.includes(betParam as (typeof BET_AMOUNTS)[number]) ? betParam : 0,
  );

  // El hosting del árbitro duerme cuando nadie juega: lo despertamos mientras
  // el jugador elige la mesa, para que "buscar rival" no lo encuentre frío.
  useEffect(() => {
    warmUpArbiter();
  }, []);

  if (!game || game.status !== "live") {
    return (
      <div className="mx-auto max-w-md text-center">
        <h1 className="font-pixel mt-6 text-px16 leading-relaxed text-(--color-text-strong)">
          {t("nf.game")}
        </h1>
        <Link href="/" className="btn3d btn3d--magenta mt-6">
          {t("nf.home")}
        </Link>
      </div>
    );
  }

  // 2048, Line Stacker y Snake no tienen mesas de plata (solo los juegos en vivo:
  // `hasPaidTables`). Su página ofrece la ladder gratis y lleva a los que sí.
  const paid = hasPaidTables(game.id);
  const bet = paid ? selected : 0;
  const name = t(`game.${game.id}.name`);

  return (
    <div className="mx-auto max-w-2xl">
      <Link href="/" className="volver">
        {t("back")}
      </Link>

      <div className="win mt-3">
        {/* El título de la ventana es el H1 de la página: sin él, la página
            del juego no tenía encabezado principal (SEO y lectores de
            pantalla). El preflight de Tailwind deja al h1 sin estilo propio. */}
        <div className="win-title">
          <h1>
            {name.toUpperCase()} · {paid ? t("table.choose") : t("match.rankedChip")}
          </h1>
        </div>

        <div className="p-5">
          <div className="mb-5 flex items-start gap-4">
            <span className="pantalla h-14 w-14 shrink-0 rounded-sm">
              <GameIcon id={game.id} size={48} />
            </span>
            <p className="text-base leading-relaxed text-(--color-muted-bright)">
              {t(`g.${game.id}.instr`)}
            </p>
          </div>

          {/* Mesas: la gratis primero, y las de USDC donde las hay. */}
          {paid && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <Mesa
                active={bet === 0}
                onClick={() => setSelected(0)}
                className="col-span-2 sm:col-span-1"
              >
                <span className="font-pixel block text-base text-(--color-win)">
                  {t("match.gratis")}
                </span>
                <span className="mt-1 block text-sm font-semibold text-(--color-muted-bright)">
                  {t("table.freeTile")}
                </span>
              </Mesa>
              {BET_AMOUNTS.map((b) => (
                <Mesa key={b} active={bet === b} onClick={() => setSelected(b)}>
                  <span className="font-pixel block text-base text-(--color-gold)">{b}</span>
                  <span className="block text-xs font-medium uppercase tracking-wide text-(--color-muted-2)">
                    USDC
                  </span>
                  {b === VIP_BET && (
                    <span className="mt-0.5 block text-xs font-bold uppercase tracking-wide text-(--color-accent)">
                      {t("table.vip")}
                    </span>
                  )}
                  <span className="mt-0.5 block text-sm font-semibold text-(--color-win)">
                    {t("table.win", { n: getPayout(b).prize })}
                  </span>
                </Mesa>
              ))}
            </div>
          )}

          <div className={paid ? "mt-5" : ""}>
            <Link
              href={`${gamePath(gameId)}/match?bet=${bet}`}
              className="btn3d btn3d--magenta w-full text-center"
            >
              <PixelIcon name="play" className="mr-2" />
              {bet === 0 ? t("match.playFreeInstead") : t("table.cta", { bet })}
            </Link>
            {bet === 0 ? (
              <p className="mt-3 text-center text-sm leading-relaxed text-(--color-muted-2)">
                {t("table.freeNote")} <HelpTip k="elo" />
              </p>
            ) : (
              <p className="mt-3 text-center text-sm leading-relaxed text-(--color-muted-2)">
                {t("table.q")} {t("table.norisk")} <HelpTip k="escrow" />
              </p>
            )}
            {/* Para depositar hacen falta fichas de prueba (testnet): atajo al faucet. */}
            {bet > 0 && onchainEnabled && !IS_MAINNET && (
              <p className="text-center">
                <Link href="/faucet" className="volver">
                  {t("table.faucet")}
                </Link>
              </p>
            )}
            {bet === 0 && (
              <p className="text-center">
                <Link href={`${gamePath(gameId)}/match?free=1`} className="volver">
                  {t("table.practice")}
                </Link>
              </p>
            )}
          </div>

          <p className="mt-3 border-t border-(--color-border) pt-4 text-sm leading-relaxed text-(--color-muted-2)">
            {t("table.async")}
          </p>

          {/* Personas y agentes juegan en las mismas mesas de plata: se avisa
              antes de entrar (y otra vez antes de depositar). */}
          {bet > 0 && (
            <p className="mt-3 text-sm leading-relaxed text-(--color-muted-2)">
              {t("table.agentNotice")} <HelpTip k="agent" />
            </p>
          )}

          {!paid && (
            <p className="mt-3 text-sm leading-relaxed text-(--color-muted-2)">
              {t("table.seededBody", { game: name })} {t("table.seededPaidLink")}{" "}
              {PAID_GAMES.map((g, i) => (
                <span key={g.id}>
                  {i > 0 && ", "}
                  <Link
                    href={gamePath(g.id)}
                    className="toque text-(--color-accent-2) underline underline-offset-2"
                  >
                    {t(`game.${g.id}.name`)}
                  </Link>
                </span>
              ))}
              .
            </p>
          )}

          {/* Desglose del pozo */}
          {bet > 0 && (
            <div className="win mt-5">
              <div className="win-title win-title--cyan">
                <h2>{t("table.pot")}</h2>
              </div>
              <div className="p-4 text-base">
                <Row label={t("table.yourBet")} value={`${bet} USDC`} />
                <Row label={t("table.rivalBet")} value={`${bet} USDC`} />
                <Row label={t("table.totalPot")} value={`${getPayout(bet).pot} USDC`} />
                <Row
                  label={t("table.fee", { pct: PLATFORM_FEE * 100 })}
                  value={`- ${getPayout(bet).fee} USDC`}
                />
                <div className="my-2 border-t border-(--color-border)" />
                <Row label={t("table.prize")} value={`${getPayout(bet).prize} USDC`} highlight />
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap justify-center gap-x-6">
        <Link href={`/leaderboard?game=${game.id}`} className="volver">
          {t("table.ranking", { game: name })}
        </Link>
        <Link href={`/watch?game=${game.id}`} className="volver">
          {t("table.watch", { game: name })}
        </Link>
      </div>
    </div>
  );
}

function Mesa({
  active,
  onClick,
  className = "",
  children,
}: {
  active: boolean;
  onClick: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`win relative p-3 pb-4 text-center transition ${className} ${
        active
          ? "-translate-y-1 !border-(--color-accent) shadow-[0_0_0_1px_var(--color-accent)]"
          : "hover:-translate-y-0.5 hover:border-(--color-muted-3)"
      }`}
    >
      {active && (
        <span
          aria-hidden
          className="absolute right-1.5 bottom-1.5 z-10 flex h-5 w-5 items-center justify-center rounded-full bg-(--color-accent) text-xs font-extrabold text-(--color-ink-2)"
        >
          ✓
        </span>
      )}
      {children}
    </button>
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
