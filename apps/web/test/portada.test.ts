// La portada pone primero el juego destacado (2048) y lo marca con un cartel.
// Estas pruebas cuidan que el reordenamiento no pierda ni duplique juegos y que
// el orden del resto del arcade (ranking, sitemap, espectador) no cambie.

import { test } from "node:test";
import assert from "node:assert/strict";

import { FEATURED_GAME_ID, GAMES, HOME_GAMES } from "../app/lib/games";
import { en } from "../app/lib/i18n/en.js";
import { es } from "../app/lib/i18n/es.js";
import { fr } from "../app/lib/i18n/fr.js";

test("portada: el juego destacado existe y va primero", () => {
  assert.ok(GAMES.some((g) => g.id === FEATURED_GAME_ID));
  assert.equal(HOME_GAMES[0].id, FEATURED_GAME_ID);
});

test("portada: los mismos seis juegos, sin repetir, y el resto en el orden de exhibición", () => {
  assert.deepEqual(HOME_GAMES.map((g) => g.id).sort(), GAMES.map((g) => g.id).sort());
  assert.deepEqual(
    HOME_GAMES.slice(1).map((g) => g.id),
    GAMES.filter((g) => g.id !== FEATURED_GAME_ID).map((g) => g.id),
  );
});

test("portada: el cartel del destacado está en los tres idiomas", () => {
  for (const dict of [en, es, fr]) {
    assert.ok(dict["card.featured"]?.trim());
  }
});
