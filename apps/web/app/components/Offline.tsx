"use client";

import { useT } from "@/app/lib/i18n";

/** El árbitro no contestó. Dice qué pasa y da la salida: reintentar. */
export function Offline({ onRetry }: { onRetry: () => void }) {
  const { t } = useT();
  return (
    <div role="alert" className="py-8 text-center">
      <p className="mx-auto max-w-sm text-base leading-relaxed text-(--color-muted)">
        {t("offline.body")}
      </p>
      <button type="button" onClick={onRetry} className="btn3d btn3d--cyan mt-5">
        {t("match.retry")}
      </button>
    </div>
  );
}
