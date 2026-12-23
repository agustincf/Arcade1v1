/** @type {import('next').NextConfig} */
const nextConfig = {
  // El motor compartido (game-sdk) y el cliente del arbitro (agent-sdk)
  // vienen en TypeScript: Next los transpila.
  transpilePackages: ["@arcade1v1/game-sdk", "@arcade1v1/agent-sdk", "@arcade1v1/strategies"],

  // Next 16 escribe AGENTS.md y CLAUDE.md en apps/web cada vez que `next dev`
  // detecta un agente de código. En este repo el AGENTS.md de la raíz es la
  // guía para los agentes que JUEGAN; un segundo AGENTS.md con reglas de Next
  // lo confunde, y además quedaban como archivos sueltos sin commitear.
  agentRules: false,

  // El ejemplo en Python cambió de nombre junto con el juego (2026-12-23).
  async redirects() {
    return [
      {
        source: "/examples/http-flappy.py",
        destination: "/examples/http-pipe-pilot.py",
        permanent: true,
      },
    ];
  },

  // Cabeceras de seguridad para una app que firma transacciones de dinero:
  // sobre todo prohibir que OTRO sitio nos meta en un iframe (clickjacking
  // sobre los botones de depositar/cobrar).
  async headers() {
    return [
      // El catálogo de APIs (RFC 9727): un Linkset que apunta al openapi.json.
      // La RFC pide este tipo con su perfil, y que un HEAD responda con el Link.
      // Lo leen máquinas desde cualquier origen.
      {
        source: "/.well-known/api-catalog",
        headers: [
          {
            key: "Content-Type",
            value: 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
          },
          { key: "Link", value: '</.well-known/api-catalog>; rel="api-catalog"' },
          { key: "Access-Control-Allow-Origin", value: "*" },
        ],
      },
      // La descripción de la API y las guías para LLMs: legibles desde cualquier origen.
      ...["/openapi.json", "/llms.txt", "/llms-full.txt"].map((source) => ({
        source,
        headers: [{ key: "Access-Control-Allow-Origin", value: "*" }],
      })),
      // Los ejemplos para agentes: texto plano (se leen en el navegador y no se
      // bajan solos), legibles desde cualquier origen.
      {
        source: "/examples/:file",
        headers: [
          { key: "Content-Type", value: "text/plain; charset=utf-8" },
          { key: "Access-Control-Allow-Origin", value: "*" },
        ],
      },
      // Las páginas que un agente lee primero avisan dónde está su versión en
      // texto (y el proxy la sirve con Accept: text/markdown, ver proxy.ts).
      ...["/", "/agents", "/agents/start", "/build"].map((source) => ({
        source,
        headers: [
          {
            key: "Link",
            value:
              '</llms.txt>; rel="alternate"; type="text/markdown", ' +
              '</openapi.json>; rel="service-desc"; type="application/json", ' +
              '</.well-known/api-catalog>; rel="api-catalog"',
          },
        ],
      })),
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
