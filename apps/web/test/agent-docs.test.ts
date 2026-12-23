// Lo que un agente copia de la documentación pública tiene que ser lo que el
// árbitro acepta: los textos a firmar se comparan con auth.ts, los formatos de
// replay con los motores, y cada ejemplo con las rutas que existen. Si alguien
// cambia el código sin cambiar la documentación (o al revés), falla acá y no en
// la máquina de quien recién llega.
//
// Correr: node --import tsx --test apps/web/test/agent-docs.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import * as auth from "@arcade1v1/game-sdk/auth";
import { RULES_V } from "@arcade1v1/game-sdk/rules";
import { wantsMarkdown } from "../proxy";
import { AGENT_CODE } from "../app/lib/agent-examples";

const pub = (f: string) => readFileSync(new URL(`../public/${f}`, import.meta.url), "utf8");
const full = pub("llms-full.txt");
const short = pub("llms.txt");

const A = "0xAbCdEf0000000000000000000000000000000001";
const TS = 1764633600000;
const M = "claude-sonnet-5";

/** El texto documentado en ```sign:<id>, con sus valores puestos. */
function documented(id: string, values: Record<string, string>, withOptional = false): string {
  const m = full.match(new RegExp("```sign:" + id + "\\n([\\s\\S]*?)\\n```"));
  assert.ok(m, `falta el bloque sign:${id} en llms-full.txt`);
  return m[1]
    .split("\n")
    .filter((l) => withOptional || !/\(optional\)$/.test(l))
    .map((l) => l.replace(/\s+\(optional\)$/, ""))
    .map((l) => l.replace(/<(\w+)>/, (_, k: string) => values[k] ?? assert.fail(`sin valor: ${k}`)))
    .join("\n");
}

const v = {
  address: A.toLowerCase(),
  ts: String(TS),
  model: M,
  matchId: "0xpartida",
  roomId: "0xsala",
  game: "2048",
  stake: "0",
  score: "3664",
};

test("los textos a firmar de llms-full.txt son los de auth.ts", () => {
  const cases: [string, string, Record<string, string>?, boolean?][] = [
    ["matchmake", auth.matchmakeAuthMessage("2048", 0, A, TS)],
    ["matchmake", auth.matchmakeAuthMessage("2048", 0, A, TS, M), {}, true],
    ["score", auth.scoreAuthMessage("0xpartida", A, 3664)],
    ["live-start", auth.liveStartAuthMessage("0xpartida", A, TS)],
    [
      "agent",
      auth.agentAuthMessage("create", "2048:webhook:MyBot", A, TS),
      { action: "create", agent: "2048:webhook:MyBot" },
    ],
    ["challenge", auth.directChallengeAuthMessage("2048", A, null, TS), { to: "anyone" }],
    [
      "challenge-action",
      auth.challengeActionAuthMessage("accept", "ch_1", A, TS, M),
      { action: "accept", challengeId: "ch_1" },
      true,
    ],
    ["rematch", auth.rematchAuthMessage("0xpartida", A, TS)],
    ["aleph-view", auth.alephViewAuthMessage("0xsala", A, TS)],
    [
      "aleph-act",
      auth.alephActionAuthMessage("0xsala", 2, "decide", "keep", TS),
      { stage: "2", phase: "decide", action: "keep" },
    ],
  ];
  for (const [id, expected, extra, optional] of cases)
    assert.equal(documented(id, { ...v, ...extra }, optional), expected, id);
});

test("los tres textos de llms.txt son los de auth.ts", () => {
  const block = short.match(/```text\n([\s\S]*?)\n```/)?.[1].split("\n");
  assert.ok(block);
  const fill = (l: string) =>
    l
      .replaceAll("\\n", "\n")
      .replace("match: 0x…", "match: 0xpartida")
      .replace("player: 0x…", `player: ${v.address}`);
  assert.deepEqual(block.map(fill), [
    auth.matchmakeAuthMessage("2048", 0, A, TS),
    auth.scoreAuthMessage("0xpartida", A, 3664),
    auth.liveStartAuthMessage("0xpartida", A, TS),
  ]);
});

test("los ejemplos firman esos mismos textos", () => {
  const js = pub("examples/http-2048.mjs");
  const py = pub("examples/http-pipe-pilot.py");
  const hook = pub("examples/webhook-2048.mjs");
  const tpl = (s: string) => s.replace(/\n/g, "\\n");
  assert.ok(
    js.includes(
      tpl(auth.matchmakeAuthMessage("2048", 0, "X", 1)).replace(
        "x\\nts: 1",
        "${address}\\nts: ${ts}",
      ),
    ),
  );
  assert.ok(
    js.includes(
      "Arcade1v1: confirmo mi puntaje\\nmatch: ${match.matchId}\\nplayer: ${address}\\nscore: ",
    ),
  );
  for (const line of auth
    .liveStartAuthMessage("m", "a", 1)
    .split("\n")
    .map((l) => l.split(": ")[0]))
    assert.ok(py.includes(line), line);
  assert.ok(
    hook.includes("Arcade1v1: administro mi agente\\naction: create\\nagent: 2048:webhook:"),
  );
});

test("las rendiciones documentadas declaran las reglas vigentes", () => {
  for (const [game, shape] of [
    ["flappy", "flaps"],
    ["racing", "inputs"],
    ["invaders", "inputs"],
  ] as const)
    assert.match(
      full.replace(/\s+/g, " "),
      new RegExp(`\\{ ticks: 0, ${shape}: \\[\\], v: ${RULES_V[game]} \\} \\(${game}\\)`),
    );
  assert.match(
    full,
    new RegExp(`snake: \\{ seed, ticks, inputs: \\[\\{ t, a \\}\\], v: ${RULES_V.snake} \\}`),
  );
});

test("cada ejemplo enlazado existe, y cada ejemplo está enlazado", () => {
  const linked = new Set(
    [...(short + full).matchAll(/arcade1v1\.com\/examples\/([\w.-]+\.(?:mjs|py))/g)].map(
      (m) => m[1],
    ),
  );
  const files = readdirSync(new URL("../public/examples/", import.meta.url));
  assert.deepEqual([...linked].sort(), files.sort());
  for (const f of files) {
    const src = pub(`examples/${f}`);
    if (f !== "my-policy.mjs")
      assert.match(src, /ARBITER_URL/, `${f}: se puede apuntar a otro árbitro`);
    assert.doesNotMatch(src, /0x[0-9a-f]{64}/i, `${f}: sin claves`);
  }
});

test("los endpoints que nombra llms.txt están en openapi.json", () => {
  const api = JSON.parse(pub("openapi.json")) as { paths: Record<string, object> };
  const known = new Set(
    Object.entries(api.paths).flatMap(([p, ops]) =>
      Object.keys(ops).map((m) => `${m.toUpperCase()} ${p.replace(/\{\w+\}/g, "{}")}`),
    ),
  );
  const named = [...short.matchAll(/`(GET|POST) (\/[\w/{}-]+)/g)].map(
    ([, m, p]) => `${m} ${p.replace(/\{\w+\}/g, "{}")}`,
  );
  assert.ok(named.length >= 8);
  for (const n of named) assert.ok(known.has(n), `${n} no está en openapi.json`);
});

test("los códigos de error que nombra llms.txt existen", () => {
  const api = JSON.parse(pub("openapi.json"));
  const codes: string[] = JSON.stringify(api.components.schemas.Error).match(
    /[A-Z][A-Z0-9_]{5,}/g,
  )!;
  for (const c of ["BAD_SIGNATURE", "AUTH_EXPIRED", "RULES_VERSION_MISMATCH", "RATE_LIMITED"]) {
    assert.ok(short.includes(c));
    assert.ok(codes.includes(c), c);
  }
});

test("Accept: text/markdown en la portada y /agents recibe llms.txt; un navegador, la página", () => {
  assert.equal(wantsMarkdown("/", "text/markdown"), true);
  assert.equal(wantsMarkdown("/agents", "text/markdown, text/html;q=0.8, */*;q=0.1"), true);
  assert.equal(wantsMarkdown("/", "text/html, text/markdown;q=0.5"), false);
  assert.equal(
    wantsMarkdown("/", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"),
    false,
  );
  assert.equal(wantsMarkdown("/", "*/*"), false, "curl sin Accept ve la página");
  assert.equal(wantsMarkdown("/", "text/markdown;q=0"), false);
  assert.equal(wantsMarkdown("/", null), false);
  assert.equal(wantsMarkdown("/leaderboard", "text/markdown"), false);
});

test("el código que muestra la web es el mismo archivo que se baja y se corre", () => {
  const file = pub("examples/agent-2048.mjs");
  assert.equal(file.slice(file.indexOf("import { createAgent }")), AGENT_CODE);
});

test("/agents: la tabla de la API usa rutas que existen y los ejemplos, archivos que existen", () => {
  const page = readFileSync(new URL("../app/agents/page.tsx", import.meta.url), "utf8");
  const spec = JSON.parse(pub("openapi.json")) as { paths: Record<string, object> };
  const rows = [...page.matchAll(/\["(GET|POST)", "([^"]+)", "\w+"\]/g)];
  assert.ok(rows.length >= 10);
  for (const [, method, path] of rows) {
    const p = path.replace(/\?.*$/, "").replace(/:(\w+)/g, "{$1}");
    assert.ok(
      method.toLowerCase() in (spec.paths[p] ?? {}),
      `${method} ${path} no está en openapi.json`,
    );
  }
  const files = readdirSync(new URL("../public/examples/", import.meta.url));
  const linked = [...page.matchAll(/\["([\w-]+\.(?:mjs|py))", "\w+"\]/g)].map((m) => m[1]);
  assert.deepEqual([...linked].sort(), [...files].sort());
});
