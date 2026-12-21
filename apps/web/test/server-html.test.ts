// El contenido de cada página tiene que venir DENTRO del <main> del HTML del
// servidor. Un `loading.tsx` en la raíz lo rompe sin que se note en un navegador:
// el servidor manda "cargando…" y el contenido escondido al final, que solo
// aparece con JavaScript. Quien lee la página sin ejecutarlo (muchos agentes)
// se queda sin nada.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";

test("no hay loading.tsx en la raíz: el contenido viaja en el HTML", () => {
  assert.equal(existsSync(new URL("../app/loading.tsx", import.meta.url)), false);
});
