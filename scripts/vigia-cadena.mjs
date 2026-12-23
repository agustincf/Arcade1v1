// La cadena del vigía: cada corrida de .github/workflows/keep-alive.yml lanza la
// siguiente. El cron de GitHub no alcanza: medido el 2026-12-23, de las corridas
// pedidas cada 10 minutos llegaba 1 de cada 50, con huecos de 7 horas. El cron
// queda de respaldo: si la cadena se corta, la arranca de nuevo.
// Diseño: docs/superpowers/specs/2026-12-23-vigia-puntual-design.md
//
// Lo corre el trabajo `siguiente`, después de esperar 10 minutos en el entorno
// `vigia-espera` (la espera no ocupa una máquina). Acá se decide:
//
//   - frenar — la corrida empezó hace muy poco: la espera no existe. GitHub crea
//              solo un entorno que falta, y sin espera la cadena giraría sin
//              pausa. Queda en rojo.
//   - ceder  — hay una corrida más nueva sin terminar (el cron, o una a mano):
//              la cadena la sigue esa. Así nunca hay dos.
//   - lanzar — lo normal.
//
// Sin dependencias (Node 18+ y la CLI `gh`, con GH_TOKEN y `actions: write`).

const WORKFLOW = "keep-alive.yml";
/** Ninguna corrida lanza otra antes de esto. Con la espera de 10 minutos sobra;
 *  sin ella, es lo que evita que la cadena gire sin pausa. */
export const MINIMO_MS = 8 * 60_000;
const INTENTOS = 3;
const ENTRE_INTENTOS_MS = 20_000;

/** Qué hacer, dada esta corrida (`yo`) y las últimas de la misma rama. */
export function decidirRelevo({ yo, corridas, ahora }) {
  const pasaron = ahora - Date.parse(yo.run_started_at);
  // `!(x >= y)` y no `x < y`: con una fecha ilegible (NaN) también frena.
  if (!(pasaron >= MINIMO_MS))
    return {
      accion: "frenar",
      motivo:
        `esta corrida empezó hace ${Math.round(pasaron / 1000)} s y el mínimo son ${MINIMO_MS / 1000} s. ` +
        "Falta el entorno `vigia-espera` con su espera de 10 minutos (Settings → Environments; DEPLOY.md, Keep-alive).",
    };
  const nueva = corridas.find((r) => r.run_number > yo.run_number && r.status !== "completed");
  if (nueva)
    return { accion: "ceder", motivo: `la cadena la sigue la corrida ${nueva.run_number}` };
  return { accion: "lanzar", motivo: `pasaron ${Math.round(pasaron / 60_000)} minutos` };
}

/** Lee las corridas, decide y, si toca, lanza la siguiente en la misma rama.
 *  Cada pedido a GitHub se intenta 3 veces; si ninguna anda, tira el error. */
export async function relevar({
  repo,
  corridaId,
  rama,
  gh,
  ahora = Date.now,
  esperar = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  const insistir = async (...args) => {
    for (let intento = 1; ; intento++) {
      try {
        return gh(...args);
      } catch (err) {
        if (intento === INTENTOS) throw err;
        console.log(`GitHub no contestó (${err?.message ?? err}); reintento en 20 s`);
        await esperar(ENTRE_INTENTOS_MS);
      }
    }
  };
  const yo = JSON.parse(await insistir("api", `repos/${repo}/actions/runs/${corridaId}`));
  const lista = `repos/${repo}/actions/workflows/${WORKFLOW}/runs?branch=${encodeURIComponent(rama)}&per_page=20`;
  const corridas = JSON.parse(await insistir("api", lista)).workflow_runs;
  const decision = decidirRelevo({ yo, corridas, ahora: ahora() });
  if (decision.accion === "lanzar") await insistir("workflow", "run", WORKFLOW, "--ref", rama);
  return decision;
}

async function main() {
  const { execFileSync } = await import("node:child_process");
  const { accion, motivo } = await relevar({
    repo: process.env.GITHUB_REPOSITORY,
    corridaId: process.env.GITHUB_RUN_ID,
    rama: process.env.GITHUB_REF_NAME,
    gh: (...args) => execFileSync("gh", args, { encoding: "utf8" }),
  });
  if (accion === "frenar") {
    console.log(`::error::Cadena del vigía frenada: ${motivo}`);
    process.exit(1);
  }
  console.log(`${accion}: ${motivo}`);
}

const { pathToFileURL } = await import("node:url");
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
