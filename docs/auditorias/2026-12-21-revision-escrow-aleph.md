# Revisión de seguridad de EscrowAleph (2026-12-21)

> Paso previo a llevar las mesas de plata de Aleph a mainnet (C10 y decisión 6
> de [`docs/MAINNET.md`](../MAINNET.md)). Sigue el método de la
> [pre-auditoría de `Escrow1v1`](2026-10-02-preauditoria-escrow1v1.md). Es una
> revisión interna: no reemplaza a una auditoría externa.

## En corto (para el dueño)

- **Con el árbitro honesto y la configuración quieta, no apareció ninguna forma
  de robar plata ni de trabarla para siempre.** Se probó con salas al azar, con
  el USDC real de Circle en una copia de Base y con un atacante simulado.
- **A `EscrowAleph` le faltan los arreglos que `Escrow1v1` recibió en octubre.**
  El que más importa: si se cambia la comisión mientras hay una sala en juego,
  la tabla de pagos ya firmada deja de servir. Si nadie firma otra a tiempo,
  quien ganó recibe su depósito y no el premio.
- **Recomendación: llevarle esos arreglos al contrato antes de mainnet.** Hoy
  es barato, porque todavía no está ahí; después habría que desplegar otro.
- **No se tocó el contrato: lo decide el dueño.** Mientras tanto el instalador
  se niega a desplegarlo (`build-aprobada-aleph.json` está vacía), y el árbitro
  cubre desde su lado lo que se puede cubrir.

## Cómo se revisó

| Qué                                                         | Resultado                                                                                                                                             |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pruebas de los hallazgos (`EscrowAleph.revision.t.sol`)     | 17 en verde: cada hallazgo se demuestra, y cada cosa que resiste también                                                                              |
| Invariantes con fuzzer (`test/invariant/EscrowAleph*`)      | 3 en verde con 256 × 100 (lo que corre CI) y con 2000 × 300 (600.000 llamadas cada una)                                                               |
| Mutación (bugs plantados a propósito, `mutantes-aleph.mjs`) | 33 de 33 detectados                                                                                                                                   |
| Contra el USDC real (copia de Base, bloque 51.972.000)      | 8 en verde: blacklist, pausa, escrow bloqueado, barridos de gas; cerrar una sala de 8 pide 321.379 de gas, sin contar la base de la transacción       |
| Ensayo del deploy (`check-mainnet-deploy.sh --aleph`)       | el instalador despliega y relee el contrato en la copia de Base, y cinco salas de agentes se fondean, pagan y reembolsan con el USDC real encima      |
| Slither y Aderyn                                            | **no se corrieron**: no están instalados en la máquina donde se hizo la revisión. A `Escrow1v1` sí se le corrieron. Conviene hacerlo antes de aprobar |

## Hallazgos

Las pruebas `test_Hallazgo_*` muestran lo que el contrato hace hoy.

| ID    | Gravedad    | Qué                                                                                                                                                                | Arreglo en `Escrow1v1`                    | Qué lo cubre hoy, sin cambiar el contrato                                                                                                                        |
| ----- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AL-01 | Media       | La comisión no queda congelada en la sala. Si el dueño la cambia (suba o baje), la tabla firmada da `bad sum` y, pasada la gracia, el premio termina en reembolso. | `frozenFeeBps`                            | En parte, el árbitro: si la comisión cambió, rehace la tabla y firma otra; y no abre mesas con una comisión que no es la suya. La comisión nueva se cobra igual. |
| AL-02 | Media       | La tabla puede vencer después de abrirse el reembolso. Si el árbitro firma tarde, pago y reembolso valen a la vez y quien perdió puede adelantarse.                | `deadline <= playDeadline + REFUND_GRACE` | El árbitro: ninguna tabla que firma vence después de abrirse el reembolso. Si ya no llega a pagar, devuelve los depósitos.                                       |
| AL-03 | Baja hoy    | La guarda de gas de `_pay` no vale detrás de un proxy. Se puede forzar un crédito si un `transfer` cuesta unos 850.000 de gas; hoy cuesta unos 41.000.             | `PAY_GAS` fijo                            | Nada. Un crédito forzado no se pierde: se cobra con `withdraw()`. El vigía avisa si Circle cambia el USDC.                                                       |
| AL-04 | Informativa | Un token que rechaza quemando todo el gas, sin proxy, traba todas las salidas de la sala. El USDC de hoy no hace eso.                                              | `PAY_GAS` fijo                            | Nada; el mismo aviso del vigía.                                                                                                                                  |
| AL-05 | Baja        | Una sala no tiene duración máxima: con un pase mal firmado, solo el árbitro o el dueño devuelven el depósito.                                                      | `MAX_MATCH_DURATION`                      | El árbitro no arranca si fondeo más juego pasan de 2 días, ni si el plazo no alcanza para una sala entera.                                                       |
| AL-06 | Informativa | La wallet de la plataforma puede ser el escrow o el USDC: la comisión queda varada. No toca la plata de los jugadores.                                             | `bad wallet`                              | El instalador lo rechaza antes de firmar y en la relectura. Un cambio posterior (`setPlatformWallet`) no lo controla nadie.                                      |
| AL-07 | Informativa | Higiene: `pragma` flotante, sin eventos de configuración inicial, mesa de 0 permitida, `Deposited` sin jugador indexado.                                           | cambio 6 de la pre-auditoría              | Nada: no afecta a la plata.                                                                                                                                      |

Lo que cubre el árbitro depende de que el árbitro ande. Un contrato con los
arreglos vale también con el árbitro caído, y con una configuración equivocada.

## Lo que se atacó y resiste

- Una llave del árbitro filtrada no saca plata hacia alguien de afuera de la
  sala, ni toma salas abiertas (en el 1v1 sí puede). Sí puede repartir mal entre
  los asientos de una sala: el daño tiene tope, el pozo.
- La plataforma nunca cobra más que la comisión y el polvo del redondeo.
- Las firmas no sirven en otro despliegue, y rotar la llave mata las viejas.
- Depositar y reembolsar no se superponen.
- Con el USDC real, una sala de 8 no pierde plata con un asiento en la blacklist,
  con el USDC en pausa ni con el escrow bloqueado, y ningún límite de gas fuerza
  un crédito.

## Si se aprueba cambiar el contrato

- Los cambios son los de `Escrow1v1`: comisión congelada al abrir (AL-01), tope al
  vencimiento (AL-02), `PAY_GAS` fijo (AL-03 y AL-04), duración máxima (AL-05) y
  wallet válida (AL-06), más la higiene (AL-07).
- `settle` está cerca del límite de stack del compilador. No se probó si los
  arreglos entran sin reordenarla. Prender `via_ir` no es salida: cambia también
  el bytecode de `Escrow1v1`, que ya está aprobado.
- El árbitro pasa a leer la comisión congelada de la sala (hoy lee `feeBps()`).
- Se repite todo lo de la tabla de arriba, más Slither y Aderyn, y se redespliega
  en testnet antes de mainnet.

## Si se aprueba tal como está

La build de hoy, con las librerías de CI (forge 1.8.3, solc 0.8.24), tiene esta
huella (`creationCodeHash`):
`0xa0b1e8aa0adc90a44e0260b91ac0b5f528fa1347480c7e37f96cc4d9044d7646`. Para
aprobarla, la salida de `deploy-mainnet.ts --aleph hash` va en `"aprobada"` de
`packages/contracts/build-aprobada-aleph.json`, en un PR. Y una regla de
operación: **no cambiar la comisión con salas de plata abiertas** (`paidOpen` de
`aleph` en `/health` tiene que estar en 0).
