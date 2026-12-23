import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { internalGamePath, renamedGameTarget } from "./app/lib/gamePath";

// Portero (Next 16 "proxy" = middleware). Tres responsabilidades, en orden:
//  1) Geobloqueo configurable (BLOCKED_COUNTRIES) — para cuando se opere con
//     dinero real; si está vacío, no bloquea nada.
//  2) Markdown para agentes: con `Accept: text/markdown`, la portada y /agents
//     devuelven llms.txt.
//  3) Ruteo por idioma: español/francés viven en /es|/fr; inglés en /
//     (x-default). Los prefijos se reescriben a la ruta real seteando x-lang y
//     x-bare-path (los lee getLang y el <head> del layout); las rutas sin
//     prefijo redirigen al idioma preferido (cookie → Accept-Language) o sirven
//     inglés. /hi (el hindi se quitó el 2026-09-24) redirige para siempre
//     a la misma ruta en inglés, así no se rompen links viejos.
const BLOCKED = (process.env.BLOCKED_COUNTRIES || "")
  .split(",")
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);

const LOCALES = ["es", "fr"] as const; // inglés = sin prefijo
type Prefixed = (typeof LOCALES)[number];

/** Elige el idioma a servir. Pura (cookie + header) para poder testearla: acá
 *  vivía un bug que nadie tenía cómo agarrar. */
export function pickLang(
  cookie: string | undefined,
  acceptLanguage: string | null,
): "en" | Prefixed {
  // El inglés no lleva prefijo, así que NO está en LOCALES — y por eso la cookie
  // "en" no se reconocía: caía al Accept-Language del navegador y devolvía un
  // 307 a /es|/fr. Resultado: desde un navegador en español o francés
  // era IMPOSIBLE dejar la web en inglés; cada link volvía al idioma local.
  // La elección explícita del usuario siempre le gana al header del navegador.
  if (cookie === "en") return "en";
  if (cookie && (LOCALES as readonly string[]).includes(cookie)) return cookie as Prefixed;
  const first = (acceptLanguage ?? "").split(",")[0]?.trim().slice(0, 2).toLowerCase();
  if (first && (LOCALES as readonly string[]).includes(first)) return first as Prefixed;
  return "en";
}

/** Idiomas que ya no existen: su prefijo redirige (301) a la misma ruta en
 *  inglés. Devuelve la ruta destino, o null si no es un prefijo retirado. */
const RETIRED = ["hi"] as const;
export function retiredLocaleTarget(pathname: string): string | null {
  const seg = pathname.split("/")[1];
  if (!(RETIRED as readonly string[]).includes(seg)) return null;
  return pathname.slice(seg.length + 1) || "/";
}

function detectLang(req: NextRequest): "en" | Prefixed {
  return pickLang(req.cookies.get("arcade.lang")?.value, req.headers.get("accept-language"));
}

/** ¿Quien pide quiere Markdown y no HTML? Un agente que manda
 *  `Accept: text/markdown` en la portada o en la página de agentes recibe
 *  llms.txt en vez de una página de React. Un navegador nunca lo manda, así que
 *  las personas no notan nada. Con los dos en el header, gana el de mayor `q`
 *  (a igual `q`, el que está primero). Pura, para testearla. */
const MARKDOWN_PATHS = ["/", "/agents", "/agents/start"];
export function wantsMarkdown(pathname: string, accept: string | null): boolean {
  if (!accept || !MARKDOWN_PATHS.includes(pathname)) return false;
  const q = (type: string) => {
    for (const part of accept.toLowerCase().split(",")) {
      const [name, ...params] = part.split(";").map((x) => x.trim());
      if (name !== type) continue;
      const value = params.find((p) => p.startsWith("q="));
      return value ? Number(value.slice(2)) || 0 : 1;
    }
    return 0;
  };
  const md = q("text/markdown");
  if (md <= 0) return false;
  const html = q("text/html");
  return md > html || (md === html && accept.indexOf("markdown") < accept.indexOf("html"));
}

/** Reescribe a la ruta real (sin prefijo) seteando los headers que ve el render. */
function serve(req: NextRequest, lang: string, barePath: string) {
  const headers = new Headers(req.headers);
  headers.set("x-lang", lang);
  headers.set("x-bare-path", barePath);
  const url = req.nextUrl.clone();
  url.pathname = internalGamePath(barePath);
  return NextResponse.rewrite(url, { request: { headers } });
}

export function proxy(req: NextRequest) {
  // 1) Geobloqueo (prioridad sobre el idioma).
  if (BLOCKED.length > 0) {
    const country = (
      req.headers.get("x-vercel-ip-country") ||
      req.headers.get("cf-ipcountry") ||
      ""
    ).toUpperCase();
    if (country && BLOCKED.includes(country) && !req.nextUrl.pathname.startsWith("/unavailable")) {
      const url = req.nextUrl.clone();
      url.pathname = "/unavailable";
      return NextResponse.rewrite(url);
    }
  }

  // 2) Markdown para agentes (antes del idioma: llms.txt es uno solo).
  const { pathname } = req.nextUrl;
  if (wantsMarkdown(pathname, req.headers.get("accept"))) {
    const url = req.nextUrl.clone();
    url.pathname = "/llms.txt";
    const res = NextResponse.rewrite(url);
    res.headers.set("Content-Type", "text/markdown; charset=utf-8");
    res.headers.set("Vary", "Accept");
    return res;
  }

  // 3) Ruteo por idioma.
  const retired = retiredLocaleTarget(pathname);
  if (retired !== null) {
    const url = req.nextUrl.clone();
    url.pathname = retired;
    return NextResponse.redirect(url, 301);
  }
  const seg = pathname.split("/")[1];
  const prefixed = (LOCALES as readonly string[]).includes(seg);
  const bare = prefixed ? pathname.slice(seg.length + 1) || "/" : pathname; // /es/build -> /build
  // Juegos que cambiaron de nombre (2026-12-23): la dirección vieja redirige
  // para siempre a la nueva, con el mismo idioma y los mismos parámetros.
  const renamed = renamedGameTarget(bare);
  if (renamed !== null) {
    const url = req.nextUrl.clone();
    url.pathname = `${prefixed ? `/${seg}` : ""}${renamed}`;
    return NextResponse.redirect(url, 301);
  }
  if (prefixed) {
    return serve(req, seg, bare);
  }

  const lang = detectLang(req);
  if (lang !== "en") {
    const url = req.nextUrl.clone();
    url.pathname = `/${lang}${pathname === "/" ? "" : pathname}`;
    return NextResponse.redirect(url, 307);
  }
  return serve(req, "en", pathname);
}

// No corre sobre estáticos ni archivos de SEO (robots/sitemap/llms/opengraph/icon
// siempre accesibles y sin prefijo de idioma). `.*opengraph-image` cubre las
// imágenes de sección (/aleph/opengraph-image): sin eso, un navegador en
// español que la pedía rebotaba a /es/aleph/opengraph-image.
export const config = {
  matcher: [
    "/((?!_next/|favicon|robots.txt|sitemap.xml|llms.txt|manifest|.*opengraph-image|icon|apple-icon|.*\\.).*)",
  ],
};
