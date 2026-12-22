"use client";

// Glosario en contexto: un término con subrayado punteado que, al tocarlo,
// abre una ventanita con la explicación sin jerga. Para que "seed", "ELO" o
// "escrow" no espanten al usuario de a pie.

import { useEffect, useId, useRef, useState } from "react";
import { useT } from "@/app/lib/i18n";

export function HelpTip({ k }: { k: string }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const id = useId();
  const box = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    // Cerca de un borde, centrada en el término, se salía de la pantalla.
    const el = tip.current;
    if (el) {
      const r = el.getBoundingClientRect();
      const margin = 8;
      const dx =
        r.left < margin
          ? margin - r.left
          : r.right > document.documentElement.clientWidth - margin
            ? document.documentElement.clientWidth - margin - r.right
            : 0;
      if (dx) el.style.marginLeft = `${dx}px`;
    }
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <span ref={box} className="relative inline-block">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        className="toque cursor-help border-b border-dotted border-(--color-accent-2) text-(--color-accent-2)"
      >
        {t(`gloss.${k}.term`)}
      </button>
      {open && (
        <span
          ref={tip}
          id={id}
          role="note"
          className="win absolute bottom-full left-1/2 z-40 mb-2 block w-64 max-w-[calc(100vw-1rem)] -translate-x-1/2 p-3 text-left text-sm font-normal normal-case leading-relaxed text-(--color-muted-bright)"
        >
          <span className="font-pixel block text-px8 text-(--color-gold)">
            {t(`gloss.${k}.term`)}
          </span>
          <span className="mt-1 block">{t(`gloss.${k}.def`)}</span>
        </span>
      )}
    </span>
  );
}
