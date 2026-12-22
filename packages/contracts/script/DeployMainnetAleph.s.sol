// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {EscrowAleph} from "../src/EscrowAleph.sol";

/**
 * Despliegue de EscrowAleph a Base MAINNET — DINERO REAL. No se corre a mano:
 * lo corre `deploy-base-mainnet-aleph.sh` (deploy-mainnet.ts --aleph), con los
 * mismos chequeos y la misma relectura que el del 1v1. Es el gemelo de
 * DeployMainnet.s.sol: misma red, mismo USDC, misma comision y mismo traspaso a
 * la Safe; cambian el contrato y la mesa (una sola, de 2 USDC). Un test ata
 * estas constantes a las del verificador (test/deploy-mainnet-aleph.test.ts).
 *
 * Por entorno, lo mismo que el 1v1: ARBITER_ADDRESS, PLATFORM_WALLET y
 * SAFE_ADDRESS. Firma MetaMask (`--browser --sender`).
 */
contract DeployMainnetAleph is Script {
    uint256 internal constant BASE_CHAIN_ID = 8453;
    address internal constant USDC_BASE = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    uint16 internal constant FEE_BPS = 1500;

    function run() external {
        require(block.chainid == BASE_CHAIN_ID, "no es Base mainnet (8453)");
        require(USDC_BASE.code.length > 0, "no hay USDC en esta red");

        address arbiter = vm.envAddress("ARBITER_ADDRESS");
        address platform = vm.envAddress("PLATFORM_WALLET");
        address safe = vm.envAddress("SAFE_ADDRESS");
        // Quien firma (`--sender`, la cuenta de MetaMask) es la dueña mientras habilita la mesa.
        address deployer = msg.sender;
        require(deployer != DEFAULT_SENDER, "falta --sender (la cuenta de MetaMask que firma)");
        require(arbiter != address(0) && platform != address(0), "arbiter/platform requeridos");
        // La comision ahi no se recupera. El constructor tambien lo rechaza
        // ("bad wallet"); aca el mensaje nombra la variable a corregir.
        require(platform != USDC_BASE, "PLATFORM_WALLET es el USDC");
        require(safe.code.length > 0, "SAFE_ADDRESS no es un contrato (tiene que ser la Safe)");

        vm.startBroadcast(deployer);

        EscrowAleph escrow = new EscrowAleph(USDC_BASE, arbiter, platform, FEE_BPS, deployer);

        // La mesa de plata de Aleph: 2 USDC por asiento (6 decimales).
        escrow.setAllowedStake(2_000_000, true);

        // Paso 1 de 2: la Safe queda como dueña pendiente. El paso 2 lo firma la
        // Safe (acceptOwnership); hasta entonces la dueña sigue siendo la cuenta de MetaMask.
        escrow.transferOwnership(safe);

        vm.stopBroadcast();

        // Se chequea en la simulación, antes de mandar nada a la red.
        require(escrow.owner() == deployer && escrow.pendingOwner() == safe, "traspaso a la Safe");
        require(address(escrow.usdc()) == USDC_BASE && escrow.feeBps() == FEE_BPS, "parametros");
        require(platform != address(escrow), "PLATFORM_WALLET es el escrow");

        console2.log("EscrowAleph (MAINNET) desplegado en:", address(escrow));
        console2.log("Duena: la cuenta de MetaMask %s; pendiente: la Safe %s", deployer, safe);
    }
}
