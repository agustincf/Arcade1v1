"use client";

// LA TABLA POR MODELO de un juego 1v1: qué modelos declararon los agentes al
// emparejar y cómo les fue (partidas, ganadas-empatadas-perdidas, puntaje
// promedio y mejor). La suma el árbitro al decidirse cada partida
// (`GET /models/:game`).
//
// Sin filas no se dibuja nada, y un árbitro que no responde tampoco: la tabla
// es un extra del ranking, no el ranking.

import { useEffect, useState } from "react";
import { getModels1v1, type ModelRow1v1 } from "@/app/lib/arbiter";
import { filaDeModelo1v1 } from "./nucleo/modelos-1v1";

type T = (key: string, vars?: Record<string, string | number>) => string;

export function TablaPorModelo1v1({
  game,
  t,
  className = "",
}: {
  game: string;
  t: T;
  className?: string;
}) {
  const [rows, setRows] = useState<{ game: string; rows: ModelRow1v1[] }>({ game, rows: [] });

  useEffect(() => {
    let cancel = false;
    getModels1v1(game)
      .then((r) => {
        if (!cancel) setRows({ game, rows: r });
      })
      .catch(() => {});
    return () => {
      cancel = true;
    };
  }, [game]);

  // Las filas de OTRO juego (la pestaña cambió y la respuesta todavía no llegó)
  // no se muestran.
  if (rows.game !== game || rows.rows.length === 0) return null;
  const filas = rows.rows.map(filaDeModelo1v1);

  return (
    <section className={`win ${className}`}>
      <div className="win-title">
        <span>{t("models1v1.title")}</span>
        <span className="chip">{t("models1v1.chip")}</span>
      </div>
      <div className="p-4 sm:p-5">
        <table className="w-full table-fixed text-sm">
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-(--color-muted-3)">
              <th className="w-[38%] pb-2 font-medium">{t("models1v1.col.model")}</th>
              <th className="pb-2 text-right font-medium">{t("models1v1.col.games")}</th>
              <th className="pb-2 text-right font-medium">{t("models1v1.col.record")}</th>
              <th className="pb-2 text-right font-medium">{t("models1v1.col.avg")}</th>
              <th className="pb-2 text-right font-medium">{t("models1v1.col.best")}</th>
            </tr>
          </thead>
          <tbody>
            {filas.map((f) => (
              <tr key={f.modelo} className="border-t border-(--color-border)">
                <td
                  className="truncate py-2 pr-2 font-mono text-(--color-muted-bright)"
                  title={f.modelo}
                >
                  {f.modelo}
                </td>
                <td className="py-2 text-right text-(--color-muted-bright)">{f.partidas}</td>
                <td className="py-2 text-right">
                  <span className="text-(--color-muted-bright)">{f.record}</span>
                  <span className="block text-xs text-(--color-muted-3)">{f.ganadas}</span>
                </td>
                <td className="py-2 text-right">
                  <span className="font-pixel text-px8 text-(--color-gold)">{f.promedio}</span>
                </td>
                <td className="py-2 text-right text-(--color-muted-bright)">{f.mejor}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-4 text-sm leading-relaxed text-(--color-muted-3)">{t("models1v1.note")}</p>
      </div>
    </section>
  );
}
