#!/usr/bin/env bash
# Ensayo del deploy a MAINNET (W7 de docs/MAINNET.md) en una copia local de
# Base mainnet (anvil --fork-url, en un bloque fijo), con el USDC real de Circle:
#   1. DeployMainnet.s.sol se niega fuera de Base (8453) y con una "Safe" que no
#      es un contrato.
#   2. En la copia de Base despliega con el USDC real, la comisión fija y las
#      mesas, y deja la Safe como dueña PENDIENTE (Ownable2Step).
#   3. `deploy-mainnet.ts verificar` relee el contrato: el código es el
#      compilado, los parámetros, las mesas y el dominio EIP-712; la Safe todavía
#      no aceptó.
#   4. La Safe acepta, y verificar dice que la dueña es la Safe.
#   5. verificar falla con otro árbitro esperado y contra otro contrato.
#   6. `deploy-mainnet.ts chequeos` lee bien la red, el USDC, la Safe y el saldo.
#   7. Se juega de verdad sobre ese contrato: el árbitro (CHAIN_ID=8453) y
#      agentes del SDK con `paid1v1` en la red 8453 depositan, juegan, cobran,
#      empatan, y un ganador bloqueado por el USDC de Circle cobra después
#      (apps/server/src/sdk-1v1-onchain-e2e.ts).
# Lo único que no se ensaya es MetaMask: acá firma una clave de prueba (la firma
# con MetaMask se ensaya en Base Sepolia con prueba-metamask-sepolia.sh).
#
# Con --aleph ensaya lo mismo para EscrowAleph (C10): su script
# (DeployMainnetAleph.s.sol), su mesa de 2 USDC y, en el paso 7, salas de Aleph
# jugadas y cobradas sobre ese contrato (apps/server/src/aleph-onchain-e2e.ts).
# Usa otro puerto, así que los dos ensayos pueden correr a la vez.
#
# Requiere Foundry y `npm ci`. Uso: bash packages/contracts/check-mainnet-deploy.sh [--aleph]
# (BASE_RPC_URL cambia el nodo de Base del que se copia; por defecto, el público).
set -euo pipefail
export PATH="$HOME/.foundry/bin:$PATH"
cd "$(dirname "$0")"
ROOT="$(cd ../.. && pwd)"
TSX="$ROOT/node_modules/.bin/tsx"

case "${1:-}" in
  "") CONTRACT=Escrow1v1 SCRIPT=DeployMainnet PORT=8547 ;;
  --aleph) CONTRACT=EscrowAleph SCRIPT=DeployMainnetAleph PORT=8548 ;;
  *) echo "❌ no conozco \"$1\": la única opción es --aleph"; exit 1 ;;
esac
# El instalador del contrato que se ensaya.
installer() {
  if [ "$CONTRACT" = EscrowAleph ]; then
    "$TSX" deploy-mainnet.ts --aleph "$@"
  else
    "$TSX" deploy-mainnet.ts "$@"
  fi
}

RPC="http://127.0.0.1:$PORT"
TMP=$(mktemp -d)
# Solo este anvil, en su propio puerto: no mata los de otros.
anvil --fork-url "${BASE_RPC_URL:-https://mainnet.base.org}" --fork-block-number 51972000 \
  --port "$PORT" >"$TMP/anvil.log" 2>&1 &
ANVIL_PID=$!
cleanup() {
  kill "$ANVIL_PID" 2>/dev/null || true
  rm -rf "$TMP"
}
trap cleanup EXIT
for _ in $(seq 1 60); do
  cast chain-id --rpc-url "$RPC" >/dev/null 2>&1 && break
  sleep 1
done

fail() {
  echo "❌ $1"
  [ -n "${2:-}" ] && echo "$2"
  exit 1
}
expect() { echo "$1" | grep -q -E "$2" || fail "falta en la salida: $2" "$1"; }

# Cuentas NUEVAS, derivadas de un rótulo: las de siempre de anvil tienen código
# en Base real (una delegación EIP-7702), y el árbitro no puede ser una cuenta
# así. El bloque es fijo, así que estas siguen vacías para siempre.
key() { cast keccak "arcade1v1/check-mainnet-deploy/$1"; }
addr() { cast wallet address --private-key "$1"; }
DEPLOYER_KEY=$(key deployer)
DEPLOYER=$(addr "$DEPLOYER_KEY")
SAFE_OWNER_KEY=$(key safe-owner)
SAFE_OWNER=$(addr "$SAFE_OWNER_KEY")
ARBITER_KEY=$(key arbiter)
ARBITER=$(addr "$ARBITER_KEY")
PLATFORM=$(addr "$(key platform)")
for a in "$DEPLOYER" "$SAFE_OWNER"; do
  cast rpc anvil_setBalance "$a" 0x56BC75E2D63100000 --rpc-url "$RPC" >/dev/null # 100 ETH
done

# Quien firma tiene la "smart account" de MetaMask (la delegación EIP-7702 a su
# contrato, el mismo en Base): MetaMask la prende sola si paga el gas de algo, y el
# deploy tiene que andar igual.
cast rpc anvil_setCode "$DEPLOYER" 0xef010063c0c19a282a1b52b07dd5a65b58948a07dae32b \
  --rpc-url "$RPC" >/dev/null

# La "Safe": test/MockSafe.sol, con un dueño.
SAFE=$(forge create test/MockSafe.sol:MockSafe --rpc-url "$RPC" --private-key "$SAFE_OWNER_KEY" \
  --broadcast --constructor-args "[$SAFE_OWNER]" 1 | grep "Deployed to:" | awk '{print $3}')
[ -n "$SAFE" ] || fail "no se desplegó la Safe de prueba"

export ARBITER_ADDRESS="$ARBITER" PLATFORM_WALLET="$PLATFORM" SAFE_ADDRESS="$SAFE"
export DEPLOYER_ADDRESS="$DEPLOYER" BASE_MAINNET_RPC_URL="$RPC"
# Sin clave de Basescan: el ensayo no pregunta por un contrato que solo existe acá.
unset ETHERSCAN_API_KEY
# El registro del deploy de prueba va aparte: no pisa el de un deploy real.
export FOUNDRY_BROADCAST="$TMP/broadcast"

# La build de este commit, como iría al archivo de builds aprobadas: en el log de CI
# queda la de las librerías exactas, para comparar con una local.
installer hash

echo "--- 1) El script se niega fuera de Base y con una Safe que no es un contrato ---"
OUT=$(forge script "script/$SCRIPT.s.sol:$SCRIPT" --sender "$DEPLOYER" 2>&1 || true)
expect "$OUT" "no es Base mainnet"
echo "✓ fuera de Base (red 31337): se niega"
OUT=$(SAFE_ADDRESS="$SAFE_OWNER" forge script "script/$SCRIPT.s.sol:$SCRIPT" \
  --rpc-url "$RPC" --sender "$DEPLOYER" 2>&1 || true)
expect "$OUT" "SAFE_ADDRESS no es un contrato"
echo "✓ con una cuenta común como Safe: se niega"
if [ "$CONTRACT" = EscrowAleph ]; then
  # Una wallet de comisión que no podría cobrar: el script lo dice con el nombre
  # de la variable, antes de que lo rechace el constructor.
  OUT=$(PLATFORM_WALLET=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913 forge script \
    "script/$SCRIPT.s.sol:$SCRIPT" --rpc-url "$RPC" --sender "$DEPLOYER" 2>&1 || true)
  expect "$OUT" "PLATFORM_WALLET es el USDC"
  echo "✓ con la comisión yendo al contrato del USDC: se niega"
fi

echo "--- 2) Deploy en la copia de Base (firma una clave de prueba, no MetaMask) ---"
forge script "script/$SCRIPT.s.sol:$SCRIPT" --rpc-url "$RPC" \
  --private-key "$DEPLOYER_KEY" --sender "$DEPLOYER" --broadcast >"$TMP/deploy.log" 2>&1 ||
  fail "el deploy falló" "$(cat "$TMP/deploy.log")"
# Todo en una transacción: una llamada suelta la puede mandar MetaMask por su
# intermediario y dejar el deploy a medias (script/Instaladores.sol).
NONCE=$(cast nonce "$DEPLOYER" --rpc-url "$RPC")
[ "$NONCE" = 1 ] || fail "el deploy mandó $NONCE transacciones: tiene que ser una sola"
echo "✓ desplegado, en una sola transacción"

echo "--- 3) verificar: todo coincide y la Safe todavía no aceptó ---"
OUT=$(installer verificar 2>&1) || fail "verificar falló" "$OUT"
for id in codigo red usdc arbitro plataforma comision mesas dominio; do
  expect "$OUT" "✓ \[$id\]"
done
expect "$OUT" "⏳ \[duenio\].*el dueño es el instalador"
ESCROW=$(echo "$OUT" | sed -n "s/^$CONTRACT: //p")
[ -n "$ESCROW" ] || fail "verificar no dijo la dirección" "$OUT"
echo "$OUT"

echo "--- 4) La Safe acepta: verificar dice que la dueña es la Safe ---"
cast send "$SAFE" "exec(address,bytes)" "$ESCROW" "$(cast calldata 'acceptOwnership()')" \
  --private-key "$SAFE_OWNER_KEY" --rpc-url "$RPC" >/dev/null
OUT=$(installer verificar "$ESCROW" 2>&1) || fail "verificar falló" "$OUT"
expect "$OUT" "✓ \[duenio\]"
echo "✓ dueña: la Safe"

echo "--- 5) verificar falla con otro árbitro esperado y contra otro contrato ---"
if OUT=$(ARBITER_ADDRESS="$PLATFORM" installer verificar "$ESCROW" 2>&1); then
  fail "verificar aceptó otro árbitro" "$OUT"
fi
expect "$OUT" "✗ \[arbitro\]"
echo "✓ otro árbitro: falla"
if OUT=$(installer verificar 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913 2>&1); then
  fail "verificar aceptó el contrato del USDC" "$OUT"
fi
expect "$OUT" "✗ \[codigo\]"
echo "✓ otro contrato (el USDC): falla"

echo "--- 6) chequeos lee la red, el USDC, la Safe y el saldo ---"
OUT=$(installer chequeos 2>&1 || true)
echo "$OUT"
for id in instalador red usdc safe saldo cuentas; do
  expect "$OUT" "✓ \[$id\]"
done
echo "✓ chequeos de la cadena en orden"
if [ "$CONTRACT" = EscrowAleph ] && grep -q '"aprobada": null' build-aprobada-aleph.json; then
  expect "$OUT" "✗ \[build\] no hay build aprobada"
  echo "✓ sin build aprobada, el instalador se niega"
fi

echo "--- 7) Partidas de plata sobre ese contrato: árbitro y agentes en la red 8453 ---"
# La copia arranca en un bloque fijo del pasado; el árbitro firma los plazos con
# la hora real y el contrato los topea contra la hora de la cadena ("deadlines
# too far"). En Base las dos coinciden: acá se adelanta la copia a hoy.
cast rpc evm_setNextBlockTimestamp "$(date +%s)" --rpc-url "$RPC" >/dev/null
cast rpc evm_mine --rpc-url "$RPC" >/dev/null
# El árbitro paga el gas de settle y de los reembolsos.
cast rpc anvil_setBalance "$ARBITER" 0x56BC75E2D63100000 --rpc-url "$RPC" >/dev/null
if [ "$CONTRACT" = EscrowAleph ]; then
  CHAIN_ID=8453 ALEPH_ESCROW_ADDRESS="$ESCROW" ARBITER_PRIVATE_KEY="$ARBITER_KEY" RPC_URL="$RPC" \
    ALEPH_STAKES=0,2 ALEPH_MAX_SEATS=4 ALEPH_FUNDING_MS=120000 ALEPH_HOUSE_ENABLED=false \
    "$TSX" "$ROOT/apps/server/src/aleph-onchain-e2e.ts" ||
    fail "las salas de plata en la copia de Base fallaron"
  echo ""
  echo "DEPLOY DE EscrowAleph A MAINNET ENSAYADO ✅ (copia de Base, USDC real, Safe como dueña, relectura, salas de agentes)"
  exit 0
fi
CHAIN_ID=8453 ESCROW_ADDRESS="$ESCROW" ARBITER_PRIVATE_KEY="$ARBITER_KEY" RPC_URL="$RPC" \
  "$TSX" "$ROOT/apps/server/src/sdk-1v1-onchain-e2e.ts" ||
  fail "las partidas de plata en la copia de Base fallaron"

echo ""
echo "DEPLOY A MAINNET ENSAYADO ✅ (copia de Base, USDC real, Safe como dueña, relectura, partidas de agentes)"
