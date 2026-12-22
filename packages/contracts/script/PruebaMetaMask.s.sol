// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {Escrow1v1} from "../src/Escrow1v1.sol";

/**
 * Ensayo de la FIRMA con MetaMask, en Base Sepolia (testnet, sin plata real).
 * Lo corre `prueba-metamask-sepolia.sh` (`deploy-mainnet.ts prueba-metamask`).
 *
 * Manda las mismas 6 transacciones que DeployMainnet.s.sol, en el mismo orden y
 * firmadas igual (`forge script --browser --slow --sender`): crear un
 * Escrow1v1, habilitar las 4 mesas y dejar un dueño pendiente. Así el día del
 * deploy no hay sorpresas con MetaMask: conectar la cuenta en la página de
 * forge, firmar una por vez, y que forge lea el contrato del registro.
 *
 * El contrato que deja es de prueba y no lo usa nadie: su árbitro, su comisión
 * y su dueño pendiente son la misma cuenta que firma, y usa el USDC de prueba
 * de Circle en Base Sepolia.
 */
contract PruebaMetaMask is Script {
    uint256 internal constant BASE_SEPOLIA_CHAIN_ID = 84532;
    address internal constant USDC_BASE_SEPOLIA = 0x036CbD53842c5426634e7929541eC2318f3dCF7e;
    uint16 internal constant FEE_BPS = 1500;

    function run() external {
        require(block.chainid == BASE_SEPOLIA_CHAIN_ID, "no es Base Sepolia (84532)");
        require(USDC_BASE_SEPOLIA.code.length > 0, "no hay USDC de prueba en esta red");
        address signer = msg.sender;
        require(signer != DEFAULT_SENDER, "falta --sender (la cuenta de MetaMask)");

        vm.startBroadcast(signer);
        Escrow1v1 escrow = new Escrow1v1(USDC_BASE_SEPOLIA, signer, signer, FEE_BPS, signer);
        escrow.setAllowedStake(1_000_000, true);
        escrow.setAllowedStake(2_000_000, true);
        escrow.setAllowedStake(5_000_000, true);
        escrow.setAllowedStake(10_000_000, true);
        escrow.transferOwnership(signer);
        vm.stopBroadcast();

        require(escrow.owner() == signer && escrow.pendingOwner() == signer, "dueno pendiente");
        console2.log("Escrow1v1 de PRUEBA (Base Sepolia) en:", address(escrow));
    }
}
