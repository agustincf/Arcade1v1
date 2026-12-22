"use client";

import { useEffect, useState } from "react";
import { GameIcon } from "@/app/components/GameIcon";
import { useT } from "@/app/lib/i18n";

/** El juego elegido, en la URL (`?game=tetris`): así se puede compartir el
 *  ranking o las partidas de UN juego, y "atrás" vuelve a donde estabas. `null`
 *  hasta leer la URL, para no pedir primero los datos del juego equivocado. */
export function useGameParam(valid: string[], fallback: string) {
  const [game, setGame] = useState<string | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("game");
    setGame(q && valid.includes(q) ? q : fallback);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  function pick(id: string) {
    setGame(id);
    const url = new URL(window.location.href);
    if (id === fallback) url.searchParams.delete("game");
    else url.searchParams.set("game", id);
    window.history.replaceState(window.history.state, "", url);
  }
  return [game, pick] as const;
}

/** Selector de juego del ranking y del espectador. */
export function GameTabs({
  ids,
  current,
  onPick,
  allLabel,
}: {
  ids: string[];
  current: string | null;
  onPick: (id: string) => void;
  /** Texto de la opción "all", si `ids` la trae. */
  allLabel?: string;
}) {
  const { t } = useT();
  return (
    <div role="group" aria-label={t("tabs.game")} className="flex flex-wrap gap-2">
      {ids.map((id) => (
        <button
          key={id}
          type="button"
          onClick={() => onPick(id)}
          aria-pressed={current === id}
          className={`flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-md border px-3 text-sm font-semibold transition ${
            current === id
              ? "border-(--color-accent) bg-(--color-accent) text-(--color-ink-2)"
              : "border-(--color-border) bg-(--color-surface) text-(--color-muted-bright) hover:border-(--color-muted-3)"
          }`}
        >
          {id !== "all" && (
            // El sprite va sobre su pantallita de tinta: en la opción activa
            // (coral) el invader coral desaparecía.
            <span className="rounded-[2px] bg-(--color-ink) p-0.5 leading-none">
              <GameIcon id={id} size={16} />
            </span>
          )}
          {id === "all" ? allLabel : t(`game.${id}.name`)}
        </button>
      ))}
    </div>
  );
}
