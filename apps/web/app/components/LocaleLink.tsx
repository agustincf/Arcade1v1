"use client";

import Link, { useLinkStatus } from "next/link";
import { type ComponentProps } from "react";
import { createPortal } from "react-dom";
import { useT } from "@/app/lib/i18n";
import { localePath } from "@/app/lib/localePath";

/** Igual que next/link pero prefija los href internos con el idioma activo.
 *  Swap directo: `import { LocaleLink as Link } from "@/app/components/LocaleLink"`. */
export function LocaleLink({ href, children, ...rest }: ComponentProps<typeof Link>) {
  const { lang } = useT();
  const h = typeof href === "string" ? localePath(lang, href) : href;
  return (
    <Link href={h} {...rest}>
      {children}
      <NavigationBar />
    </Link>
  );
}

/** Barra arriba de todo mientras llega la página que se tocó. Reemplaza al
 *  `loading.tsx` de la raíz: con él, el servidor mandaba cada página con un
 *  "cargando…" en el <main> y el contenido escondido al final del HTML, que solo
 *  aparecía con JavaScript (quien lee sin JavaScript no veía nada, y la página
 *  saltaba al cargar). Aparece recién a los 150 ms: si la página llega antes, no
 *  parpadea. */
function NavigationBar() {
  const { pending } = useLinkStatus();
  const { t } = useT();
  if (!pending) return null;
  return createPortal(
    <div className="barra-nav" role="status">
      <span className="sr-only">{t("loading")}</span>
    </div>,
    document.body,
  );
}

/** Para router.push imperativo: `const lp = useLocalePath(); router.push(lp("/x"))`. */
export function useLocalePath() {
  const { lang } = useT();
  return (path: string) => localePath(lang, path);
}
