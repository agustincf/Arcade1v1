// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {Escrow1v1} from "../src/Escrow1v1.sol";
import {Instalador1v1} from "./Instaladores.sol";

/**
 * Despliegue a Base MAINNET — DINERO REAL. No se corre a mano: lo corre
 * `deploy-base-mainnet.sh` (deploy-mainnet.ts), que antes chequea que el
 * código sea exactamente el aprobado, la red, la Safe y el saldo, y después
 * relee el contrato desplegado y verifica la fuente en Basescan.
 *
 * Lo que este script fija, sin variables que se puedan equivocar:
 *  - La red: Base mainnet (8453). En cualquier otra, se niega.
 *  - El USDC real de Circle en Base. Nunca un token de prueba.
 *  - La comisión: 15%, la que muestra la web (`PLATFORM_FEE` en
 *    apps/web/app/lib/config.ts). Un test las ata, con las mesas
 *    (packages/contracts/test/deploy-mainnet.test.ts).
 *  - Las mesas: 1, 2, 5 y 10 USDC (las habilita el instalador).
 *
 * Es UNA sola transacción: crear `Instalador1v1`, que adentro crea el escrow,
 * habilita las mesas y deja a la Safe como dueña pendiente. Por qué, en
 * Instaladores.sol.
 *
 * Lo que viene por entorno: ARBITER_ADDRESS (la llave del árbitro, resguardada),
 * PLATFORM_WALLET (cobra la comisión) y SAFE_ADDRESS (la Safe multisig que
 * queda de dueña). Firma MetaMask (`--browser --sender`), y esa cuenta no manda
 * sobre el contrato en ningún momento: el dueño es el instalador, que no puede
 * hacer nada con él, hasta que la Safe llama `acceptOwnership()`.
 */
contract DeployMainnet is Script {
    uint256 internal constant BASE_CHAIN_ID = 8453;
    address internal constant USDC_BASE = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    uint16 internal constant FEE_BPS = 1500;

    function run() external {
        require(block.chainid == BASE_CHAIN_ID, "no es Base mainnet (8453)");
        require(USDC_BASE.code.length > 0, "no hay USDC en esta red");

        address arbiter = vm.envAddress("ARBITER_ADDRESS");
        address platform = vm.envAddress("PLATFORM_WALLET");
        address safe = vm.envAddress("SAFE_ADDRESS");
        address deployer = msg.sender;
        require(deployer != DEFAULT_SENDER, "falta --sender (la cuenta de MetaMask que firma)");
        require(arbiter != address(0) && platform != address(0), "arbiter/platform requeridos");
        require(safe.code.length > 0, "SAFE_ADDRESS no es un contrato (tiene que ser la Safe)");

        vm.startBroadcast(deployer);

        Instalador1v1 instalador = new Instalador1v1(USDC_BASE, arbiter, platform, FEE_BPS, safe);

        vm.stopBroadcast();

        // Se chequea en la simulación, antes de mandar nada a la red.
        Escrow1v1 escrow = instalador.escrow();
        require(escrow.owner() == address(instalador) && escrow.pendingOwner() == safe, "traspaso a la Safe");
        require(address(escrow.usdc()) == USDC_BASE && escrow.feeBps() == FEE_BPS, "parametros");

        console2.log("Escrow1v1 (MAINNET) desplegado en:", address(escrow));
        console2.log("Duena pendiente: la Safe %s; hasta que acepte, el instalador %s", safe, address(instalador));
    }
}
