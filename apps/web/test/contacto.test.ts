// El contacto de /events: con mail configurado, un mailto: bien armado; sin él,
// un issue de GitHub. Nunca un mail inventado: perdería los mensajes.

import { test } from "node:test";
import assert from "node:assert/strict";

import { contacto } from "../app/lib/contacto";
import { EVENTS_CONTENT } from "../app/events/content";
import { LANGS } from "../app/lib/i18n-dict";

test("con mail: mailto con asunto y cuerpo codificados", () => {
  const c = contacto("Torneo & más", "Uno:\nDos:", "hola@ejemplo.test");
  assert.equal(c.por, "mail");
  assert.equal(
    c.href,
    "mailto:hola@ejemplo.test?subject=Torneo%20%26%20m%C3%A1s&body=Uno%3A%0D%0ADos%3A",
  );
});

test("sin mail (o vacío): issue de GitHub", () => {
  for (const mail of ["", "  "]) {
    const c = contacto("Hola", "Uno:\nDos:", mail);
    assert.equal(c.por, "github");
    const u = new URL(c.href);
    assert.equal(u.host, "github.com");
    assert.equal(u.searchParams.get("title"), "Hola");
    assert.equal(u.searchParams.get("body"), "Uno:\nDos:");
  }
});

test("/events: los tres idiomas dicen lo mismo y no nombran juegos de otros", () => {
  for (const lang of LANGS) {
    const c = EVENTS_CONTENT[lang];
    assert.equal(c.includes.length, EVENTS_CONTENT.en.includes.length, lang);
    assert.equal(c.needs.length, EVENTS_CONTENT.en.needs.length, lang);
    assert.equal(c.faq.length, EVENTS_CONTENT.en.faq.length, lang);
    assert.doesNotMatch(JSON.stringify(c), /tetris|invaders|flappy/i, lang);
  }
});
