// Ruteo por idioma. No tenía un solo test, y por ese agujero se coló el bug de
// la cookie "en": como el inglés no lleva prefijo, no estaba en LOCALES, así que
// la elección explícita del usuario se ignoraba y el portero lo devolvía a su
// idioma local en cada navegación.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { pickLang, config, proxy, retiredLocaleTarget } from "../proxy";
import { gamePath, internalGamePath, renamedGameTarget } from "../app/lib/gamePath";
import { localePath, stripLocale } from "../app/lib/localePath";

test("la cookie explícita le gana al idioma del navegador", () => {
  // El caso del bug: navegador en español, el usuario eligió inglés.
  assert.equal(pickLang("en", "es-AR,es;q=0.9"), "en");
  assert.equal(pickLang("en", "fr-FR,fr;q=0.9"), "en");
  assert.equal(pickLang("en", "hi-IN,hi;q=0.9"), "en");
  // Y al revés: navegador en inglés, el usuario eligió español.
  assert.equal(pickLang("es", "en-US,en;q=0.9"), "es");
  assert.equal(pickLang("fr", "en-US,en;q=0.9"), "fr");
});

test("sin cookie se respeta el idioma del navegador", () => {
  assert.equal(pickLang(undefined, "es-AR,es;q=0.9"), "es");
  assert.equal(pickLang(undefined, "fr-CA,fr;q=0.8"), "fr");
  assert.equal(pickLang(undefined, "en-GB,en;q=0.9"), "en");
});

test("un idioma que no servimos cae a inglés", () => {
  assert.equal(pickLang(undefined, "de-DE,de;q=0.9"), "en");
  assert.equal(pickLang(undefined, "pt-BR"), "en");
  // El hindi se quitó el 2026-09-24: un navegador o una cookie vieja en hindi
  // ahora caen a inglés.
  assert.equal(pickLang(undefined, "hi-IN"), "en");
  assert.equal(pickLang("hi", "en-US,en;q=0.9"), "en");
  assert.equal(pickLang(undefined, null), "en");
  assert.equal(pickLang(undefined, ""), "en");
});

test("una cookie basura no rompe: se ignora y decide el navegador", () => {
  assert.equal(pickLang("klingon", "es-AR"), "es");
  assert.equal(pickLang("", "fr-FR"), "fr");
  assert.equal(pickLang("es-AR", "fr-FR"), "fr", "la cookie guarda el código corto, no el largo");
});

// Las rutas de Aleph son las primeras que se agregaron después de que el ruteo
// por idioma existiera, así que se testea explícitamente que pasan por él: si
// alguien las dejara fuera del matcher del portero, /es/aleph daría 404 y solo
// se notaría en producción, en un idioma que quizá nadie del equipo usa.
// El matcher de Next se evalúa contra el path ENTERO: hay que anclarlo, si no
// el lookahead negativo se saltea con cualquier substring y el test pasa solo.
const MATCHER = new RegExp(`^${config.matcher[0]}$`);

test("las rutas de Aleph pasan por el portero (no están excluidas del matcher)", () => {
  const ROOM = "0x9f2c4d8a1b3e5f70";
  for (const p of ["/aleph", `/aleph/${ROOM}`, "/es/aleph", `/fr/aleph/${ROOM}`]) {
    assert.ok(MATCHER.test(p), `${p} debería pasar por el portero`);
  }
  // Y lo que el portero NO debe tocar sigue afuera (control de que el regex
  // del test es el bueno y no uno que acepta cualquier cosa).
  assert.ok(!MATCHER.test("/llms.txt"));
  assert.ok(!MATCHER.test("/sitemap.xml"));
});

test("localePath prefija las rutas de Aleph y stripLocale las devuelve enteras", () => {
  const ROOM = "0x9f2c4d8a1b3e5f70";
  assert.equal(localePath("en", "/aleph"), "/aleph"); // inglés: sin prefijo
  assert.equal(localePath("es", "/aleph"), "/es/aleph");
  assert.equal(localePath("fr", `/aleph/${ROOM}`), `/fr/aleph/${ROOM}`);
  // Idempotente: re-prefijar una ruta ya prefijada no la duplica.
  assert.equal(localePath("es", "/es/aleph"), "/es/aleph");
  assert.equal(localePath("en", `/fr/aleph/${ROOM}`), `/aleph/${ROOM}`);
  assert.equal(stripLocale(`/fr/aleph/${ROOM}`), `/aleph/${ROOM}`);
});

test("/hi, idioma retirado, redirige a la misma ruta en inglés", () => {
  assert.equal(retiredLocaleTarget("/hi"), "/");
  assert.equal(retiredLocaleTarget("/hi/"), "/");
  assert.equal(retiredLocaleTarget("/hi/build"), "/build");
  assert.equal(retiredLocaleTarget("/hi/aleph/0x9f2c"), "/aleph/0x9f2c");
  // Nada más se toca: ni los idiomas vivos ni rutas que solo empiezan con "hi".
  assert.equal(retiredLocaleTarget("/es/build"), null);
  assert.equal(retiredLocaleTarget("/build"), null);
  assert.equal(retiredLocaleTarget("/history"), null);
});

// Los juegos que cambiaron de nombre: la URL muestra el nombre propio, la
// dirección vieja redirige y la página de adentro sigue recibiendo el id.
test("los juegos renombrados: la dirección vieja redirige y la nueva llega a su id", () => {
  for (const [id, slug] of [
    ["tetris", "line-stacker"],
    ["flappy", "pipe-pilot"],
    ["invaders", "alien-waves"],
  ]) {
    assert.equal(gamePath(id), `/game/${slug}`);
    assert.equal(renamedGameTarget(`/game/${id}`), `/game/${slug}`);
    assert.equal(renamedGameTarget(`/game/${id}/match`), `/game/${slug}/match`);
    assert.equal(renamedGameTarget(`/game/${slug}`), null, "sin bucle de redirecciones");
    assert.equal(internalGamePath(`/game/${slug}/match`), `/game/${id}/match`);
  }
  assert.equal(gamePath("2048"), "/game/2048");
  assert.equal(renamedGameTarget("/game/snake"), null);
  assert.equal(renamedGameTarget("/watch/tetris"), null);
  assert.equal(renamedGameTarget("/game/constructor"), null);
  assert.equal(internalGamePath("/build"), "/build");
});

test("el portero redirige con idioma y parámetros, y no rompe la URL canónica", () => {
  const viejo = proxy(new NextRequest("https://x.test/es/game/tetris/match?bet=0"));
  assert.equal(viejo.status, 301);
  assert.equal(viejo.headers.get("location"), "https://x.test/es/game/line-stacker/match?bet=0");
  const nuevo = proxy(new NextRequest("https://x.test/es/game/line-stacker"));
  assert.equal(nuevo.headers.get("x-middleware-rewrite"), "https://x.test/game/tetris");
  assert.equal(nuevo.headers.get("x-middleware-request-x-bare-path"), "/game/line-stacker");
});
