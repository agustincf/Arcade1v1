// Escribe la copia que sirve la web (apps/web/public/openapi.json) desde
// openapi.ts. `npm run openapi -w @arcade1v1/server`; test/openapi.test.ts
// falla si la copia quedó vieja.
import { writeFileSync } from "node:fs";
import { format, resolveConfig } from "prettier";
import { openapiJson } from "./openapi.js";

const dest = new URL("../../web/public/openapi.json", import.meta.url);
// Con el formato de prettier, así `npm run format:check` no lo marca.
const config = (await resolveConfig(dest)) ?? {};
writeFileSync(dest, await format(openapiJson(), { ...config, parser: "json" }));
console.log(`escrito ${dest.pathname}`);
