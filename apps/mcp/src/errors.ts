// Los errores del árbitro llegan con un código fijo (`{ error, code, hint }`,
// ver ArbiterError en @arcade1v1/agent-sdk). El cliente MCP solo le muestra al
// modelo `error.message`, así que acá se reescribe para que lo primero que lea
// sea el código y lo último qué hacer:
//
//   [RULES_VERSION_MISMATCH] rules version mismatch (…) (HTTP 400). Hint: Upgrade …
//
// Un error sin código (la red, un proxy, el propio SDK) pasa tal cual.

/** Un error ya explicado (no se vuelve a envolver). */
const EXPLAINED = Symbol.for("arcade1v1.mcp.explained");

export function explainError(e: unknown, redact: (s: string) => string = (s) => s): unknown {
  if (!(e instanceof Error)) return e;
  const x = e as Error & {
    code?: unknown;
    hint?: unknown;
    error?: unknown;
    status?: unknown;
    [EXPLAINED]?: true;
  };
  if (x[EXPLAINED] || typeof x.code !== "string") return e;
  const what = redact(typeof x.error === "string" ? x.error : e.message);
  const status = typeof x.status === "number" ? ` (HTTP ${x.status})` : "";
  const hint = typeof x.hint === "string" ? ` Hint: ${x.hint}` : "";
  // Sin `cause`, igual que errorWithoutUrls (tools.ts): el original puede
  // llevar una URL del RPC en otras propiedades.
  return Object.assign(new Error(`[${x.code}] ${what}${status}.${hint}`), {
    code: x.code,
    ...(typeof x.hint === "string" ? { hint: x.hint } : {}),
    [EXPLAINED]: true as const,
  });
}
