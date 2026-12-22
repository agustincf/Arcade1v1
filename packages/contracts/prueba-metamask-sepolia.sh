#!/usr/bin/env bash
# Prueba de la FIRMA con MetaMask en Base Sepolia (testnet, sin plata real),
# antes del deploy a mainnet. Manda las mismas 6 transacciones que el deploy
# real (crear un Escrow1v1 de prueba, las 4 mesas, el dueño pendiente), firmadas
# igual: forge abre una página en el navegador, conectás MetaMask y firmás una
# por vez. No usa claves en disco ni .env.
#
# Requisitos: Foundry 1.8.3, `npm ci` en la raíz, y la cuenta de MetaMask con
# un poco de ETH de Base Sepolia (de un faucet) y SIN "smart account".
#
# Uso:  bash packages/contracts/prueba-metamask-sepolia.sh 0xTuCuentaDeMetaMask
set -euo pipefail
cd "$(dirname "$0")"
exec ../../node_modules/.bin/tsx deploy-mainnet.ts prueba-metamask "${1:-}"
