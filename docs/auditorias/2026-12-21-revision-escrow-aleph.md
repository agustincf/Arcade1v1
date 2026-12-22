# Revisión de seguridad de EscrowAleph (2026-12-21)

> **EN CURSO.** Los hallazgos de abajo están demostrados con pruebas. Faltan las
> pruebas de mutación, los analizadores automáticos (Slither y Aderyn no están
> instalados en la máquina donde se hizo) y la pasada profunda del fuzzer.

## En corto (para el dueño)

- **Con el árbitro honesto y la configuración quieta, no apareció ninguna forma
  de robar plata ni de trabarla para siempre.** Se probó con salas al azar, con
  el USDC real de Circle en una copia de Base y con un atacante simulado.
- **A `EscrowAleph` le faltan los arreglos que `Escrow1v1` recibió en octubre.**
  El más importante: si se cambia la comisión mientras hay una sala en juego,
  esa sala ya no se puede pagar y quien ganó recibe su depósito, no el premio.
- **Recomendación:** llevarle a `EscrowAleph` esos mismos arreglos antes de
  mainnet. Hoy es barato, porque el contrato todavía no está ahí. **No se tocó
  el contrato: lo decide el dueño.**

## Hallazgos

Cada uno tiene su prueba en `packages/contracts/test/EscrowAleph.revision.t.sol`
(`test_Hallazgo_*`: muestran lo que el contrato hace hoy).

| ID    | Gravedad    | Qué                                                                                                                                                                | Arreglo en `Escrow1v1`                    |
| ----- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| AL-01 | Media       | La comisión no queda congelada en la sala. Si el dueño la cambia (suba o baje), la tabla firmada da `bad sum` y, pasada la gracia, el premio termina en reembolso. | `frozenFeeBps`                            |
| AL-02 | Media       | La tabla puede vencer después de abrirse el reembolso. Si el árbitro firma tarde, pago y reembolso valen a la vez y quien perdió puede adelantarse.                | `deadline <= playDeadline + REFUND_GRACE` |
| AL-03 | Baja hoy    | La guarda de gas de `_pay` no vale detrás de un proxy. Se puede forzar un crédito si un `transfer` cuesta unos 850.000 de gas; hoy cuesta unos 41.000.             | `PAY_GAS` fijo                            |
| AL-04 | Informativa | Un token que rechaza quemando todo el gas, sin proxy, traba todas las salidas de la sala. El USDC de hoy no hace eso.                                              | `PAY_GAS` fijo                            |
| AL-05 | Baja        | Una sala no tiene duración máxima: con un pase mal firmado, solo el árbitro o el dueño devuelven el depósito.                                                      | `MAX_MATCH_DURATION`                      |
| AL-06 | Informativa | La wallet de la plataforma puede ser el escrow o el USDC: la comisión queda varada. No toca la plata de los jugadores.                                             | `bad wallet`                              |
| AL-07 | Informativa | Higiene: `pragma` flotante, sin eventos de configuración inicial, mesa de 0 permitida, `Deposited` sin jugador indexado.                                           | cambio 6 de la pre-auditoría              |

AL-01, AL-02, AL-05 y AL-06 se pueden acotar sin tocar el contrato (chequeos del
árbitro y del instalador), pero eso todavía no está hecho.

Al congelar la comisión hay que cambiar también el árbitro, que hoy lee la
comisión global (`feeBps()`). Y `settle` está cerca del límite de stack del
compilador: no se probó si los arreglos entran sin reordenarla.

## Lo que se atacó y resiste

- Una llave del árbitro filtrada no saca plata hacia alguien de afuera de la
  sala, ni toma salas abiertas (en el 1v1 sí puede). Sí puede repartir mal entre
  los asientos de una sala: el daño tiene tope, el pozo.
- La plataforma nunca cobra más que la comisión y el polvo del redondeo.
- Las firmas no sirven en otro despliegue, y rotar la llave mata las viejas.
- Depositar y reembolsar no se superponen.
- Con el USDC real (bloque 51.972.000, sala de 8): blacklist, pausa y escrow
  bloqueado no pierden plata; ningún límite de gas fuerza un crédito. Cerrar una
  sala de 8 pide 321.379 de gas, sin contar la base de la transacción.
