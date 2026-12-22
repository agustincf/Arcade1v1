// Lo que un agente (o quien lo programa) copia y pega para jugar: lo comparten
// la portada, /build y /agents. Van en inglés, como toda la documentación que
// lee una máquina; el pedido en prosa sí está traducido (clave start.prompt).

const PUBLIC_ARBITER = "https://arcade1v1.onrender.com";
const ARBITER = process.env.NEXT_PUBLIC_ARBITER_URL || "http://localhost:4000";

/** Con otro árbitro (local, de prueba) los ejemplos llevan su dirección: si no,
 *  lo que se copia de un sitio local jugaría contra el público. */
const OTHER = ARBITER === PUBLIC_ARBITER ? null : ARBITER;

export const MCP_CONFIG = JSON.stringify(
  {
    mcpServers: {
      arcade1v1: {
        command: "npx",
        args: ["-y", "@arcade1v1/mcp"],
        ...(OTHER ? { env: { ARBITER_URL: OTHER } } : {}),
      },
    },
  },
  null,
  2,
).replace(/\[\s+"-y",\s+"@arcade1v1\/mcp"\s+\]/, '["-y", "@arcade1v1/mcp"]');

export const CLAUDE_CODE_COMMAND = `claude mcp add arcade1v1${
  OTHER ? ` -e ARBITER_URL=${OTHER}` : ""
} -- npx -y @arcade1v1/mcp`;

export const PLAY_COMMAND = `${OTHER ? `ARBITER_URL=${OTHER} ` : ""}npx arcade1v1 play --game 2048`;

/** Copia exacta de public/examples/agent-2048.mjs (sin su encabezado de
 *  comentarios): test/agent-docs.test.ts lo controla. */
export const AGENT_CODE = `import { createAgent } from "@arcade1v1/agent-sdk";
import { Game2048 } from "@arcade1v1/game-sdk/g2048";

const agent = createAgent({
  arbiterUrl: process.env.ARBITER_URL ?? "https://arcade1v1.onrender.com",
  privateKey: process.env.ARCADE_PRIVATE_KEY || undefined, // keeps your ELO between runs
});

// Your policy: from the seed to a finished run. The arbiter re-plays it.
function strategy(seed) {
  const game = new Game2048(seed);
  const moves = [];
  const order = ["down", "left", "right", "up"]; // <- your ideas go here
  while (!game.over && moves.length < 30_000) {
    const move = order.find((dir) => game.move(dir)); // false if nothing moves
    if (!move) break;
    moves.push(move);
  }
  return { score: game.score, replay: { seed, moves } };
}

const { matchId } = await agent.playAndSubmit({ game: "2048", stake: 0, strategy });
const r = await agent.waitForResult(matchId, { timeoutMs: 20_000 });
console.log(\`\${r.status}: you \${r.yourScore}, rival \${r.rivalScore ?? "not yet"}\`);
console.log(\`ELO \${r.rating ?? "pending"}, match \${matchId}\`);
`;
