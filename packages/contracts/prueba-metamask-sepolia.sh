#!/usr/bin/env bash
# Prueba de la FIRMA con MetaMask en Base Sepolia (testnet, sin plata real),
# antes del deploy a mainnet. Manda la misma transacción que el deploy real (un
# Escrow1v1 de prueba con las 4 mesas y el dueño pendiente), firmada igual: forge
# abre una página en el navegador, conectás MetaMask y firmás una vez. No usa
# claves en disco ni .env.
#
# Requisitos: Foundry 1.8.3, `npm ci` en la raíz, la extensión de MetaMask en
# Chrome y, en esa cuenta, un poco de ETH de Base Sepolia (de un faucet).
#
# Uso:  bash packages/contracts/prueba-metamask-sepolia.sh 0xTuCuentaDeMetaMask
set -euo pipefail
cd "$(dirname "$0")"
exec ../../node_modules/.bin/tsx deploy-mainnet.ts prueba-metamask "${1:-}"
