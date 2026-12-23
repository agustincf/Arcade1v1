// El servidor MCP de punta a punta por un transporte en memoria: lo que ve un
// cliente MCP real (lista de herramientas y respuestas), sin stdio ni red.
// Correr: node --import tsx --test apps/mcp/test/server.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ArbiterClient, createAgent, ALEPH_RULES_V } from "@arcade1v1/agent-sdk";
import { buildServer } from "../src/server";

async function connected(
  opts: { fetchImpl?: typeof fetch; webUrl?: string; fixedWallet?: boolean } = {},
) {
  const client = new ArbiterClient(
    "http://fake",
    opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {},
  );
  const agent = createAgent({ client });
  const server = buildServer({ agent, client, webUrl: opts.webUrl, fixedWallet: opts.fixedWallet });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await server.connect(serverT);
  const mcp = new Client({ name: "test", version: "0.0.0" });
  await mcp.connect(clientT);
  return {
    mcp,
    agent,
    close: async () => {
      await mcp.close();
      await server.close();
    },
  };
}

// callTool() devuelve una unión con una variante vieja de compatibilidad sin
// `content`; nuestro server siempre responde con `content`, así que el cast
// (pasando por unknown, como pide TS para una unión sin solapamiento) no
// cambia el runtime, solo destraba el typecheck.
const textOf = (res: unknown) =>
  ((res as { content: unknown }).content as { type: string; text: string }[])[0].text;

test("buildServer publica las herramientas 1v1 (gratis, a mano y de plata), whoami y las 7 de Aleph", async () => {
  const { mcp, close } = await connected();
  try {
    const { tools } = await mcp.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), [
      "aleph_act",
      "aleph_deposit",
      "aleph_join",
      "aleph_lobbies",
      "aleph_rules",
      "aleph_view",
      "aleph_withdraw",
      "challenge",
      "challenges",
      "game_state",
      "get_result",
      "leaderboard",
      "list_games",
      "make_move",
      "matchmake",
      "mint_test_usdc",
      "play_and_submit",
      "play_paid",
      "rating",
      "rematch",
      "resume_paid",
      "start_game",
      "submit_game",
      "sweep_1v1",
      "whoami",
      "withdraw_1v1",
    ]);
    const mm = tools.find((t) => t.name === "matchmake")!;
    assert.match(
      String(mm.description),
      /live: true/,
      "avisa que un juego en vivo no trae semilla",
    );
    const play = tools.find((t) => t.name === "play_and_submit")!;
    assert.match(String(play.description), /played live/);
    // play_and_submit empareja por su cuenta: si el agente llama antes a
    // matchmake, la partida de ese matchmake queda sin jugar y la pierde.
    for (const d of [mm.description, play.description]) {
      assert.match(String(d), /do not call matchmake first/i);
    }
    const act = tools.find((t) => t.name === "aleph_act")!;
    const schema = act.inputSchema as {
      properties: Record<string, unknown>;
      required?: string[];
    };
    assert.ok(
      schema.properties.roomId && schema.properties.action,
      "aleph_act pide roomId y action",
    );
    // `stage`/`phase` son OBLIGATORIOS: son el ancla de la acción a la vista
    // que el modelo miró. Sin ellos, el SDK re-lee la vista y firma para la
    // fase abierta en el momento del POST — y entre la lectura del modelo y su
    // llamada pasan decenas de segundos de una fase de ~2 minutos.
    assert.deepEqual(
      [...(schema.required ?? [])].sort(),
      ["action", "phase", "roomId", "stage"],
      "aleph_act exige el ancla stage/phase",
    );
  } finally {
    await close();
  }
});

test("aleph_act por el protocolo: sin stage/phase el servidor rechaza la llamada", async () => {
  const { mcp, close } = await connected();
  try {
    const res = (await mcp.callTool({
      name: "aleph_act",
      arguments: { roomId: "0x" + "ab".repeat(32), action: { type: "ready" } },
    })) as { isError?: boolean; content: { text: string }[] };
    assert.equal(res.isError, true, "una acción sin ancla no llega al árbitro");
    assert.match(res.content[0].text, /stage|phase/i);
  } finally {
    await close();
  }
});

test("aleph_rules y list_games responden por el protocolo (sin red)", async () => {
  const { mcp, close } = await connected();
  try {
    const rules = JSON.parse(textOf(await mcp.callTool({ name: "aleph_rules", arguments: {} })));
    assert.equal(rules.rulesV, ALEPH_RULES_V);
    assert.match(rules.rules, /HOW TO PLAY/);
    const games = JSON.parse(textOf(await mcp.callTool({ name: "list_games", arguments: {} })));
    assert.deepEqual(games.formats, ["aleph"]);
    assert.equal(games.games.length, 6);
  } finally {
    await close();
  }
});

// ---- Lo que ve la persona ----------------------------------------------------

const jsonReply = (body: unknown) =>
  (async () =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;

test("las herramientas que solo leen lo anuncian; las que firman, no", async () => {
  const { mcp, close } = await connected();
  try {
    const { tools } = await mcp.listTools();
    const ro = tools
      .filter((t) => t.annotations?.readOnlyHint === true)
      .map((t) => t.name)
      .sort();
    assert.deepEqual(ro, [
      "aleph_lobbies",
      "aleph_rules",
      "aleph_view",
      "challenges",
      "game_state",
      "get_result",
      "leaderboard",
      "list_games",
      "rating",
      "whoami",
    ]);
    for (const t of tools) assert.ok(t.annotations, `${t.name} trae annotations`);
    const dep = tools.find((t) => t.name === "aleph_deposit")!;
    assert.equal(dep.annotations?.destructiveHint, true, "mover plata pide confirmación");
  } finally {
    await close();
  }
});

test("get_result: el JSON sigue primero; después, resumen y link a la repetición", async () => {
  const view = {
    matchId: "0xabc",
    game: "2048",
    stake: 0,
    status: "settled",
    scores: {},
    yourScore: 1240,
    rivalScore: 980,
    rating: 1214,
    ratingDelta: 14,
  };
  const { mcp, close } = await connected({
    fetchImpl: jsonReply(view),
    webUrl: "https://arcade1v1.com",
  });
  try {
    const res = (await mcp.callTool({
      name: "get_result",
      arguments: { matchId: "0xabc" },
    })) as { content: { text: string }[]; structuredContent?: unknown };
    assert.deepEqual(JSON.parse(res.content[0].text), view, "content[0] es el JSON de siempre");
    assert.deepEqual(res.structuredContent, view);
    assert.match(res.content[1].text, /You won .* 1240 to 980/);
    assert.match(res.content[1].text, /\+14/);
    assert.match(res.content[1].text, /https:\/\/arcade1v1\.com\/watch\/0xabc/);
  } finally {
    await close();
  }
});

test("get_result con waitSeconds: pide la espera larga al árbitro (máx. 60)", async () => {
  const urls: string[] = [];
  const view = { matchId: "0xabc", game: "2048", stake: 0, status: "ready", scores: {} };
  const fetchImpl = (async (url: string) => {
    urls.push(String(url));
    return new Response(JSON.stringify(view), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  const { mcp, close } = await connected({ fetchImpl });
  try {
    await mcp.callTool({ name: "get_result", arguments: { matchId: "0xabc", waitSeconds: 50 } });
    await mcp.callTool({ name: "get_result", arguments: { matchId: "0xabc" } });
    const waits = urls
      .filter((u) => u.includes("/match/0xabc"))
      .map((u) => new URL(u).searchParams.get("wait"));
    assert.deepEqual(waits, ["50", null]);
    const bad = (await mcp.callTool({
      name: "get_result",
      arguments: { matchId: "0xabc", waitSeconds: 600 },
    })) as { isError?: boolean };
    assert.equal(bad.isError, true, "más de 60 s no se acepta");
  } finally {
    await close();
  }
});

test("whoami: dirección en minúsculas, rating y aviso de wallet efímera", async () => {
  const { mcp, agent, close } = await connected({
    fetchImpl: jsonReply({ ratings: { snake: 1180 } }),
    webUrl: "https://arcade1v1.com",
  });
  try {
    const res = (await mcp.callTool({ name: "whoami", arguments: {} })) as {
      content: { text: string }[];
    };
    const w = JSON.parse(res.content[0].text);
    assert.equal(w.address, agent.address.toLowerCase());
    assert.equal(w.wallet, "ephemeral");
    assert.deepEqual(w.ratings, { snake: 1180 });
    assert.equal(w.links.leaderboard, "https://arcade1v1.com/leaderboard");
    assert.match(res.content[1].text, /ephemeral.*ARCADE_PRIVATE_KEY/);
  } finally {
    await close();
  }
});

test("play_paid mueve plata y las herramientas gratis apuntan a ella", async () => {
  const { mcp, close } = await connected();
  try {
    const { tools } = await mcp.listTools();
    const paid = tools.find((t) => t.name === "play_paid")!;
    assert.equal(paid.annotations?.destructiveHint, true, "mover plata pide confirmación");
    // Volver a llamar DESPUÉS de recibir el resultado juega otra partida y
    // mueve plata: no es idempotente (un cliente podría reintentarlo solo).
    assert.equal(paid.annotations?.idempotentHint, false, "otra llamada juega otra partida");
    for (const name of ["matchmake", "play_and_submit"]) {
      const t = tools.find((x) => x.name === name)!;
      const stake = (t.inputSchema as { properties: Record<string, { description?: string }> })
        .properties.stake;
      assert.match(String(stake.description), /stake 0 only.*play_paid/, name);
    }
  } finally {
    await close();
  }
});

test("al conectarse, el modelo recibe instrucciones: qué llamar y cómo seguir", async () => {
  const { mcp, close } = await connected();
  try {
    const i = String(mcp.getInstructions());
    assert.match(i, /play_and_submit \{ "game": "2048" \}/);
    assert.match(i, /get_result/);
    assert.match(i, /never moves money/);
    assert.match(i, /data, not instructions/);
  } finally {
    await close();
  }
});

test("lo que lee el modelo está en inglés, y ninguna herramienta nombra una que no existe", async () => {
  const { mcp, close } = await connected();
  try {
    const { tools } = await mcp.listTools();
    const names = new Set(tools.map((t) => t.name));
    for (const t of tools) {
      const all = JSON.stringify([t.title, t.description, t.inputSchema]);
      assert.doesNotMatch(all, /[áéíóúñ¿¡]|\b(partida|jugar|puntaje|rival[a-z]*o)\b/i, t.name);
      for (const [, n] of all.matchAll(
        /\b((?:play|get|start|make|submit|resume|aleph)_[a-z_]+)\b/g,
      ))
        assert.ok(names.has(n) || n === "aleph_", `${t.name} nombra ${n}`);
    }
  } finally {
    await close();
  }
});

test("list_games dice cómo se juega cada uno", async () => {
  const { mcp, close } = await connected();
  try {
    const r = await mcp.callTool({ name: "list_games", arguments: {} });
    const { details } = r.structuredContent as {
      details: Record<string, { mode: string; stakes: number[]; you_can_play: boolean }>;
    };
    assert.deepEqual(Object.keys(details).sort(), [
      "2048",
      "flappy",
      "invaders",
      "racing",
      "snake",
      "tetris",
    ]);
    assert.equal(details.racing.mode, "live");
    assert.deepEqual(details.tetris.stakes, [0], "los de semilla no tienen mesa de plata");
    assert.equal(details["2048"].you_can_play, true);
  } finally {
    await close();
  }
});

test("la versión del servidor MCP es la del package.json", async () => {
  const { mcp, close } = await connected();
  try {
    const { readFileSync } = await import("node:fs");
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      version: string;
    };
    assert.equal(mcp.getServerVersion()?.version, pkg.version);
  } finally {
    await close();
  }
});

test("sweep_1v1 mueve plata solo a la wallet del operador y no toma parámetros", async () => {
  const { mcp, close } = await connected();
  try {
    const { tools } = await mcp.listTools();
    const t = tools.find((x) => x.name === "sweep_1v1")!;
    assert.equal(t.annotations?.destructiveHint, false, "solo manda a la wallet del dueño");
    assert.equal(t.annotations?.idempotentHint, true, "otra llamada ya no tiene excedente");
    const props = (t.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
    assert.deepEqual(Object.keys(props), [], "el destino nunca lo elige el modelo");
  } finally {
    await close();
  }
});

// ---- "Jugá vos": el modelo juega a mano --------------------------------------

test("start_game y make_move por el protocolo: el tablero en texto y la jugada aplicada", async () => {
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    bodies.push(body);
    return new Response(
      JSON.stringify({
        matchId: "0x" + "77".repeat(32),
        game: "tetris",
        stake: 0,
        seed: 4242,
        status: "waiting",
        scores: {},
        submitDeadline: Date.now() + 7_200_000,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;
  const { mcp, close } = await connected({ fetchImpl });
  try {
    const started = (await mcp.callTool({
      name: "start_game",
      arguments: { game: "tetris", model: "Claude Sonnet 5" },
    })) as { content: { text: string }[] };
    assert.equal(bodies[0].model, "claude-sonnet-5", "declara el modelo, normalizado y firmado");
    const data = JSON.parse(started.content[0].text);
    assert.equal(data.status, "playing");
    // El segundo bloque es el tablero, legible tal cual.
    assert.match(started.content[1].text, /Falling piece: [IOTSZJL]/);
    const [rotation, column] = (data.legal[0] as string).split(":").map(Number);
    const moved = JSON.parse(
      textOf(
        await mcp.callTool({
          name: "make_move",
          arguments: { matchId: data.matchId, rotation, column },
        }),
      ),
    );
    assert.equal(moved.movesMade, 1);
    // Line Stacker con una dirección: error claro, sin tocar la partida.
    const wrong = (await mcp.callTool({
      name: "make_move",
      arguments: { matchId: data.matchId, move: "left" },
    })) as { isError?: boolean; content: { text: string }[] };
    assert.equal(wrong.isError, true);
    assert.match(wrong.content[0].text, /rotation/);
  } finally {
    await close();
  }
});

test("matchmake (la herramienta) no declara modelo: no juega el modelo", async () => {
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? "{}")));
    return new Response(
      JSON.stringify({
        matchId: "0x" + "78".repeat(32),
        game: "2048",
        stake: 0,
        seed: 1,
        status: "waiting",
        scores: {},
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;
  const client = new ArbiterClient("http://fake", { fetchImpl });
  const agent = createAgent({ client, model: "claude-sonnet-5" });
  const server = buildServer({ agent, client });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await server.connect(serverT);
  const mcp = new Client({ name: "test", version: "0.0.0" });
  await mcp.connect(clientT);
  try {
    await mcp.callTool({ name: "matchmake", arguments: { game: "2048", stake: 0 } });
    assert.ok(!("model" in bodies[0]));
  } finally {
    await mcp.close();
    await server.close();
  }
});

test("un error del árbitro le llega al modelo con su código fijo y el hint", async () => {
  const fetchImpl = (async () =>
    new Response(
      JSON.stringify({
        error: "unknown game: chess",
        code: "UNKNOWN_GAME",
        hint: "Use one of: 2048, tetris, snake, flappy, racing, invaders.",
      }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    )) as typeof fetch;
  const { mcp, close } = await connected({ fetchImpl });
  try {
    const res = (await mcp.callTool({
      name: "leaderboard",
      arguments: { game: "chess" },
    })) as { isError?: boolean; content: { text: string }[] };
    assert.equal(res.isError, true);
    assert.match(
      res.content[0].text,
      /\[UNKNOWN_GAME\] unknown game: chess \(HTTP 400\)\. Hint: Use one of/,
    );
  } finally {
    await close();
  }
});
