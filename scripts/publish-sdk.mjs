// Publica un SDK del workspace en npm SIN tocar cómo se resuelve adentro del
// repo (la web y el árbitro siguen importando el TypeScript fuente).
//
// Qué hace: compila src/ a ESM + .d.ts en .publish/dist, corrige las
// extensiones de los imports relativos (Node ESM las exige), genera un
// package.json publicable (exports → dist) y publica desde .publish/.
//
// Uso:  node scripts/publish-sdk.mjs <game-sdk|strategies|agent-sdk|arcade1v1> [--dry-run]
//       [--otp=<código 2FA>]
//
// El ORDEN importa: cada paquete pinea sus deps del workspace a la versión
// exacta, así que `strategies` tiene que estar en npm antes que `agent-sdk` (y
// `agent-sdk` antes que `arcade1v1`) o quien lo instale se come un 404 al
// resolver esa dependencia.
import { execSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;

// Paquetes que se publican con este script. Sus subpaths salen de los
// `exports` del package.json del workspace: antes eran una lista a mano que se
// desincronizó (la 0.5.0 habría salido sin /live ni /flappy-live, y el
// agent-sdk publicado, que los importa, no se habría podido ni importar).
// `strategies` es dependencia del agent-sdk: si no está en npm, el agent-sdk
// publicado es ininstalable. `arcade1v1` (sin scope) es solo el ejecutable de
// `npx arcade1v1`: un `bin` que llama al agent-sdk.
const PACKAGES = ["game-sdk", "strategies", "agent-sdk", "arcade1v1"];

const name = process.argv[2];
const dryRun = process.argv.includes("--dry-run");
// Código 2FA de un solo uso (cuentas con doble factor "auth-and-writes"): se
// reenvía a npm publish. TOTP vale ~30s, alcanza para publicar varios paquetes.
const otpArg = process.argv.find((a) => a.startsWith("--otp="));
if (!PACKAGES.includes(name)) {
  console.error(`uso: node scripts/publish-sdk.mjs <${PACKAGES.join("|")}> [--dry-run]`);
  process.exit(1);
}

const pkgDir = join(ROOT, "packages", name);
const stage = join(pkgDir, ".publish");
const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));

// Cada export del workspace ("./live": "./src/live.ts") se publica como
// dist/live.js + dist/live.d.ts. Un export que no siga esa forma cortaría la
// correspondencia, así que se rechaza antes de compilar. Un paquete que solo
// trae un `bin` (arcade1v1) no exporta nada.
const defaultExports = pkg.bin ? {} : { ".": "./src/index.ts" };
const entries = Object.entries(pkg.exports ?? defaultExports).map(([key, file]) => {
  const entry = key === "." ? "index" : key.slice(2);
  if (file !== `./src/${entry}.ts`) {
    console.error(`${name}: el export "${key}" apunta a ${file}; se esperaba ./src/${entry}.ts`);
    process.exit(1);
  }
  return entry;
});

// 1) Compilar a .publish/dist (ESM + declaraciones).
rmSync(stage, { recursive: true, force: true });
mkdirSync(join(stage, "dist"), { recursive: true });
const tsconfigPath = join(pkgDir, "tsconfig.publish.json");
writeFileSync(
  tsconfigPath,
  JSON.stringify(
    {
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "bundler",
        lib: ["ES2022", "DOM"],
        // TypeScript 6 ya no suma solos los tipos de node_modules/@types: la
        // CLI (agent-sdk/cli, arcade1v1) usa process y node:fs.
        types: ["node"],
        strict: true,
        skipLibCheck: true,
        esModuleInterop: true,
        declaration: true,
        rootDir: "src",
        outDir: ".publish/dist",
      },
      include: ["src"],
    },
    null,
    2,
  ),
);
try {
  execSync(`npx tsc -p ${tsconfigPath}`, { cwd: ROOT, stdio: "inherit" });
} finally {
  rmSync(tsconfigPath, { force: true });
}

// Cada `bin` del workspace ("./src/cli.ts") se publica como dist/cli.js (sin
// "./": npm 11 lo toma por inválido y lo borra al publicar); tsc
// conserva su primera línea (#!/usr/bin/env node).
const bins = Object.fromEntries(
  Object.entries(pkg.bin ?? {}).map(([cmd, file]) => {
    const m = /^\.\/src\/([\w-]+)\.ts$/.exec(file);
    if (!m) {
      console.error(`${name}: el bin "${cmd}" apunta a ${file}; se esperaba ./src/<archivo>.ts`);
      process.exit(1);
    }
    return [cmd, `dist/${m[1]}.js`];
  }),
);

// 2) Node ESM exige extensión en los imports relativos; tsc no la agrega.
for (const f of readdirSync(join(stage, "dist"))) {
  const p = join(stage, "dist", f);
  const src = readFileSync(p, "utf8");
  const fixed = src.replace(/(from\s+["'])(\.\.?\/[^"']+?)(["'])/g, (m, a, spec, z) =>
    /\.(js|json)$/.test(spec) ? m : `${a}${spec}.js${z}`,
  );
  if (fixed !== src) writeFileSync(p, fixed);
}

// 3) package.json publicable: mismos metadatos, exports apuntando a dist.
const exportsMap = {};
for (const e of entries) {
  exportsMap[e === "index" ? "." : `./${e}`] = {
    types: `./dist/${e}.d.ts`,
    default: `./dist/${e}.js`,
  };
}
const deps = { ...(pkg.dependencies ?? {}) };
// Las deps del workspace ("*") se pinean a la versión workspace: un "*" suelto
// en el paquete publicado apuntaría a cualquier versión del registry (o a un
// 404 si esa dep aún no se publicó, como le pasó a strategies).
for (const depName of Object.keys(deps)) {
  if (!depName.startsWith("@arcade1v1/")) continue;
  const wsPkg = JSON.parse(
    readFileSync(join(ROOT, "packages", depName.split("/")[1], "package.json"), "utf8"),
  );
  deps[depName] = `^${wsPkg.version}`;
}
writeFileSync(
  join(stage, "package.json"),
  JSON.stringify(
    {
      name: pkg.name,
      version: pkg.version,
      description: pkg.description,
      keywords: pkg.keywords,
      homepage: pkg.homepage,
      repository: pkg.repository,
      license: pkg.license,
      type: "module",
      engines: { node: ">=18" },
      // Un ejecutable corre al importarse: no es "sin efectos" para un bundler.
      ...(Object.keys(bins).length ? { bin: bins } : { sideEffects: false }),
      ...(Object.keys(exportsMap).length ? { exports: exportsMap } : {}),
      ...(Object.keys(deps).length ? { dependencies: deps } : {}),
    },
    null,
    2,
  ),
);
cpSync(join(pkgDir, "README.md"), join(stage, "README.md"));
cpSync(join(ROOT, "LICENSE"), join(stage, "LICENSE"));

// 4) Publicar.
execSync(`npm publish --access public${dryRun ? " --dry-run" : ""}${otpArg ? ` ${otpArg}` : ""}`, {
  cwd: stage,
  stdio: "inherit",
});
console.log(`✓ ${pkg.name}@${pkg.version} ${dryRun ? "(dry-run) " : ""}listo`);
