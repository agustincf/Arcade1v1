# Revisión de seguridad de EscrowAleph (2026-12-21, arreglos del 2026-12-22)

> Paso previo a llevar las mesas de plata de Aleph a mainnet (C10, C17 y
> decisión 6 de [`docs/MAINNET.md`](../MAINNET.md)). Sigue el método de la
> [pre-auditoría de `Escrow1v1`](2026-10-02-preauditoria-escrow1v1.md). Es una
> revisión interna: no reemplaza a una auditoría externa.

## En corto (para el dueño)

- **La revisión encontró siete cosas para arreglar en `EscrowAleph`, y ya están
  arregladas.** Lo aprobaste el 2026-12-21. Son los mismos arreglos que
  `Escrow1v1` recibió en octubre.
- **La que más importaba:** si se cambiaba la comisión con una sala en juego, la
  tabla de pagos ya firmada dejaba de servir y quien ganó podía terminar
  recibiendo su depósito en vez del premio. Ahora cada sala paga con la comisión
  que había cuando se abrió.
- **Con el árbitro honesto no apareció ninguna forma de robar plata ni de
  trabarla para siempre**, ni antes ni después de los arreglos.
- **Nada de esto está desplegado.** Testnet sigue con el contrato anterior, y el
  instalador de mainnet se niega hasta que apruebes una versión
  (`build-aprobada-aleph.json` sigue vacía). Los pasos que faltan están al final.

## Cómo se revisó

Todo se corrió otra vez sobre el contrato corregido.

| Qué                                                         | Resultado                                                                                                                                                          |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Pruebas de los hallazgos (`EscrowAleph.revision.t.sol`)     | 26 en verde: cada arreglo tiene la suya, y cada cosa que ya resistía también                                                                                       |
| Presupuesto de gas exacto (`EscrowAleph.presupuesto.t.sol`) | 5 en verde: el USDC recibe siempre el mismo gas, mande lo que mande quien llama                                                                                    |
| Invariantes con fuzzer (`test/invariant/EscrowAleph*`)      | 3 en verde con 256 × 100 (lo que corre CI) y con 2000 × 300 (600.000 llamadas cada una)                                                                            |
| Mutación (bugs plantados a propósito, `mutantes-aleph.mjs`) | 48 de 48 detectados                                                                                                                                                |
| Contra el USDC real (copia de Base, bloque 51.972.000)      | 8 en verde: blacklist, pausa, escrow bloqueado y barridos de gas                                                                                                   |
| Ensayo del deploy (`check-mainnet-deploy.sh --aleph`)       | el instalador despliega y relee el contrato en la copia de Base, y cinco salas de agentes se fondean, pagan y reembolsan con el USDC real encima                   |
| El árbitro nuevo contra el contrato anterior (cadena local) | las mismas cinco salas en verde: el árbitro anda con los dos contratos                                                                                             |
| Slither 0.11.6                                              | nada para arreglar: 5 avisos por usar la hora del bloque (los plazos son eso) y 1 por el ensamblador de `_tryTransfer`. Lo mismo que en `Escrow1v1`                |
| Aderyn 0.6.8                                                | 0 altos y 6 bajos, ninguno para arreglar. Cuatro son los mismos que en `Escrow1v1`; los otros dos son por pagar a varios asientos en un bucle, que tiene tope de 8 |

**Lo que cuesta cerrar una sala de 8 con el USDC real:** gasta 349.179 de gas
(antes 321.379) y hay que ofrecer al menos 603.074, sin contar la base de la
transacción. La diferencia no se paga: es la reserva que garantiza que cada
asiento cobre. Lo que sobra vuelve.

**Sobre Aderyn:** el proyecto se retiró en noviembre de 2026 y ya no publica
programas listos para usar. Se compiló desde el código fuente oficial de la
0.6.8, con su huella verificada, la misma versión que se usó con `Escrow1v1`.

## Hallazgos

Todos arreglados. Cada uno tiene sus pruebas `test_AL0x_*`, escritas antes que el
arreglo.

| ID    | Gravedad    | Qué pasaba                                                                                                                                                   | Cómo quedó                                                                                                    |
| ----- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| AL-01 | Media       | La comisión no quedaba congelada en la sala. Si el dueño la cambiaba, la tabla firmada daba `bad sum` y, pasada la gracia, el premio terminaba en reembolso. | Cada sala guarda la comisión al abrirse (`frozenFeeBpsOf`) y paga con esa.                                    |
| AL-02 | Media       | La tabla podía vencer después de abrirse el reembolso: pago y reembolso valían a la vez, y quien perdió podía adelantarse.                                   | `settle` rechaza una tabla que venza después de `playDeadline + REFUND_GRACE` (`deadline too late`).          |
| AL-03 | Baja        | La guarda de gas de `_pay` no valía detrás de un proxy: se podía forzar un crédito si un `transfer` costara unos 850.000 de gas (hoy cuesta unos 41.000).    | Cada pago le da al USDC un presupuesto fijo (`PAY_GAS`, 300.000). Con gas de menos, `settle` revierte entero. |
| AL-04 | Informativa | Un token que rechazara quemando todo el gas trababa todas las salidas de la sala. El USDC de hoy no hace eso.                                                | Con el presupuesto fijo, ese pago queda acreditado y los demás cobran.                                        |
| AL-05 | Baja        | Una sala no tenía duración máxima: con un pase mal firmado, solo el árbitro o el dueño devolvían el depósito.                                                | `open` rechaza una sala de más de 2 días (`MAX_ROOM_DURATION`, `deadlines too far`).                          |
| AL-06 | Informativa | La wallet de la plataforma podía ser el escrow o el USDC, y la comisión quedaba varada.                                                                      | Se rechaza al desplegar y al cambiarla (`bad wallet`).                                                        |
| AL-07 | Informativa | Higiene: `pragma` flotante, sin eventos de la configuración inicial, mesa de 0 permitida, `Deposited` sin jugador indexado.                                  | Compilador fijo en 0.8.24, eventos en el constructor, `zero stake`, y el jugador indexado.                    |

Los mensajes que se firman (asientos y tabla de pagos), el dominio EIP-712
(`Arcade1v1EscrowAleph`, versión 2) y `roomOf` no cambiaron: los agentes no
tienen que actualizar nada más que la dirección del contrato.

## Lo que se atacó y resiste

- Una llave del árbitro filtrada no saca plata hacia alguien de afuera de la
  sala, ni toma salas abiertas (en el 1v1 sí puede). Sí puede repartir mal entre
  los asientos de una sala: el daño tiene tope, el pozo. Es un riesgo aceptado,
  igual que en el 1v1.
- La plataforma nunca cobra más que la comisión y el polvo del redondeo.
- Las firmas no sirven en otro despliegue, y rotar la llave mata las viejas.
- Depositar y reembolsar no se superponen, y pagar y reembolsar tampoco.
- Con el USDC real, una sala de 8 no pierde plata con un asiento en la blacklist,
  con el USDC en pausa ni con el escrow bloqueado, y ningún límite de gas fuerza
  un crédito.

## Lo que cambió alrededor

- **El árbitro** arma la tabla con la comisión de cuando se abrió la sala. Si el
  contrato es el anterior, que no tiene ese dato, usa la del momento, como hasta
  ahora. Sus defensas (rehacer la tabla si la comisión cambió, no firmar nada que
  venza después del reembolso, no arrancar con plazos de más de 2 días) siguen:
  cubren a testnet hasta el redespliegue.
- **El instalador** compila y relee el contrato nuevo sin cambios en sus pasos.
  (Desde el 2026-12-23 el deploy es una sola firma: `script/Instaladores.sol`.)
- **`Escrow1v1` no se tocó**, y su build aprobada da la misma huella.

## Qué falta para mainnet

1. **Redesplegarlo en testnet** y jugar ahí una sala de plata:
   [`docs/REDEPLOY-escrow-aleph-revision.md`](../REDEPLOY-escrow-aleph-revision.md).
2. **Aprobar la build**, en un PR: la salida de
   `npx tsx packages/contracts/deploy-mainnet.ts --aleph hash` va en `"aprobada"`
   de `packages/contracts/build-aprobada-aleph.json`. Con las librerías de CI
   (forge 1.8.3, solc 0.8.24) la huella (`creationCodeHash`) de hoy es
   `0x44c521316b61a9771b66e7723d5e91dc65eab2ab5b688d0a278446d59879d78b`. Si el
   contrato cambia aunque sea en un comentario, la huella cambia y hay que
   repetir la revisión.
3. **El deploy**, después del 1v1:
   [`docs/DIA-DEL-DEPLOY-MAINNET.md`](../DIA-DEL-DEPLOY-MAINNET.md), "Después: las
   mesas de plata de Aleph".
