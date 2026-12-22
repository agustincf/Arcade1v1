#!/usr/bin/env bash
# Despliegue de Escrow1v1 a Base MAINNET — DINERO REAL. Firma MetaMask (`forge --browser`); la
# dueña final es una Safe. Todo lo que hace está en deploy-mainnet.ts:
#   1. chequeos: el código es EXACTAMENTE el aprobado (build-aprobada.json), el
#      árbol está limpio y el commit en main, la red es Base con el USDC real,
#      la Safe es una Safe, la cuenta de MetaMask y el árbitro son cuentas comunes, y
#      alcanza el gas. Si algo falla, no se firma nada.
#   2. confirmación (escribir MAINNET) y deploy: el contrato, las 4 mesas y el
#      traspaso a la Safe (6 firmas en MetaMask), y la fuente a Basescan.
#   3. relectura del contrato desplegado, y los pasos que siguen (la Safe
#      acepta, el árbitro y la web apuntan al contrato).
#
# Requisitos: MetaMask en el navegador, en la red Base, con la cuenta del deploy
# (nueva, sin "smart account") y ETH real en Base; la firma ya probada en
# testnet con prueba-metamask-sepolia.sh;
# `npm ci` en la raíz, y packages/contracts/.env.mainnet con DEPLOYER_ADDRESS
# (la cuenta de MetaMask), SAFE_ADDRESS, ARBITER_ADDRESS, PLATFORM_WALLET,
# ETHERSCAN_API_KEY y BASE_MAINNET_RPC_URL (ver DEPLOY.md).
#
# Uso:  bash packages/contracts/deploy-base-mainnet.sh            # desplegar
#       bash packages/contracts/deploy-base-mainnet.sh chequeos   # solo mirar
#       bash packages/contracts/deploy-base-mainnet.sh verificar <dirección>
#       bash packages/contracts/deploy-base-mainnet.sh fuente <dirección>
#       bash packages/contracts/deploy-base-mainnet.sh hash
set -euo pipefail
cd "$(dirname "$0")"

ENV_FILE=".env.mainnet"
[ -f "$ENV_FILE" ] || { echo "❌ Falta packages/contracts/$ENV_FILE (ver DEPLOY.md)"; exit 1; }
set -a
. "./$ENV_FILE"
set +a

exec ../../node_modules/.bin/tsx deploy-mainnet.ts "${@:-desplegar}"
