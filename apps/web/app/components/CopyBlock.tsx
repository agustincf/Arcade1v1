"use client";

import { useRef, useState } from "react";
import { useT } from "@/app/lib/i18n";

/** Bloque de texto o código sobre el negro oficial (token ink), con un botón
 *  para copiarlo entero. Si el navegador bloquea el portapapeles, deja el texto
 *  seleccionado: así ⌘C / Ctrl+C lo copia igual. */
export function CopyBlock({
  text,
  label,
  wrap = false,
  maxHeight = false,
}: {
  text: string;
  /** Qué es el bloque, para quien lo escucha en vez de verlo. */
  label: string;
  /** Prosa (un pedido) en vez de código: corta las líneas en vez de scrollear. */
  wrap?: boolean;
  /** Código largo: scrollea adentro en vez de estirar la página. */
  maxHeight?: boolean;
}) {
  const { t } = useT();
  const [state, setState] = useState<"idle" | "copied" | "manual">("idle");
  const pre = useRef<HTMLPreElement>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      const range = document.createRange();
      range.selectNodeContents(pre.current!);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      setState("manual");
    }
    setTimeout(() => setState("idle"), 2200);
  }

  return (
    // Un pedido va entero y con el botón debajo, a lo ancho; el código, con el
    // botón en la esquina y su propio scroll.
    <div className={wrap ? "overflow-hidden rounded-lg bg-(--color-ink)" : "relative"}>
      <pre
        ref={pre}
        // Con foco propio, el código que no entra se recorre con las flechas.
        tabIndex={0}
        role="group"
        aria-label={label}
        className={`rounded-lg bg-(--color-ink) p-4 font-mono text-[13px] leading-6 text-(--color-muted-bright) ${
          wrap ? "wrap-anywhere whitespace-pre-wrap" : "overflow-x-auto pt-14 sm:pt-4 sm:pr-28"
        } ${maxHeight ? "max-h-[26rem] overflow-y-auto" : ""}`}
      >
        <code>{text}</code>
      </pre>
      <button
        type="button"
        onClick={copy}
        aria-label={`${t("copy")}: ${label}`}
        className={`min-h-11 min-w-11 border-(--color-border) bg-(--color-surface-2) px-3.5 text-sm font-semibold text-(--color-muted-bright) transition hover:bg-(--color-surface-3) hover:text-(--color-text-strong) ${
          wrap ? "w-full border-t" : "absolute top-1.5 right-1.5 rounded-md border"
        }`}
      >
        {t(state === "copied" ? "copied" : state === "manual" ? "copyManual" : "copy")}
      </button>
      <span role="status" className="sr-only">
        {state === "copied" ? t("copied") : state === "manual" ? t("copyManual") : ""}
      </span>
    </div>
  );
}
