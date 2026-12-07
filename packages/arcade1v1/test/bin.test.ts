// El ejecutable de `npx arcade1v1`: corre de verdad (un proceso aparte) y le
// pasa los argumentos y el código de salida a runCli del agent-sdk.
//
// Correr: node --import tsx --test packages/arcade1v1/test/bin.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const run = (...args: string[]) =>
  spawnSync(process.execPath, ["--import", "tsx", bin, ...args], { encoding: "utf8" });

test("arranca con #!/usr/bin/env node, para que npm lo pueda ejecutar", () => {
  assert.match(readFileSync(bin, "utf8"), /^#!\/usr\/bin\/env node\n/);
});

test("help sale con 0 y muestra el uso", () => {
  const r = run("help");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Usage:/);
});

test("un comando desconocido sale con 2", () => {
  const r = run("fly");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown command "fly"/);
});

test("bench corre de punta a punta", () => {
  const r = run("bench", "--game", "2048", "--seeds", "1", "--json");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).game, "2048");
});

test("keygen corre de punta a punta: solo la llave en stdout, la dirección y el aviso en stderr", () => {
  const r = run("keygen");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^0x[0-9a-f]{64}\n$/);
  assert.match(r.stderr, /Address: 0x[0-9a-fA-F]{40}/);
  assert.match(r.stderr, /funds/i);
});
