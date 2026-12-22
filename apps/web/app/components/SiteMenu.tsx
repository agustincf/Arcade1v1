"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { LocaleLink as Link } from "@/app/components/LocaleLink";
import { LanguageSelector } from "@/app/components/LanguageSelector";
import { SoundToggle } from "@/app/components/SoundToggle";
import { useT } from "@/app/lib/i18n";
import { stripLocale } from "@/app/lib/localePath";

/** Las secciones del sitio, con el camino del agente primero. */
export const SECTIONS = [
  { href: "/agents", key: "nav.agents" },
  { href: "/leaderboard", key: "nav.ranking" },
  { href: "/watch", key: "nav.watch" },
  { href: "/aleph", key: "nav.aleph" },
  { href: "/my-agents", key: "nav.myagents" },
] as const;

/** ¿Este link es la sección donde estoy parado? (para aria-current) */
export function useCurrent() {
  const path = stripLocale(usePathname());
  return (href: string) =>
    path === href ? "page" : path.startsWith(`${href}/`) ? "true" : undefined;
}

/** Menú de celular y tablet. Antes las secciones solo estaban en el pie: había
 *  que bajar toda la portada para encontrar el ranking o la doc de agentes. El
 *  idioma y el sonido entran acá en celular, y así todo lo de la cabecera mide
 *  44 px sin salirse de una pantalla de 320. */
export function SiteMenu() {
  const { t } = useT();
  const path = usePathname();
  const current = useCurrent();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    }
    function onDown(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  return (
    <div ref={root} className="lg:hidden">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls="menu-sitio"
        aria-label={t("menu")}
        onClick={() => setOpen((o) => !o)}
        className="flex h-11 w-11 items-center justify-center rounded-md text-(--color-text) transition hover:bg-(--color-surface-2)"
      >
        {/* Tres barras pixel; abiertas, la del medio se retira. */}
        <svg
          viewBox="0 0 9 9"
          shapeRendering="crispEdges"
          className="h-[18px] w-[18px]"
          aria-hidden
        >
          <path
            fill="currentColor"
            d={open ? "M0 1h9v1H0zM0 7h9v1H0z" : "M0 1h9v1H0zM0 4h9v1H0zM0 7h9v1H0z"}
          />
        </svg>
      </button>
      <div
        id="menu-sitio"
        hidden={!open}
        className="absolute inset-x-0 top-full border-b border-(--color-border) bg-(--color-ink) px-4 py-2"
      >
        <ul className="grid grid-cols-2 gap-x-4">
          {SECTIONS.map((s) => (
            <li key={s.href}>
              <Link
                href={s.href}
                aria-current={current(s.href)}
                className="flex min-h-12 items-center text-base font-semibold text-(--color-muted-bright) hover:text-(--color-text-strong) aria-[current]:text-(--color-accent)"
              >
                {t(s.key)}
              </Link>
            </li>
          ))}
        </ul>
        <div className="mt-1 flex items-center justify-between border-t border-(--color-border) pt-1 sm:hidden">
          <LanguageSelector />
          <SoundToggle />
        </div>
      </div>
    </div>
  );
}
