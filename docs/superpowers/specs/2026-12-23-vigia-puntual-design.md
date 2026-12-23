# El vigía, puntual de verdad (diseño y plan)

Aprobado por el dueño el 2026-12-23. Punto O4 de [`docs/MAINNET.md`](../../MAINNET.md).

## El problema, medido

`keep-alive.yml` pide una corrida cada 10 minutos, pero GitHub atrasa y saltea
los cron. Medido el 2026-12-23 con `gh run list`:

| Workflow       | Período       | Corridas | Esperadas | Hueco típico (mediana) | Peor hueco |
| -------------- | ------------- | -------- | --------- | ---------------------- | ---------- |
| keep-alive.yml | 20/11 → 23/12 | 95       | ~4.700    | 7,2 h                  | 25,4 h     |
| sparring.yml   | 8/12 → 23/12  | 48       | ~750      | 6,3 h                  | 21,4 h     |

La documentación de GitHub lo avisa: el evento `schedule` se atrasa con mucha
carga y "some queued jobs may be dropped". Con plata real, una caída del árbitro
se avisaría horas tarde.

**Objetivo:** una corrida del vigía cada ~10 minutos, sin costo mensual, sin
cuentas ni secretos nuevos. **No es objetivo:** acelerar el sparring (sus
asientos duran 3 días; se corrige lo que dicen los textos) ni avisar por otro
canal que no sea el issue.

## Alternativas

- **A. GitHub se encadena solo (elegida).** Cada corrida, al terminar, espera 10
  minutos con el _wait timer_ de un entorno y lanza la siguiente con
  `workflow_dispatch` y el token propio de la corrida. Gratis en repos públicos;
  la espera no ocupa una máquina. Si la cadena se corta, el cron la arranca de
  nuevo (horas después, como hoy).
- **B. Upstash QStash** (1.000 mensajes por día gratis). Puntual, pero guarda un
  token de GitHub que vence, y el árbitro también depende de Upstash: podrían
  caerse juntos el árbitro y su alarma.
- **C. cron-job.org o Cloudflare Workers.** Puntuales y gratis, pero suman otra
  empresa y el mismo token.
- **Descartadas:** Vercel Hobby (cron una vez por día), Render cron (mínimo USD 1
  por mes) y el árbitro como disparador (si se cae, no avisa).

## Cómo funciona

`keep-alive.yml` tiene dos trabajos:

1. `ping`: el vigía de siempre. No espera nada, así que una corrida a mano
   (`simular`) avisa enseguida.
2. `siguiente`: usa el entorno `vigia-espera` (espera de 10 minutos, solo la rama
   `main`) y corre `scripts/vigia-cadena.mjs`, que decide si lanza otra corrida.
   Va aunque `ping` haya fallado: un script roto no corta la cadena. Si alguien
   cancela la corrida, no sigue.

`scripts/vigia-cadena.mjs` cuida dos cosas:

- **El freno.** Si el entorno no existe, GitHub lo crea solo y sin espera: la
  cadena giraría sin pausa. Por eso ninguna corrida lanza otra antes de 8 minutos
  de haber empezado; si pasa, el trabajo queda en rojo y dice qué falta.
- **Una sola cadena.** El cron y las corridas a mano también llegan. Sigue la
  cadena solo la corrida más nueva de la rama: las demás terminan en verde sin
  lanzar nada.

Si GitHub no contesta, reintenta 3 veces; si tampoco, queda en rojo y el cron
rescata la cadena.

## Costo

- **GitHub:** ~130 vueltas cortas por día, menos que las 144 que ya pedía el cron.
- **Render (gratis, 750 horas por mes):** el árbitro pasa de estar despierto la
  mitad del día a estarlo siempre: hasta 744 horas en un mes de 31 días. Entra,
  pero sin lugar para otro servicio gratis en la misma cuenta. Si se pasa, Render
  suspende el servicio hasta el mes siguiente.

## Plan

1. Pruebas y `scripts/vigia-cadena.mjs` (`decidirRelevo`, `relevar`).
2. `keep-alive.yml` con los dos trabajos, y una prueba de su forma.
3. Crear el entorno `vigia-espera`, probar la cadena desde la rama y medir.
4. Documentación (O4, DEPLOY, CONTRIBUTING, sparring) y CHANGELOG.
