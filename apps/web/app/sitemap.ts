import type { MetadataRoute } from "next";
import { SITE } from "./lib/seo";
import { GAMES } from "./lib/games";
import { LANGS } from "./lib/i18n-dict";
import { localePath } from "./lib/localePath";
import { gamePath } from "./lib/gamePath";

type Freq = MetadataRoute.Sitemap[number]["changeFrequency"];

const ROUTES: { path: string; priority: number; freq: Freq }[] = [
  { path: "/", priority: 1, freq: "daily" },
  // /build es el CTA principal (crear un agente sin código); /agents el diferenciador.
  { path: "/build", priority: 0.9, freq: "weekly" },
  { path: "/agents", priority: 0.9, freq: "weekly" },
  { path: "/leaderboard", priority: 0.7, freq: "daily" },
  // Aleph: el formato multi-agente. La sala individual (/aleph/<id>) NO va al
  // sitemap: dura 90 días, se descubre desde acá y el sitemap no depende del
  // árbitro. Sí es indexable, con su propia tarjeta ([roomId]/layout.tsx).
  { path: "/aleph", priority: 0.7, freq: "daily" },
  { path: "/agents/start", priority: 0.7, freq: "weekly" },
  // La oferta para quien organiza eventos (universidades, bootcamps, hackathons).
  { path: "/events", priority: 0.7, freq: "monthly" },
  { path: "/watch", priority: 0.6, freq: "daily" },
  // /status es público a propósito (métricas de transparencia del árbitro).
  { path: "/status", priority: 0.4, freq: "daily" },
  { path: "/terms", priority: 0.3, freq: "monthly" },
  ...GAMES.filter((g) => g.status === "live").map((g) => ({
    path: gamePath(g.id),
    priority: 0.8,
    freq: "weekly" as Freq,
  })),
];

export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  const abs = (p: string) => `${SITE.url}${p === "/" ? "" : p}`;
  // Una entrada por ruta (URL inglesa = x-default), con las 3 variantes por
  // idioma como alternates para que Google indexe cada idioma.
  return ROUTES.map(({ path, priority, freq }) => ({
    url: abs(path),
    lastModified: now,
    changeFrequency: freq,
    priority,
    alternates: {
      languages: {
        ...Object.fromEntries(LANGS.map((l) => [l, abs(localePath(l, path))])),
        // El comentario de arriba decía "URL inglesa = x-default", pero el
        // x-default nunca se emitía: el sitemap salía con 4 hreflang por URL y
        // ninguno declaraba a quién servirle a un visitante cuyo idioma no
        // tenemos. Verificado con curl contra producción el 2026-08-09.
        "x-default": abs(path),
      },
    },
  }));
}
