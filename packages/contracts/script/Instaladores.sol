// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Escrow1v1} from "../src/Escrow1v1.sol";
import {EscrowAleph} from "../src/EscrowAleph.sol";

/**
 * Instaladores: el deploy a mainnet entero en UNA transacción. El constructor
 * crea el escrow, habilita sus mesas y le deja el traspaso a la Safe. O queda
 * todo hecho, o no queda nada.
 *
 * Por qué no van las transacciones sueltas desde la cuenta que firma: en el
 * ensayo del 2026-12-23 MetaMask ofreció pagar el gas de cada llamada ("Paid by
 * MetaMask") y, al aceptarlo, la mandó por un intermediario y convirtió la
 * cuenta en smart account (EIP-7702). El nonce no avanzó como forge esperaba y
 * el deploy quedó a medias. La creación de un contrato no se puede delegar así:
 * siempre sale de la cuenta.
 *
 * El instalador es el dueño del escrow hasta que la Safe acepta
 * (Ownable2Step), pero no tiene ninguna función que lo use: nadie puede cambiar
 * nada en ese rato, tampoco la cuenta que firmó. Si la Safe estuviera mal, el
 * escrow no sirve y se despliega otro (todavía no tiene plata de nadie).
 *
 * El escrow es el aprobado, byte por byte: `deploy-mainnet.ts` comprueba que el
 * instalador lleve adentro exactamente esa build antes de pedir la firma.
 */
contract Instalador1v1 {
    Escrow1v1 public immutable escrow;

    constructor(address usdc, address arbiter, address platform, uint16 feeBps, address safe) {
        Escrow1v1 e = new Escrow1v1(usdc, arbiter, platform, feeBps, address(this));
        // Mesas del producto: 1, 2, 5 y 10 USDC (6 decimales).
        e.setAllowedStake(1_000_000, true);
        e.setAllowedStake(2_000_000, true);
        e.setAllowedStake(5_000_000, true);
        e.setAllowedStake(10_000_000, true);
        // Paso 1 de 2: la Safe queda como dueña pendiente. El paso 2 lo firma la
        // Safe (acceptOwnership).
        e.transferOwnership(safe);
        escrow = e;
    }
}

/// @notice El mismo instalador para EscrowAleph, con su única mesa.
contract InstaladorAleph {
    EscrowAleph public immutable escrow;

    constructor(address usdc, address arbiter, address platform, uint16 feeBps, address safe) {
        EscrowAleph e = new EscrowAleph(usdc, arbiter, platform, feeBps, address(this));
        // La mesa de plata de Aleph: 2 USDC por asiento (6 decimales).
        e.setAllowedStake(2_000_000, true);
        e.transferOwnership(safe);
        escrow = e;
    }
}
