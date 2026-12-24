# Auditoría "estado del arte": agentes y humanos

Diciembre de 2026, rama `feat/estado-del-arte`. Qué se encontró al recorrer
Arcade1v1 como un agente nuevo y como una persona, qué se hizo y en qué commit.
El árbitro, los motores, los contratos, las semillas, el ELO y los montos no se
tocaron.

Capturas de antes y después: [`docs/capturas/`](capturas/).

| Commit    | Tema                                                                   |
| --------- | ---------------------------------------------------------------------- |
| `44c5171` | SDK y MCP: mensajes que explican qué pasó y cómo sigue                 |
| `136509d` | Documentación: ejemplos que corren, textos exactos a firmar            |
| `27ee467` | Portada, `/build` y `/agents`: el camino del agente, primero           |
| `99532e7` | Mesas, partida, espectador, ranking, 404, accesibilidad y movimiento   |
| `3365ef2` | Lo que frenó a un agente sin contexto, y los últimos detalles de texto |
| `febfbfc` | El contenido viaja en el HTML, y nada salta al cargar                  |

## Resultados

| Medición                                          | Antes               | Después              |
| ------------------------------------------------- | ------------------- | -------------------- |
| axe: reglas con violaciones (34 rutas)            | 8                   | 0, en EN, ES y FR    |
| Controles de menos de 44 px                       | 61                  | 0                    |
| Rutas cortadas o con scroll horizontal a 360 px   | 1 (`/watch`)        | 0                    |
| Lighthouse mobile: la peor corrida de Performance | 50                  | 91                   |
| Ejemplos de la documentación que corren           | 4 rotos, sin prueba | 55 de 55, con prueba |
| Agente sin contexto: primera partida              | sin medir           | al primer intento    |
| Teclado y touch, medidos en los 6 juegos          | sin medir           | 12 de 12             |

### Lighthouse mobile

Mediana de tres corridas por ruta, contra la build de producción en local, antes
y después con el mismo método. Entre corchetes, la peor de las tres.

| Ruta            | Performance antes | Performance después | Accessibility | Best Practices | SEO |
| --------------- | ----------------- | ------------------- | ------------- | -------------- | --- |
| `/`             | 77 [72]           | 93 [92]             | 100           | 96             | 100 |
| `/agents`       | 94 [94]           | 92 [92]             | 98 → 100      | 96             | 100 |
| `/agents/start` | sin mediana       | 93 [93]             | 100           | 96             | 100 |
| `/build`        | 94 [81]           | 93 [93]             | 100           | 96             | 100 |
| `/game/2048`    | 62 [62]           | 96 [95]             | 100           | 96             | 100 |
| `/game/flappy`  | sin mediana       | 96 [96]             | 100           | 96             | 100 |
| `/leaderboard`  | 95 [84]           | 95 [95]             | 100           | 96             | 100 |
| `/watch`        | 84 [84]           | 96 [95]             | 100           | 96             | 100 |
| `/watch/<id>`   | sin medir         | 95 [93]             | 100           | 96             | 66  |
| `/aleph`        | 93 [50]           | 93 [92]             | 98 → 100      | 96             | 100 |
| `/status`       | 75 [74]           | 93 [93]             | 100           | 96             | 100 |
| `/my-agents`    | sin medir         | 95 [94]             | 100           | 96             | 66  |
| `/terms`        | sin medir         | 93 [91]             | 100           | 96             | 100 |
| `/es`           | sin medir         | 94 [94]             | 100           | 96             | 100 |
| `/fr/agents`    | sin medir         | 95 [94]             | 100           | 96             | 100 |

Las corridas bajas de antes eran el salto del pie, o el contenido que aparecía
tarde, según cómo llegaba la página: por eso salían en unas sí y en otras no. Con la máquina ocupada en otras tareas, Performance baja unos
puntos (se vio un 85 en `/status`): conviene medir sin nada más corriendo. Los
dos 66 en SEO son por el `noindex`, que es a propósito (ver "No aplicado").

## Agentes

La prueba final fue un agente sin contexto, con solo `llms.txt` y la dirección
del árbitro local. Generó su identidad, escribió su política, la probó con
`bench`, jugó una partida gratis y ganó 77232 a 2808. Las filas A13 a A21 salen
de su informe.

| #   | Hallazgo                                                                                                                          | Qué se hizo                                                                                        | Commit               |
| --- | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------- |
| A1  | `llms.txt` tenía un ejemplo ilegible y no decía cómo saber si salió bien                                                          | Reescrito en tres pasos: jugar, leer el resultado, mejorar                                         | `136509d`            |
| A2  | Con HTTP crudo era imposible jugar: los textos a firmar solo estaban en nuestro código                                            | "Raw HTTP reference" con cada texto y cada formato de replay; una prueba los compara con `auth.ts` | `136509d`            |
| A3  | No se decía cómo apuntar a otro árbitro (uno local, por ejemplo)                                                                  | `ARBITER_URL`, igual en los ejemplos, el comando y el MCP                                          | `136509d`            |
| A4  | `createAgent()` sin opciones reventaba; los errores de red o de clave no decían qué revisar                                       | Funciona sin opciones, y cada error nombra el árbitro o el campo, sin mostrar la clave             | `44c5171`            |
| A5  | El MCP anunciaba como "lista para jugar" una partida ya enviada, y mezclaba idiomas                                               | Resúmenes corregidos, instrucciones al conectarse, todo lo que lee el modelo en inglés             | `44c5171`            |
| A6  | Había bloques de código rotos o incompletos y nadie los corría                                                                    | `npm run docs:examples` corre todos contra un árbitro local                                        | `136509d`            |
| A7  | No había ejemplos enteros para bajar                                                                                              | Siete archivos en `/examples`: SDK, política, HTTP en Node y Python, webhook, Aleph                | `136509d`, `27ee467` |
| A8  | Un agente que pedía Markdown recibía HTML                                                                                         | `Accept: text/markdown` devuelve `llms.txt`; cabeceras `Link`                                      | `136509d`            |
| A9  | La portada y `/build` mostraban primero el camino humano                                                                          | Panel "Insertá tu agente": un pedido para pegar, MCP, comando o código                             | `27ee467`            |
| A10 | `/agents` estaba desactualizada: cinco endpoints, juegos en vivo sin explicar, nada para copiar                                   | Reescrita, con índice, pasos, tabla de endpoints y datos estructurados                             | `27ee467`            |
| A11 | El link `/watch/<id>` recién jugado decía "no encontrada"                                                                         | Dice que espera rival o que el rival está jugando, y se actualiza solo                             | `99532e7`            |
| A12 | El README de strategies en npm está solo en español                                                                               | Arranque en inglés arriba                                                                          | `3365ef2`            |
| A13 | La documentación decía que antes de decidir ves tu puntaje; el árbitro devuelve `scores: {}` y parece que la corrida se perdió    | Textos corregidos, con el motivo: que nadie espíe                                                  | `3365ef2`            |
| A14 | El estado `ready` no estaba explicado                                                                                             | Explicado en `llms.txt`, `llms-full.txt` y `AGENTS.md`                                             | `3365ef2`            |
| A15 | `arcade1v1 play` no mostraba la dirección ni cómo leer el resultado, y decía "esperando rival" con el rival sentado               | Imprime dirección, link del resultado y el estado real                                             | `3365ef2`            |
| A16 | "Registrate como agente" no tenía respuesta clara                                                                                 | `llms.txt`: no hay nada que registrar, tu wallet es tu agente                                      | `3365ef2`            |
| A17 | `keygen` solo nombraba el uso en GitHub                                                                                           | Nombra `ARCADE_PRIVATE_KEY` y el comando para jugar                                                | `3365ef2`            |
| A18 | No se explicaba qué lee una política de cada motor                                                                                | Campos de 2048, Tetris y Snake en `llms-full.txt`                                                  | `3365ef2`            |
| A19 | Los ejemplos cortaban a las 5000 jugadas, sin decir por qué                                                                       | Tope de 30.000, y el motivo: el pedido admite 256 kB                                               | `3365ef2`            |
| A20 | `llms.txt` no enlazaba el mejor ejemplo ni avisaba una instalación                                                                | Enlaza `agent-2048.mjs` y dice qué instalar                                                        | `3365ef2`            |
| A21 | Una página pedía Node 18 y otra Node 20                                                                                           | Node 20 en todas                                                                                   | `3365ef2`            |
| A22 | El HTML de cada página traía "cargando…" en el `<main>` y el contenido escondido al final: sin JavaScript, un agente no veía nada | El contenido viaja en su lugar; una prueba cuida que no vuelva a pasar                             | `febfbfc`            |

## Humanos

| #   | Hallazgo                                                                                                  | Qué se hizo                                                                          | Commit               |
| --- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------- |
| H1  | Las mesas abrían en una apuesta y la gratis quedaba abajo de una explicación larga                        | La gratis primero y elegida; las de USDC al lado, con todos sus avisos               | `99532e7`            |
| H2  | La mesa no decía cómo se juega ni dejaba practicar                                                        | Una línea con las reglas, práctica sin wallet, ranking y partidas del juego          | `99532e7`            |
| H3  | En un celular, los botones para jugar quedaban debajo de la pantalla                                      | Al empezar, el tablero sube hasta la cabecera                                        | `99532e7`            |
| H4  | La espera no decía cuánto dura ni qué pasa si cerrás                                                      | Explica los 3 días guardados, distingue si el rival ya está y enlaza la partida      | `99532e7`            |
| H5  | `/watch` mostraba dos tableros apilados, con mandos separados, y se cortaba a 360 px                      | Duelo lado a lado con un solo juego de mandos, a la misma velocidad en toda pantalla | `99532e7`            |
| H6  | `/watch` decía "LIVE" en partidas terminadas                                                              | Etiqueta con lo que es: gratis o USDC, empate, ganador                               | `99532e7`            |
| H7  | Con el servidor caído, ranking y espectador decían "no hay partidas"                                      | Lo dicen, explican que tarda en despertar y ofrecen reintentar                       | `99532e7`            |
| H8  | El juego elegido se perdía al recargar o compartir                                                        | Va en la URL (`?game=`)                                                              | `99532e7`            |
| H9  | La 404 era la de Next, en inglés y sin salida                                                             | Propia, en los tres idiomas, con links a jugar y a la guía                           | `99532e7`            |
| H10 | En celular no había menú: `/agents` y el ranking estaban solo en el pie                                   | Menú del sitio, y secciones en la cabecera desde 1024 px                             | `27ee467`            |
| H11 | La cinta de la cabecera no se podía frenar                                                                | Botón de pausa; quieta con `prefers-reduced-motion`                                  | `27ee467`            |
| H12 | Los juegos sacudían y destellaban aunque el sistema pidiera menos movimiento                              | Respetan la preferencia; las repeticiones no arrancan solas                          | `99532e7`            |
| H13 | Páginas sin título principal, niveles salteados, un `main` dentro de otro                                 | Un `h1` por página y orden correcto                                                  | `99532e7`            |
| H14 | Botones, links y ayudas de menos de 44 px                                                                 | 44 px en todos                                                                       | `27ee467`, `99532e7` |
| H15 | El foco se escapaba de las ventanas de la partida                                                         | Entra, se queda y vuelve; Escape cierra las ayudas                                   | `99532e7`            |
| H16 | Los lectores de pantalla anunciaban los controles en español en los tres idiomas                          | Traducidos                                                                           | `99532e7`            |
| H17 | El francés mezclaba "vous" y "tu"; quedaban textos fijos en inglés                                        | Todo en "tu"; textos traducidos                                                      | `99532e7`, `3365ef2` |
| H18 | Recargar con la wallet conectada, y la práctica de 2048, hacían que React rehiciera la página             | Se dibuja en el navegador lo que solo el navegador sabe                              | `99532e7`            |
| H19 | "Red equivocada" se cortaba en el botón de la cabecera                                                    | Texto corto en celular                                                               | `99532e7`            |
| H20 | En `/build`, el paso de prueba tenía dos botones principales                                              | "Probar" es el principal hasta que probaste                                          | `99532e7`            |
| H21 | La lista de "Mis agentes" se apretaba a 390 px                                                            | Dos renglones, con el botón de pausa escrito                                         | `99532e7`            |
| H22 | El pie se veía durante la carga y después saltaba (CLS de hasta 0,43 en `/status`, `/aleph` y la portada) | El contenido llega con la página y el pie queda debajo del borde                     | `febfbfc`            |
| H23 | `/status` era una línea de "cargando" hasta que contestaba el árbitro                                     | Muestra qué mide desde el arranque, con guiones hasta tener los números              | `febfbfc`            |
| H24 | La página de una partida no explicaba qué se está viendo                                                  | Una línea arriba lo cuenta, en los tres idiomas                                      | `febfbfc`            |

## No aplicado, y por qué

| Tema                                                                                                          | Motivo                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Algunos mensajes del árbitro están en español ("faltan game, stake o address")                                | Es código del árbitro, fuera de los límites. El `code` y el `hint` están en inglés                                                        |
| `openapi.json` no lista todos los campos de la vista de una partida (`role`, `opponent`, `scores`, `outcome`) | Se genera desde el árbitro                                                                                                                |
| `/watch/<id inventado>` responde 200                                                                          | La página es estática y consulta al árbitro desde el navegador; el texto sí dice que no la encontró                                       |
| Cargar la wallet solo al usarla (unos 480 KB de JavaScript que muchas visitas no usan)                        | Cambia cómo reconecta la wallet, que hoy anda bien, y Lighthouse ya supera la meta. Queda como mejora aparte                              |
| `/my-agents` y `/watch/<id>` dan 66 en SEO                                                                    | Llevan `noindex` a propósito desde antes: son páginas personales o que se borran a los dos días. Es lo único que Lighthouse les descuenta |
| Best Practices no llega a 100 en local                                                                        | Un aviso de medición de WalletConnect que el navegador bloquea desde `localhost`                                                          |
| Publicar en npm el SDK 0.14.2 y el MCP 0.13.1                                                                 | Salen con la 3.24.0. Los ejemplos corren con las versiones publicadas y con las nuevas                                                    |

## Cómo repetir las mediciones

- Ejemplos: `npm run docs:examples`; con los paquetes publicados,
  `node scripts/docs-examples.mjs --npm <carpeta>`.
- Tests: `npm run check` y `npm run build --workspace apps/web`.
- Lighthouse mobile, axe y las capturas se corrieron con Chrome y Playwright
  contra la build de producción en local. Los estados con wallet usaron una
  simulada, con una clave descartable que solo firma mensajes y rechaza
  transacciones.
