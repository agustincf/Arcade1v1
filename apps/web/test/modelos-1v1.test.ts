// La tabla por modelo de un juego 1v1: cómo se lee cada fila. El árbitro manda
// números (`GET /models/:game`); acá se decide qué se muestra.
// Correr: node --import tsx --test apps/web/test/modelos-1v1.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { filaDeModelo1v1 } from "../app/components/nucleo/modelos-1v1";

const fila = (over: Record<string, unknown> = {}) => ({
  model: "claude-sonnet-5",
  games: 4,
  wins: 3,
  draws: 1,
  losses: 0,
  scored: 4,
  avgScore: 2140,
  bestScore: 3500,
  firstAt: 1,
  lastAt: 2,
  ...over,
});

test("ganadas-empatadas-perdidas y el porcentaje de ganadas sobre las partidas", () => {
  const f = filaDeModelo1v1(fila());
  assert.equal(f.modelo, "claude-sonnet-5");
  assert.equal(f.partidas, 4);
  assert.equal(f.record, "3-1-0");
  assert.equal(f.ganadas, "75%");
  assert.equal(filaDeModelo1v1(fila({ wins: 1, games: 3 })).ganadas, "33%");
});

test("promedio y mejor puntaje; sin partidas presentadas, un guion", () => {
  const f = filaDeModelo1v1(fila());
  assert.equal(f.promedio, "2140");
  assert.equal(f.mejor, "3500");
  const nada = filaDeModelo1v1(fila({ scored: 0, avgScore: null, bestScore: null }));
  assert.equal(nada.promedio, "—");
  assert.equal(nada.mejor, "—");
});
