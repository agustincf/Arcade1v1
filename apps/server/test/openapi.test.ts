// La descripción OpenAPI del árbitro (src/openapi.ts) está escrita a mano. Estos
// tests la atan a las rutas REALES:
//  - cada `.get("/…")` / `.post("/…")` de apps/server/src está en `paths`
//    (cuando un PR suma una ruta, este test dice que falta describirla);
//  - ninguna ruta descrita es inventada;
//  - la copia que sirve la web (apps/web/public/openapi.json) es idéntica
//    (se regenera con `npm run openapi -w @arcade1v1/server`).
//
// Correr: node --import tsx --test apps/server/test/openapi.test.ts

import "../src/offline-env.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { openapiSpec, openapiJson } from "../src/openapi.js";
import { ERROR_CODES } from "../src/error-codes.js";

/** Rutas que existen pero no son para clientes. */
const INTERNAS = new Set([
  "post /match/{id}/bot", // bot de pruebas, apagado en producción
]);

const SRC = new URL("../src/", import.meta.url);

function rutasDelServer(): Set<string> {
  const out = new Set<string>();
  const re = /\.(get|post)\(\s*"(\/[^"]*)"/g;
  for (const f of readdirSync(SRC)) {
    if (!f.endsWith(".ts")) continue;
    const src = readFileSync(new URL(f, SRC), "utf8");
    for (const m of src.matchAll(re)) {
      out.add(`${m[1]} ${m[2].replace(/:(\w+)/g, "{$1}")}`);
    }
  }
  return out;
}

type Spec = {
  openapi: string;
  paths: Record<string, Record<string, unknown>>;
  components: { schemas: { Error: { properties: { code: { enum: string[] } } } } };
};
const spec = openapiSpec() as Spec;

function rutasDelSpec(): Set<string> {
  const out = new Set<string>();
  for (const [path, ops] of Object.entries(spec.paths)) {
    for (const method of Object.keys(ops)) {
      if (method === "get" || method === "post") out.add(`${method} ${path}`);
    }
  }
  return out;
}

test("es OpenAPI 3.1 y apunta al árbitro público", () => {
  assert.equal(spec.openapi, "3.1.0");
  assert.match(JSON.stringify(spec), /https:\/\/arcade1v1\.onrender\.com/);
});

test("cada ruta del server está descrita", () => {
  const descritas = rutasDelSpec();
  const faltan = [...rutasDelServer()].filter((r) => !INTERNAS.has(r) && !descritas.has(r));
  assert.deepEqual(faltan, [], "describí estas rutas en src/openapi.ts");
});

test("ninguna ruta descrita es inventada", () => {
  const reales = rutasDelServer();
  const sobran = [...rutasDelSpec()].filter((r) => !reales.has(r));
  assert.deepEqual(sobran, [], "estas rutas no existen en el server");
});

test("cada operación tiene operationId único, resumen y respuesta de error", () => {
  const ids = new Set<string>();
  for (const [path, ops] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(ops)) {
      const o = op as {
        operationId?: string;
        summary?: string;
        responses?: Record<string, unknown>;
      };
      assert.ok(o.operationId, `${method} ${path} sin operationId`);
      assert.ok(!ids.has(o.operationId), `operationId repetido: ${o.operationId}`);
      ids.add(o.operationId);
      assert.ok(o.summary, `${method} ${path} sin summary`);
      assert.ok(o.responses?.default, `${method} ${path} sin respuesta default (Error)`);
    }
  }
});

test("el esquema Error lista todos los códigos", () => {
  assert.deepEqual(spec.components.schemas.Error.properties.code.enum, [...ERROR_CODES]);
});

test("la copia de la web es idéntica (npm run openapi -w @arcade1v1/server)", () => {
  const web = readFileSync(new URL("../../web/public/openapi.json", import.meta.url), "utf8");
  assert.deepEqual(JSON.parse(web), JSON.parse(openapiJson()), "la copia de la web quedó vieja");
});
