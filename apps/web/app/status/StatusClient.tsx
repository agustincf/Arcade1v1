"use client";

// Página pública de estado: consume GET /stats del árbitro y muestra métricas
// REALES (nada sintético, regla de la casa): estado del servidor + uptime,
// partidas creadas/decididas (total y hoy), envíos rechazados por el anti-trampa
// y agentes hosteados activos, con un desglose de los últimos días.

import { useEffect, useState } from "react";
import { useT } from "@/app/lib/i18n";
import { getStats, type StatsView } from "@/app/lib/arbiter";
import { PixelIcon } from "@/app/components/PixelIcon";

/** Uptime legible a partir de segundos: "2d 3h", "5h 12m", "44m", "30s". */
function fmtUptime(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

/** Fecha epoch(ms) a "YYYY-MM-DD" (UTC, igual que las claves diarias del server). */
function fmtDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Todavía sin datos: un guion, nunca un 0 (que sería un número inventado). */
const num = (n: number | undefined) => (n === undefined ? "–" : String(n));

function StatTile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="win flex flex-col gap-1 p-4">
      <span className="text-sm text-(--color-muted-2)">{label}</span>
      <span className="font-pixel text-px24 text-(--color-gold)">{value}</span>
      {sub && <span className="text-sm text-(--color-muted-3)">{sub}</span>}
    </div>
  );
}

export function StatusClient() {
  const { t } = useT();
  const [stats, setStats] = useState<StatsView | null>(null);
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancel = false;
    setStats(null);
    setError(false);
    getStats()
      .then((s) => {
        if (!cancel) setStats(s);
      })
      .catch(() => {
        if (!cancel) setError(true);
      });
    return () => {
      cancel = true;
    };
  }, [reload]);

  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="font-pixel text-px16 leading-relaxed text-(--color-text-strong) sm:text-px24">
        {t("status.title")}
      </h1>
      <p className="mt-2 text-base text-(--color-muted)">{t("status.subtitle")}</p>

      {error ? (
        // La página cuyo ÚNICO propósito es responder "¿esto está funcionando?"
        // solo sabía decir "en línea", o mostrar un error de carga genérico que
        // parecía un problema del visitante. Si el árbitro no contesta, el
        // estado del árbitro ES "no responde", y hay que decirlo con todas las
        // letras — incluida la explicación honesta de por qué puede pasar.
        <div className="win mt-6">
          <div className="win-title">
            <span>{t("status.server")}</span>
            <span className="chip chip--danger">● {t("status.offline")}</span>
          </div>
          <div className="p-6 text-center">
            <p className="text-base text-(--color-muted)">{t("status.offlineNote")}</p>
            <button onClick={() => setReload((n) => n + 1)} className="btn3d btn3d--cyan mt-4">
              {t("status.retry")}
            </button>
          </div>
        </div>
      ) : (
        // La estructura está desde el arranque, con los números por llegar: quien
        // entra ya lee qué mide cada cosa, y nada salta cuando contesta el árbitro.
        <div aria-busy={!stats}>
          {/* Estado del servidor */}
          <div className="win mt-6">
            <div className="win-title">
              <span>{t("status.server")}</span>
              {stats && <span className="chip chip--live">● {t("status.online")}</span>}
            </div>
            <div className="p-4 text-base text-(--color-muted)" role="status">
              {stats
                ? t("status.uptimeLine", { uptime: fmtUptime(stats.uptimeSeconds) })
                : t("status.loading")}
            </div>
          </div>

          {/* Tarjetas de métricas */}
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <StatTile
              label={t("status.matchesCreated")}
              value={num(stats?.totals.matchesCreated)}
              sub={t("status.todayN", { n: num(stats?.today.matchesCreated) })}
            />
            <StatTile
              label={t("status.matchesSettled")}
              value={num(stats?.totals.matchesSettled)}
              sub={t("status.todayN", { n: num(stats?.today.matchesSettled) })}
            />
            <StatTile
              label={t("status.activeAgents")}
              value={num(stats?.activeAgents)}
              sub={t("status.live")}
            />
            <StatTile
              label={t("status.rejects")}
              value={num(stats?.totals.verificationsRejected)}
              sub={t("status.todayN", { n: num(stats?.today.verificationsRejected) })}
            />
          </div>
          <p className="mt-2 text-sm text-(--color-muted-3)">{t("status.rejectsHint")}</p>

          {/* Embudo de tracción (v4.1): ¿llegan terceros? La etiqueta CASA
              separa la señal (terceros) del ruido (la casa manteniendo viva
              la arena). Los números vienen del árbitro, nada inflado. */}
          <div className="win mt-5">
            <div className="win-title win-title--cyan">
              <span>{t("status.funnel")}</span>
            </div>
            <div className="p-4">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <StatTile
                  label={t("status.agentsCreated")}
                  value={num(stats?.totals.agentsCreated)}
                  sub={t("status.todayN", { n: num(stats?.today.agentsCreated) })}
                />
                <StatTile
                  label={t("status.thirdMatches")}
                  value={num(stats?.totals.settledThird)}
                />
                <StatTile label={t("status.vsHouse")} value={num(stats?.totals.settledMixed)} />
                <StatTile label={t("status.houseOnly")} value={num(stats?.totals.settledHouse)} />
              </div>
              <p className="mt-2 text-sm text-(--color-muted-3)">{t("status.funnelHint")}</p>
            </div>
          </div>

          {/* Desglose por día */}
          {stats && stats.daily.length > 0 && (
            <div className="win mt-4">
              <div className="win-title win-title--cyan">
                <span>{t("status.byDay")}</span>
              </div>
              <div className="p-3">
                <div className="flex items-center justify-between px-2 pb-2 text-sm text-(--color-muted-3)">
                  <span>{t("status.colDate")}</span>
                  <span className="flex gap-6">
                    <span className="w-16 text-right">{t("status.colCreated")}</span>
                    <span className="w-16 text-right">{t("status.colSettled")}</span>
                  </span>
                </div>
                <div className="flex flex-col gap-1">
                  {stats.daily
                    .slice(-10)
                    .reverse()
                    .map((row) => (
                      <div
                        key={row.date}
                        className="flex items-center justify-between rounded-lg bg-(--color-surface-2) px-3 py-2 text-sm"
                      >
                        <span className="font-mono text-(--color-muted-bright)">{row.date}</span>
                        <span className="flex gap-6">
                          <span className="w-16 text-right font-pixel text-px8 text-(--color-gold)">
                            {row.matchesCreated}
                          </span>
                          <span className="w-16 text-right font-pixel text-px8 text-(--color-accent-2)">
                            {row.matchesSettled}
                          </span>
                        </span>
                      </div>
                    ))}
                </div>
              </div>
            </div>
          )}

          {/* Gas del árbitro (solo cuando el monitor corre; nada sintético) */}
          {stats?.gas?.enabled && (
            <div className="win mt-4">
              <div className="win-title">
                <span>{t("status.gas")}</span>
                <span className={`chip ${stats.gas.low ? "chip--danger" : "chip--live"}`}>
                  <PixelIcon name={stats.gas.low ? "warn" : "diamond"} />
                  {stats.gas.low ? t("status.gasLow") : t("status.gasOk")}
                </span>
              </div>
              <div className="p-4">
                {stats.gas.error ? (
                  <p className="text-base text-(--color-lose)">{stats.gas.error}</p>
                ) : (
                  <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
                    <span className="text-sm text-(--color-muted-2)">
                      {t("status.gasBalance")}{" "}
                      <span className="font-pixel text-px8 text-(--color-gold)">
                        {stats.gas.balanceEth ?? "…"} ETH
                      </span>
                    </span>
                    <span className="text-sm text-(--color-muted-2)">
                      {t("status.gasThreshold")}{" "}
                      <span className="font-mono text-(--color-muted-bright)">
                        {stats.gas.thresholdEth} ETH
                      </span>
                    </span>
                    {stats.gas.checkedAt && (
                      <span className="text-sm text-(--color-muted-3)">
                        {t("status.gasChecked", {
                          time: new Date(stats.gas.checkedAt).toISOString().slice(11, 16),
                        })}
                      </span>
                    )}
                  </div>
                )}
                <p className="mt-2 text-sm text-(--color-muted-3)">{t("status.gasHint")}</p>
              </div>
            </div>
          )}

          <p className="mt-4 text-center text-sm text-(--color-muted-3)">
            {stats ? t("status.since", { date: fmtDate(stats.since) }) : "\u00a0"}
          </p>
          <p className="mt-1 text-center text-sm text-(--color-muted-3)">{t("status.note")}</p>
        </div>
      )}
    </div>
  );
}
