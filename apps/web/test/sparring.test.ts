// SPARRING en la web: la etiqueta del jugador (en /watch y en las listas) y la
// receta de GitHub de /agents, que es el workflow oficial de este repo
// carácter por carácter.
// Diseño: docs/superpowers/specs/2026-12-07-sparring-design.md
//
// Correr: node --import tsx --test apps/web/test/sparring.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { agentTag } from "../app/lib/agent-tag.js";
import { AGENTS_CONTENT } from "../app/agents/content.js";
import { en } from "../app/lib/i18n/en.js";
import { es } from "../app/lib/i18n/es.js";
import { fr } from "../app/lib/i18n/fr.js";

const yml = readFileSync(
  new URL("../../../.github/workflows/sparring.yml", import.meta.url),
  "utf8",
);

test("agentTag marca al sparring; la casa y el webhook siguen ganando", () => {
  const t = (k: string) => k;
  assert.equal(agentTag({ sparring: true }, t), "chip.sparring");
  assert.equal(agentTag({ house: true, sparring: true }, t), "chip.house");
  assert.equal(agentTag({ byo: true, sparring: true }, t), "chip.webhook");
  assert.equal(agentTag({}, t), undefined);
});

test("la etiqueta y su explicación, en los tres idiomas", () => {
  for (const d of [en, es, fr] as Record<string, string>[]) {
    assert.equal(d["chip.sparring"], "SPARRING");
    assert.ok(d["chip.sparringTip"].length > 20);
  }
  assert.match(es["chip.sparringTip"], /^Agente de práctica/);
});

test("la receta de /agents es el workflow del repo, carácter por carácter", () => {
  for (const lang of ["en", "es", "fr"] as const) {
    assert.equal(AGENTS_CONTENT[lang].sparring.workflow.trim(), yml.trim(), lang);
  }
});

test("el workflow no juega sin el secreto y usa arcade1v1@latest spar", () => {
  assert.match(yml, /secrets\.ARCADE_SPARRING_KEY/);
  assert.match(yml, /exit 0/);
  assert.match(yml, /npx -y arcade1v1@latest spar/);
  assert.match(yml, /cron: "\*\/30 \* \* \* \*"/);
  assert.match(yml, /^permissions: \{\}$/m, "el token de GitHub no hace falta");
});

test("el bloque de /agents se titula como dice el diseño", () => {
  assert.equal(AGENTS_CONTENT.en.sparring.winTitle, "LEAVE A SPARRING");
  assert.equal(AGENTS_CONTENT.es.sparring.winTitle, "DEJÁ UN SPARRING");
  assert.equal(AGENTS_CONTENT.fr.sparring.winTitle, "LAISSE UN SPARRING");
});

test("el texto avisa que con checkout el workflow necesita contents: read (si no, falla)", () => {
  for (const lang of ["en", "es", "fr"] as const) {
    assert.match(AGENTS_CONTENT[lang].sparring.outro, /permissions: \{ contents: read \}/, lang);
  }
});
