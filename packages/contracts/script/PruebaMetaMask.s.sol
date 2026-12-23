// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {Escrow1v1} from "../src/Escrow1v1.sol";
import {Instalador1v1} from "./Instaladores.sol";

/**
 * Ensayo de la FIRMA con MetaMask, en Base Sepolia (testnet, sin plata real).
 * Lo corre `prueba-metamask-sepolia.sh` (`deploy-mainnet.ts prueba-metamask`).
 *
 * Manda la misma transacción que DeployMainnet.s.sol, firmada igual (`forge
 * script --browser --sender`): crear `Instalador1v1`, que adentro crea un
 * Escrow1v1, habilita las 4 mesas y deja un dueño pendiente. Así el día del
 * deploy no hay sorpresas con MetaMask: conectar la cuenta en la página de
 * forge, firmar, y que forge lea el contrato del registro.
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
        Instalador1v1 instalador = new Instalador1v1(USDC_BASE_SEPOLIA, signer, signer, FEE_BPS, signer);
        vm.stopBroadcast();

        Escrow1v1 escrow = instalador.escrow();
        require(escrow.owner() == address(instalador) && escrow.pendingOwner() == signer, "dueno pendiente");
        console2.log("Escrow1v1 de PRUEBA (Base Sepolia) en:", address(escrow));
    }
}
