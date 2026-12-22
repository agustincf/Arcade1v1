#!/usr/bin/env bash
# Despliegue de EscrowAleph (las mesas de plata de Aleph) a Base MAINNET — DINERO
# REAL. Va DESPUÉS del 1v1. Es el mismo instalador (deploy-mainnet.ts, con
# --aleph): los mismos chequeos, la misma firma con MetaMask (acá son 3 firmas:
# el contrato, la mesa de 2 USDC y el traspaso a la Safe) y la misma relectura.
#
# Mientras build-aprobada-aleph.json esté vacía, "chequeos" lo dice y
# "desplegar" se niega: no se firma nada.
#
# Usa el mismo packages/contracts/.env.mainnet que el 1v1 (deploy-base-mainnet.sh
# dice qué lleva).
#
# Uso:  bash packages/contracts/deploy-base-mainnet-aleph.sh            # desplegar
#       bash packages/contracts/deploy-base-mainnet-aleph.sh chequeos   # solo mirar
#       bash packages/contracts/deploy-base-mainnet-aleph.sh verificar <dirección>
#       bash packages/contracts/deploy-base-mainnet-aleph.sh fuente <dirección>
#       bash packages/contracts/deploy-base-mainnet-aleph.sh hash
set -euo pipefail
exec bash "$(dirname "$0")/deploy-base-mainnet.sh" --aleph "${@:-desplegar}"
