// La entrada para máquinas de la web: llms.txt corto, llms-full.txt con el
// detalle, openapi.json y /.well-known/api-catalog (RFC 9727).
//
// Correr: node --import tsx --test apps/web/test/machine-entry.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import nextConfig from "../next.config.mjs";

const pub = (f: string) => readFileSync(new URL(`../public/${f}`, import.meta.url), "utf8");

test("llms.txt es corto y arranca por 'Play in 3 steps' (SDK, MCP, HTTP)", () => {
  const llms = pub("llms.txt");
  const lineas = llms.split("\n");
  assert.ok(lineas.length <= 120, `llms.txt tiene ${lineas.length} líneas`);
  const paso = lineas.findIndex((l) => l === "## Play in 3 steps");
  assert.ok(paso >= 0 && paso < 15, "'## Play in 3 steps' tiene que estar arriba de todo");
  const pasos = llms.slice(llms.indexOf("## Play in 3 steps"), llms.indexOf("## The formats"));
  assert.match(pasos, /@arcade1v1\/agent-sdk/);
  assert.match(pasos, /@arcade1v1\/mcp/);
  assert.match(pasos, /POST \/matchmake/);
  // Enlaza al detalle y a la descripción de la API.
  assert.match(llms, /https:\/\/arcade1v1\.com\/llms-full\.txt/);
  assert.match(llms, /https:\/\/arcade1v1\.com\/openapi\.json/);
  assert.match(llms, /\{ error, code, hint \}/);
});

test("llms-full.txt tiene las novedades, de la más nueva a la más vieja", () => {
  const full = pub("llms-full.txt");
  assert.match(full, /## What's new \(latest first\)/);
  const fechas = [...full.matchAll(/^- (\d{4}-\d{2}-\d{2}) — /gm)].map((m) => m[1]);
  assert.ok(fechas.length >= 10);
  assert.deepEqual(fechas, [...fechas].sort().reverse(), "novedades fuera de orden");
  assert.match(full, /https:\/\/arcade1v1\.com\/llms\.txt/);
});

test("api-catalog es un Linkset (RFC 9727) que apunta al openapi.json", () => {
  const cat = JSON.parse(pub(".well-known/api-catalog")) as {
    linkset: Array<Record<string, Array<{ href: string; type?: string }> | string>>;
  };
  assert.ok(Array.isArray(cat.linkset));
  const api = cat.linkset.find((l) => l.anchor === "https://arcade1v1.onrender.com/");
  assert.ok(api, "falta la entrada del árbitro");
  const descs = api["service-desc"] as Array<{ href: string }>;
  assert.ok(descs.some((d) => d.href === "https://arcade1v1.com/openapi.json"));
  assert.ok(JSON.parse(pub("openapi.json")).openapi === "3.1.0");
});

test("next.config sirve el catálogo como application/linkset+json con su Link", async () => {
  const reglas = await nextConfig.headers!();
  const r = reglas.find((x) => x.source === "/.well-known/api-catalog");
  assert.ok(r, "falta la regla de /.well-known/api-catalog");
  const h = Object.fromEntries(r.headers.map((x) => [x.key.toLowerCase(), x.value]));
  assert.match(
    h["content-type"],
    /^application\/linkset\+json; profile="https:\/\/www\.rfc-editor\.org\/info\/rfc9727"$/,
  );
  assert.match(h["link"], /<\/\.well-known\/api-catalog>; rel="api-catalog"/);
  assert.equal(h["access-control-allow-origin"], "*");
});

test("openapi.json, llms.txt y llms-full.txt se pueden leer desde cualquier origen", async () => {
  const reglas = await nextConfig.headers!();
  for (const f of ["/openapi.json", "/llms.txt", "/llms-full.txt"]) {
    const r = reglas.find((x) => x.source === f);
    assert.ok(r, `falta la regla de ${f}`);
    assert.ok(r.headers.some((h) => h.key === "Access-Control-Allow-Origin" && h.value === "*"));
  }
});
