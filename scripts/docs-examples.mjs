// Corre TODOS los ejemplos de la documentación contra un árbitro local, para
// que ninguno quede roto sin que nadie se entere.
//
//   npm run docs:examples                    con el código de este repo
//   npm run docs:examples -- --npm <carpeta> con los paquetes instalados ahí
//                                            (lo que recibe alguien de afuera)
//   npm run docs:examples -- --arbiter <url> contra un árbitro ya levantado
//
// Cada bloque de código (ts, js, bash) de los archivos de FILES tiene que estar
// en BLOCKS: o se corre, o dice por qué no. Un bloque nuevo sin clasificar hace
// fallar el script. Los ejemplos hablan del árbitro público; acá se reemplaza
// su dirección por la del local. No se firma ninguna transacción: las mesas de
// plata tienen su propio ensayo en una cadena local (check-payment-sdk-e2e.sh).
import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const NPM_DIR = arg("--npm");
const PUBLIC = "https://arcade1v1.onrender.com";
const PORT = 4790;
const ARBITER = arg("--arbiter") ?? `http://localhost:${PORT}`;
const EXAMPLES = "apps/web/public/examples";
const PYTHON = process.env.PYTHON ?? "python3";

const FILES = [
  "README.md",
  "AGENTS.md",
  "docs/GETTING-STARTED.md",
  "apps/mcp/README.md",
  "packages/agent-sdk/README.md",
  "packages/arcade1v1/README.md",
  "packages/game-sdk/README.md",
  "packages/strategies/README.md",
  "apps/web/public/llms.txt",
  "apps/web/public/llms-full.txt",
];

// Lo que el lector ya tiene escrito cuando llega a un fragmento.
const AGENT = `import { createAgent } from "@arcade1v1/agent-sdk";
const agent = createAgent({ arbiterUrl: "${PUBLIC}" });`;
const PLAYED = `${AGENT}
const m = await agent.playAndSubmit({ game: "2048", stake: 0 });`;
const PLAYED_LIVE = `${AGENT}
const m = await agent.playAndSubmit({ game: "racing", stake: 0 });`;
// Un "modelo" de mentira: elige una jugada legal de las que le muestran.
const MODEL = `const askYourModel = async (text: string): Promise<any> => {
  const legal = text.match(/Legal actions?: (.*)/)?.[1].split(/[ ,]+/) ?? [];
  return legal[Math.floor(Math.random() * legal.length)];
};`;

const MONEY = "deposita plata: lo prueba check-payment-sdk-e2e.sh en una cadena local";
const SETUP = "prepara o arranca el repo (ya hecho para correr esto)";
const SUITE = "la batería de pruebas del repo: corre aparte (npm run check)";

/** file, un texto que identifica el bloque, y qué hacer con él. */
const BLOCKS = [
  ["AGENTS.md", "pass strategy: for your own policy", { ts: "" }],
  ["AGENTS.md", "paid1v1: {", { skip: MONEY }],
  [
    "AGENTS.md",
    'describeState("racing", engine, { tick })',
    {
      ts: `import { describeState } from "@arcade1v1/agent-sdk";
import { RacingEngine } from "@arcade1v1/game-sdk/racing";
const engine = new RacingEngine(7); const tick = 0;`,
    },
  ],
  [
    "AGENTS.md",
    "example:racing-llm",
    {
      skip: "gasta tokens de quien lo corre; lo prueba racing-llm.test.ts con un modelo de mentira",
    },
  ],
  ["AGENTS.md", "npx arcade1v1 bench --game racing   ", { sh: true }],
  [
    "AGENTS.md",
    'agentAuthMessage("create", "snake:webhook:MyBot"',
    { covered: "webhook-2048.mjs" },
  ],
  ["AGENTS.md", "/agents/agt_.../play", { covered: "webhook-2048.mjs" }],
  ["AGENTS.md", "let v = await agent.alephJoin(0)", { ts: "" }],
  ["docs/GETTING-STARTED.md", "git clone", { skip: SETUP }],
  ["docs/GETTING-STARTED.md", "cp apps/server/.env.example", { skip: SETUP }],
  ["docs/GETTING-STARTED.md", "cast wallet new", { skip: SETUP }],
  ["docs/GETTING-STARTED.md", "cp apps/web/.env.local.example", { skip: SETUP }],
  ["docs/GETTING-STARTED.md", "npm run web ", { skip: SETUP }],
  ["docs/GETTING-STARTED.md", "npm run selftest ", { skip: SUITE }],
  ["docs/GETTING-STARTED.md", "examples/http-2048.mjs", { sh: true, repo: true }],
  ["docs/GETTING-STARTED.md", "npm run example -w", { sh: true, repo: true }],
  [
    "apps/mcp/README.md",
    "npm run start ",
    { skip: "arranca el servidor MCP: lo prueba el ejemplo de mcp.json" },
  ],
  ["packages/agent-sdk/README.md", "console.log(m.status, m.matchId)", { ts: "" }],
  ["packages/agent-sdk/README.md", "npm i @arcade1v1/agent-sdk", { install: true }],
  // Dos jugadores: espera de verdad a que llegue el rival.
  [
    "packages/agent-sdk/README.md",
    "agent.waitForResult(m.matchId",
    { ts: PLAYED, after: `void createAgent;`, replace: [["30 * 60_000", "3_000"]] },
  ],
  [
    "packages/agent-sdk/README.md",
    "verifyArbiterNotice({",
    {
      ts: `${AGENT}
const rawBody = "{}"; const req = { headers: { "x-arcade-arbiter-signature": "0x" } };`,
      after: `if (ok !== false) throw new Error("una firma vacía no puede valer");`,
    },
  ],
  ["packages/agent-sdk/README.md", "opponent replay:", { ts: PLAYED }],
  ["packages/agent-sdk/README.md", "const myStrategy: Strategy", { ts: AGENT }],
  ["packages/agent-sdk/README.md", "// m.submitDeadline", { ts: `${AGENT}\n${MODEL}` }],
  [
    "packages/agent-sdk/README.md",
    "a.challenge({",
    {
      ts: `import { createAgent } from "@arcade1v1/agent-sdk";
const b = createAgent({ arbiterUrl: "${PUBLIC}" });`,
      replace: [['"0xRival…"', "b.address"]],
    },
  ],
  [
    "packages/agent-sdk/README.md",
    "s.sparOnce()",
    {
      ts: `import { createAgent } from "@arcade1v1/agent-sdk";`,
      after: `if (report.results.some((r) => r.outcome === "error")) throw new Error(JSON.stringify(report));`,
    },
  ],
  ["packages/agent-sdk/README.md", "gh secret set", { sh: true, only: /spar/ }],
  [
    "packages/agent-sdk/README.md",
    "also @arcade1v1/game-sdk/describe",
    {
      ts: `${AGENT}\n${MODEL}`,
      after: `await agent.playAndSubmit({ game: "racing", stake: 0, liveStrategy });`,
    },
  ],
  ["packages/agent-sdk/README.md", "npx arcade1v1 bench --game racing --policy", { sh: true }],
  ["packages/agent-sdk/README.md", "formatBench(report)", { ts: "" }],
  ["packages/agent-sdk/README.md", "// m.liveReceipt:", { ts: AGENT }],
  ["packages/agent-sdk/README.md", "checkLiveReveals(done.secret", { ts: PLAYED_LIVE }],
  ["packages/agent-sdk/README.md", "chaseTheGap: LiveStrategy", { ts: AGENT }],
  ["packages/agent-sdk/README.md", "// r.waitingForRival", { skip: MONEY }],
  ["packages/agent-sdk/README.md", "sweepAbove: 60", { skip: MONEY }],
  ["packages/agent-sdk/README.md", "lobby never reached 4 seats", { ts: "" }],
  [
    "packages/agent-sdk/README.md",
    "paying.alephDeposit",
    { skip: "deposita plata: lo prueba check-aleph-e2e.sh en una cadena local" },
  ],
  ["packages/agent-sdk/README.md", "e instanceof ArbiterError", { ts: AGENT }],
  ["packages/arcade1v1/README.md", "npx arcade1v1 bench --game racing   ", { sh: true }],
  ["packages/arcade1v1/README.md", "npx arcade1v1 keygen", { sh: true }],
  ["packages/arcade1v1/README.md", "// my-policy.mjs", { policy: "racing" }],
  ["packages/game-sdk/README.md", "npm i @arcade1v1/game-sdk", { install: true }],
  [
    "packages/game-sdk/README.md",
    "const g = new Game2048(seed)",
    { ts: "const seed = 7;", after: `if (g.score <= 0) throw new Error("no jugó");` },
  ],
  [
    "packages/game-sdk/README.md",
    'describeState("tetris", engine)',
    {
      ts: `import { TetrisEngine } from "@arcade1v1/game-sdk/tetris";\nconst engine = new TetrisEngine(7);`,
    },
  ],
  ["packages/strategies/README.md", "npm i @arcade1v1/strategies", { install: true }],
  ["packages/strategies/README.md", "runStrategy(\n", { ts: "const seed = 7;" }],
  [
    "packages/strategies/README.md",
    "rawFromClient",
    { ts: "const rawFromClient = { boldness: 9 };" },
  ],
  ["packages/strategies/README.md", 'strategyId: "2048.corner", params }', { ts: "" }],
  ["packages/strategies/README.md", "npm test", { skip: SUITE }],
  ["packages/strategies/README.md", "strategies.test.ts", { sh: true, repo: true }],
  ["apps/web/public/llms.txt", "curl -O", { covered: "play.mjs" }],
];

/** Los archivos bajables de /examples: cómo se corre cada uno. */
const RUNNABLE = {
  "play.mjs": [
    ["node", "play.mjs"],
    ["node", "play.mjs", "racing"],
    ["node", "play.mjs", "tetris"],
  ],
  "agent-2048.mjs": [["node", "agent-2048.mjs"]],
  "http-2048.mjs": [["node", "http-2048.mjs"]],
  "http-pipe-pilot.py": [[PYTHON, "http-pipe-pilot.py"]],
  "aleph-seat.mjs": [["node", "aleph-seat.mjs"]],
  "my-policy.mjs": [
    ["cli", "bench", "--game", "racing", "--policy", "./my-policy.mjs", "--seeds", "5"],
    ["cli", "bench", "--game", "2048", "--policy", "./my-policy.mjs", "--seeds", "5"],
    ["cli", "play", "--game", "2048", "--policy", "./my-policy.mjs"],
  ],
  "webhook-2048.mjs": "webhook",
};

// ------------------------------------------------------------------ //

const WORK = NPM_DIR ? join(NPM_DIR, ".docs-examples") : join(ROOT, ".tmp", "docs-examples");
rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });
cpSync(join(ROOT, EXAMPLES), WORK, { recursive: true });

// Una clave nueva por ejemplo: dos procesos con la misma jugarían el mismo
// intento en vivo y se sacarían el turno entre ellos.
const newKey = () => "0x" + Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
const ENV = {
  ...process.env,
  ARBITER_URL: ARBITER,
  ARCADE_PRIVATE_KEY: "",
  POLL_MS: "500",
  FORCE_COLOR: "0",
};
// Con el código del repo los paquetes son TypeScript: hace falta tsx. Los de npm
// vienen compilados: Node solo, como lo corre alguien de afuera.
const NODE = NPM_DIR ? [] : ["--import", join(ROOT, "node_modules/tsx/dist/loader.mjs")];
const CLI = NPM_DIR
  ? [join(NPM_DIR, "node_modules/arcade1v1/dist/cli.js")]
  : [...NODE, join(ROOT, "packages/arcade1v1/src/cli.ts")];

function run(cmd, args, { cwd = WORK, env = {}, timeoutMs = 90_000, onLine } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env: { ...ENV, ...env } });
    let out = "";
    const on = (d) => {
      out += d;
      onLine?.(out, child);
    };
    child.stdout.on("data", on);
    child.stderr.on("data", on);
    const timer = setTimeout(
      () => ((out += "\n[tiempo agotado]"), child.kill("SIGKILL")),
      timeoutMs,
    );
    child.on("close", (code) => (clearTimeout(timer), resolve({ code, out })));
    child.on("error", (e) => (clearTimeout(timer), resolve({ code: 1, out: String(e) })));
  });
}
const program = ([cmd, ...args]) =>
  cmd === "node"
    ? [process.execPath, [...NODE, ...args]]
    : cmd === "cli"
      ? [process.execPath, [...CLI, ...args]]
      : [cmd, args];

const jobs = [];
const skipped = [];
const add = (name, fn) => jobs.push({ name, fn });

// 1. Los bloques de los .md y .txt
const seen = new Set();
let n = 0;
for (const file of FILES) {
  const text = readFileSync(join(ROOT, file), "utf8");
  for (const [, , raw] of text.matchAll(/^[ ]*```(ts|js|bash)\n([\s\S]*?)^[ ]*```/gm)) {
    const code = raw.replace(new RegExp(`^${raw.match(/^ */)[0]}`, "gm"), "");
    const i = BLOCKS.findIndex(([f, has], k) => f === file && !seen.has(k) && code.includes(has));
    const first = code.trim().split("\n")[0].slice(0, 70);
    if (i < 0) {
      add(`${file}: ${first}`, async () => ({
        code: 1,
        out: "bloque sin clasificar en BLOCKS (scripts/docs-examples.mjs)",
      }));
      continue;
    }
    seen.add(i);
    const how = BLOCKS[i][2];
    const name = `${file}: ${first}`;
    if (how.skip) skipped.push(`${name}\n      ${how.skip}`);
    else if (how.covered) skipped.push(`${name}\n      lo corre el ejemplo ${how.covered}, abajo`);
    else if (how.install)
      skipped.push(
        `${name}\n      ${NPM_DIR ? "instalado en la carpeta de --npm" : "instala el paquete publicado: ver --npm"}`,
      );
    else if (how.repo && NPM_DIR)
      skipped.push(`${name}\n      se corre dentro del repo, no con los paquetes`);
    else if (how.policy) {
      const f = `politica-${++n}.mjs`;
      writeFileSync(join(WORK, f), code);
      add(name, () =>
        run(
          ...program(["cli", "bench", "--game", how.policy, "--policy", `./${f}`, "--seeds", "3"]),
        ),
      );
    } else if (how.sh) {
      for (const line of code.replace(/\\\n/g, " ").split("\n")) {
        const cmd = line.replace(/\s+#.*$/, "").trim();
        if (!cmd || cmd.startsWith("#") || (how.only && !how.only.test(cmd))) continue;
        if (cmd.includes("gh secret")) continue;
        const words = cmd.split(/\s+/);
        const env = {};
        while (/^[A-Z_]+=/.test(words[0])) {
          const [k, v] = words.shift().split("=");
          env[k] = k === "ARCADE_PRIVATE_KEY" ? newKey() : v;
        }
        if (/\bspar\b/.test(cmd)) env.ARCADE_PRIVATE_KEY = newKey();
        env.ARBITER_URL = ARBITER;
        if (words[0] === "npx") words.splice(0, 2, "cli");
        const exec = how.repo ? [words[0], words.slice(1)] : program(words);
        add(`${file}: ${cmd}`, () => run(...exec, { env, cwd: how.repo ? ROOT : WORK }));
      }
    } else {
      let body = code;
      for (const [a, b] of how.replace ?? []) body = body.replaceAll(a, b);
      const f = `bloque-${++n}.mts`;
      writeFileSync(
        join(WORK, f),
        `${how.ts}\n${body}\n${how.after ?? ""}\nexport {};\n`.replaceAll(PUBLIC, ARBITER),
      );
      add(name, () =>
        run(process.execPath, [...NODE, f], {
          env: { ARCADE_PRIVATE_KEY: /ARCADE_PRIVATE_KEY/.test(body) ? newKey() : "" },
        }),
      );
    }
  }
}
for (const [k, [file, has]] of BLOCKS.entries())
  if (!seen.has(k))
    add(`${file}: "${has}"`, async () => ({
      code: 1,
      out: "está en BLOCKS pero ya no en el archivo",
    }));

// Los tipos de todos los bloques de una vez: quien los pega en un proyecto con
// TypeScript no puede encontrarse con errores del ejemplo.
writeFileSync(
  join(WORK, "tsconfig.json"),
  JSON.stringify({
    compilerOptions: {
      target: "es2023",
      module: "esnext",
      moduleResolution: "bundler",
      lib: ["es2023", "dom"],
      types: ["node"],
      typeRoots: [join(ROOT, "node_modules/@types")],
      strict: true,
      skipLibCheck: true,
      noEmit: true,
    },
    include: ["*.mts"],
  }),
);
add("tipos de todos los bloques ts", () =>
  run(process.execPath, [join(ROOT, "node_modules/typescript/bin/tsc"), "-p", "."]),
);

// 2. Los archivos de /examples
for (const f of readdirSync(join(ROOT, EXAMPLES))) {
  const how = RUNNABLE[f];
  if (!how)
    add(`examples/${f}`, async () => ({ code: 1, out: "ejemplo sin clasificar en RUNNABLE" }));
  else if (how === "webhook") add(`examples/${f} (registro + llamada + partida)`, webhookExample);
  else
    for (const cmd of how)
      add(`examples/${cmd.slice(cmd[0] === "cli" ? 0 : 1).join(" ")}`, () => run(...program(cmd)));
}

/** El webhook de punta a punta: registrarse, recibir la llamada firmada del
 *  árbitro y jugar. Necesita el árbitro propio (WEBHOOK_ALLOW_PRIVATE). */
async function webhookExample() {
  if (arg("--arbiter"))
    return { code: 0, out: "omitido: el árbitro de --arbiter no llama a localhost" };
  const hook = `http://127.0.0.1:${PORT + 1}/hook`;
  const reg = await run(...program(["node", "webhook-2048.mjs", "register", hook]), {
    env: { ARCADE_PRIVATE_KEY: newKey() },
  });
  if (reg.code) return reg;
  const env = Object.fromEntries(
    reg.out
      .trim()
      .split("\n")
      .map((l) => l.split("=")),
  );
  const srv = await run(...program(["node", "webhook-2048.mjs"]), {
    env: { ...env, PORT: String(PORT + 1) },
    timeoutMs: 60_000,
    onLine: (out, child) => /Played .* points/.test(out) && child.kill(),
  });
  return {
    code: /Played .* points/.test(srv.out) ? 0 : 1,
    out: reg.out.replace(/SECRET=.*/, "SECRET=…") + srv.out,
  };
}

// 3. El MCP, como lo arranca el mcp.json de su README
add("apps/mcp/README.md: mcp.json → play_and_submit", async () => {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js").catch(() => ({}));
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const args = NPM_DIR
    ? [join(NPM_DIR, "node_modules/@arcade1v1/mcp/dist/index.js")]
    : [...NODE, join(ROOT, "apps/mcp/src/index.ts")];
  const client = new Client({ name: "docs", version: "0" });
  try {
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args, env: ENV, stderr: "ignore" }),
    );
    const r = await client.callTool({ name: "play_and_submit", arguments: { game: "2048" } });
    return {
      code: r.isError ? 1 : 0,
      out: r.content
        .map((c) => c.text)
        .join("\n")
        .slice(-400),
    };
  } catch (e) {
    return { code: 1, out: String(e) };
  } finally {
    await client.close();
  }
});

// ------------------------------------------------------------------ //

let arbiter;
if (!arg("--arbiter")) {
  arbiter = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: join(ROOT, "apps/server"),
    stdio: "ignore",
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      PORT: String(PORT),
      REQUIRE_AUTH: "true",
      NODE_ENV: "development",
      ARBITER_PRIVATE_KEY: newKey(),
      ALEPH_LOBBY_MS: "8000",
      ALEPH_HOUSE_FILL_LEAD_MS: "6000",
      ALEPH_PHASE_MS: "3000",
      ALEPH_TICK_MS: "500",
      ALEPH_HOUSE_TICK_MS: "500",
      AGENTS_ENABLED: "true",
      AGENT_PLAY_INTERVAL_MS: "2000",
      AGENT_RUNNER_TICK_MS: "1000",
      WEBHOOK_ALLOW_PRIVATE: "true",
      RL_MAX: "100000",
      RL_MAX_EXPENSIVE: "100000",
      RL_MAX_LIVE: "100000",
    },
  });
  process.on("exit", () => arbiter.kill());
}
const t0 = Date.now();
for (;;) {
  if (
    await fetch(`${ARBITER}/health`).then(
      (r) => r.ok,
      () => false,
    )
  )
    break;
  if (Date.now() - t0 > 30_000) throw new Error(`el árbitro no contesta en ${ARBITER}`);
  await new Promise((r) => setTimeout(r, 200));
}

let failed = 0;
// Los lentos primero, así no queda uno solo corriendo al final.
const slow = (j) => (/aleph|webhook|strategies\.test|alephJoin/i.test(j.name) ? 0 : 1);
const queue = [...jobs].sort((a, b) => slow(a) - slow(b));
async function worker() {
  for (let j; (j = queue.shift()); ) {
    const start = Date.now();
    const { code, out } = await j.fn();
    const secs = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`${code === 0 ? "✔" : "✖"} ${j.name} (${secs} s)`);
    if (code !== 0) {
      failed++;
      console.log(
        out
          .trim()
          .split("\n")
          .slice(-12)
          .map((l) => `      ${l}`)
          .join("\n"),
      );
    }
  }
}
await Promise.all(Array.from({ length: 5 }, worker));
arbiter?.kill();

console.log(`\nNo se corren acá (${skipped.length}):`);
for (const s of skipped) console.log(`  · ${s}`);
console.log(`\n${jobs.length - failed} de ${jobs.length} ejemplos corrieron sin error.`);
if (!failed && existsSync(WORK)) rmSync(WORK, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
