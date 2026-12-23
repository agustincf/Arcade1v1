// La cadena del vigía (scripts/vigia-cadena.mjs): cada corrida de keep-alive
// lanza la siguiente porque el cron de GitHub se saltea la mayoría. Lo que no
// puede pasar: girar sin pausa, multiplicarse, o cortarse por un parpadeo.
// Diseño: docs/superpowers/specs/2026-12-23-vigia-puntual-design.md
// Correr: node --import tsx --test apps/server/test/vigia-cadena.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const c = await import("../../../scripts/vigia-cadena.mjs");

const T0 = Date.parse("2026-12-23T20:00:00Z");
const min = (n: number) => T0 + n * 60_000;
const corrida = (id: number, empezo = T0, status = "in_progress") => ({
  id,
  run_number: id,
  run_started_at: new Date(empezo).toISOString(),
  status,
});

test("pasada la espera y sin otra más nueva, lanza la siguiente", () => {
  const yo = corrida(5);
  const r = c.decidirRelevo({ yo, corridas: [yo, corrida(4, T0, "completed")], ahora: min(11) });
  assert.equal(r.accion, "lanzar");
});

test("freno: sin la espera del entorno no lanza nada y dice qué falta", () => {
  const yo = corrida(5);
  const r = c.decidirRelevo({ yo, corridas: [yo], ahora: min(1) });
  assert.equal(r.accion, "frenar");
  assert.match(r.motivo, /vigia-espera/);
});

test("freno: el límite son 8 minutos desde que empezó la corrida", () => {
  const yo = corrida(5);
  assert.equal(c.decidirRelevo({ yo, corridas: [yo], ahora: min(8) - 1 }).accion, "frenar");
  assert.equal(c.decidirRelevo({ yo, corridas: [yo], ahora: min(8) }).accion, "lanzar");
});

test("freno: con una fecha ilegible no lanza (nunca girar a ciegas)", () => {
  const yo = { ...corrida(5), run_started_at: undefined };
  assert.equal(c.decidirRelevo({ yo, corridas: [yo], ahora: min(30) }).accion, "frenar");
});

test("una sola cadena: si hay otra corrida más nueva sin terminar, la sigue esa", () => {
  const yo = corrida(5);
  for (const status of ["queued", "in_progress", "waiting", "pending"]) {
    const r = c.decidirRelevo({ yo, corridas: [corrida(6, min(4), status), yo], ahora: min(11) });
    assert.equal(r.accion, "ceder", status);
    assert.match(r.motivo, /6/);
  }
});

test("una más nueva que ya terminó (la cancelaron) no corta la cadena", () => {
  const yo = corrida(5);
  const r = c.decidirRelevo({
    yo,
    corridas: [corrida(6, min(4), "completed"), yo],
    ahora: min(11),
  });
  assert.equal(r.accion, "lanzar");
});

test("dos corridas a la vez: lanza solo la más nueva", () => {
  const a = corrida(5);
  const b = corrida(6, min(1));
  const acciones = [a, b].map(
    (yo) => c.decidirRelevo({ yo, corridas: [a, b], ahora: min(12) }).accion,
  );
  assert.deepEqual(acciones, ["ceder", "lanzar"]);
});

/** gh falso: responde según el comando y anota los pedidos. */
function ghFalso({ fallas = {} as Record<string, number>, corridas = [corrida(5)] } = {}) {
  const pedidos: string[] = [];
  const gh = (...args: string[]) => {
    const linea = args.join(" ");
    const cual = linea.startsWith("workflow run")
      ? "lanzar"
      : linea.includes("/runs/")
        ? "yo"
        : "lista";
    pedidos.push(linea);
    if ((fallas[cual] ?? 0) > 0) {
      fallas[cual]--;
      throw new Error(`HTTP 502 (${cual})`);
    }
    if (cual === "yo") return JSON.stringify(corridas.find((x) => x.id === 5));
    if (cual === "lista") return JSON.stringify({ workflow_runs: corridas });
    return "";
  };
  return { gh, pedidos, lanzadas: () => pedidos.filter((p) => p.startsWith("workflow run")) };
}
const base = { repo: "alguien/repo", corridaId: "5", rama: "main", esperar: async () => {} };

test("relevar: lanza keep-alive.yml en la misma rama", async () => {
  const f = ghFalso();
  const r = await c.relevar({ ...base, gh: f.gh, ahora: () => min(11) });
  assert.equal(r.accion, "lanzar");
  assert.deepEqual(f.lanzadas(), ["workflow run keep-alive.yml --ref main"]);
  assert.ok(f.pedidos.some((p) => p.includes("branch=main")));
});

test("relevar: frenar o ceder no lanza nada", async () => {
  const freno = ghFalso();
  assert.equal((await c.relevar({ ...base, gh: freno.gh, ahora: () => min(1) })).accion, "frenar");
  assert.deepEqual(freno.lanzadas(), []);
  const cede = ghFalso({ corridas: [corrida(6, min(3)), corrida(5)] });
  assert.equal((await c.relevar({ ...base, gh: cede.gh, ahora: () => min(11) })).accion, "ceder");
  assert.deepEqual(cede.lanzadas(), []);
});

test("relevar: un parpadeo de GitHub no corta la cadena", async () => {
  const esperas: number[] = [];
  const f = ghFalso({ fallas: { yo: 1, lista: 1, lanzar: 2 } });
  const r = await c.relevar({
    ...base,
    gh: f.gh,
    ahora: () => min(11),
    esperar: async (ms: number) => void esperas.push(ms),
  });
  assert.equal(r.accion, "lanzar");
  assert.equal(f.lanzadas().length, 3);
  assert.deepEqual(esperas, [20_000, 20_000, 20_000, 20_000]);
});

test("relevar: si GitHub no contesta nunca, falla (en rojo) y no insiste sin fin", async () => {
  const f = ghFalso({ fallas: { lanzar: 99 } });
  await assert.rejects(c.relevar({ ...base, gh: f.gh, ahora: () => min(11) }), /502/);
  assert.equal(f.lanzadas().length, 3);
});

test("relevar: una rama con caracteres raros va escapada en la consulta", async () => {
  const f = ghFalso();
  await c.relevar({ ...base, rama: "a/b&c", gh: f.gh, ahora: () => min(11) });
  assert.ok(f.pedidos.some((p) => p.includes("branch=a%2Fb%26c")));
});

// La forma del workflow: lo que, si se pierde en una edición, corta la cadena o
// la deja girando sin que ninguna prueba de arriba se entere.
const yml = readFileSync(
  new URL("../../../.github/workflows/keep-alive.yml", import.meta.url),
  "utf8",
);
const [antes, siguiente] = yml.split(/^ {2}siguiente:$/m);

test("workflow: el vigía no espera, y la siguiente vuelta sí", () => {
  assert.ok(siguiente, "falta el trabajo `siguiente`");
  assert.doesNotMatch(antes, /^ +environment:/m);
  assert.match(siguiente, /environment:\n +name: vigia-espera\n +deployment: false/);
  assert.match(siguiente, /needs: ping/);
  assert.match(siguiente, /if: \$\{\{ !cancelled\(\) \}\}/, "un ping roto no corta la cadena");
  assert.match(siguiente, /node scripts\/vigia-cadena\.mjs/);
});

test("workflow: el cron queda de respaldo y cada trabajo tiene los permisos justos", () => {
  assert.match(antes, /- cron: "/);
  assert.match(antes, /workflow_dispatch:/);
  assert.match(antes, /issues: write/);
  assert.doesNotMatch(antes, /actions: write/);
  assert.match(siguiente, /actions: write/);
  assert.doesNotMatch(siguiente, /issues: write/);
});

test("workflow: la exclusión es del ping, no de la corrida entera", () => {
  // A nivel de la corrida, la que espera 10 minutos dejaría en cola a una
  // corrida a mano, y la vuelta siguiente la cancelaría antes de que avise.
  assert.doesNotMatch(yml, /^concurrency:/m);
  assert.match(antes, /^ {4}concurrency:\n {6}group: vigia\n/m);
});
