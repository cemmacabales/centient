#!/usr/bin/env bash
# Deploy a fresh campaign escrow (contracts/escrow) to Stellar testnet (#247).
#
#   scripts/escrow/deploy.sh                 build, upload, deploy, verify, print the IDs
#   scripts/escrow/deploy.sh --verify <C…>   only verify an existing deployment
#
# Re-runnable: every full run deploys a NEW contract (a fresh deployment is how a
# fix ships, ADR-0014). Re-uploading the same wasm is harmless; it keeps its hash.
# The USDC Stellar Asset Contract is looked up, and deployed only if it doesn't
# exist yet (on testnet it already does).
#
# Settings, from the environment:
#   ESCROW_ADMIN           the 2-of-3 payout account (G…). Falls back to
#                          STELLAR_PLATFORM_ACCOUNT. Required.
#   ESCROW_PAYOUT          where released tranches go. Defaults to ESCROW_ADMIN.
#   STELLAR_USDC_ISSUER    USDC issuer. Defaults to Circle's testnet issuer.
#   STELLAR_USDC_CODE      defaults to USDC.
#   ESCROW_DEPLOYER        stellar-cli identity that pays for the deploy.
#                          Defaults to centient-escrow-deployer (made and funded
#                          by friendbot if missing).
#
# Testnet only (D-7). The deployer must not be a signer on the payout account:
# the script reads the account's signers from Horizon and refuses if it is.
set -euo pipefail

NETWORK=testnet
HORIZON=https://horizon-testnet.stellar.org
CIRCLE_TESTNET_USDC=GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CONTRACTS="$ROOT/contracts"
WASM="$CONTRACTS/target/wasm32v1-none/release/centient_escrow.wasm"

die() { echo "deploy.sh: $*" >&2; exit 1; }
step() { echo "==> $*" >&2; }

for tool in stellar jq curl shasum; do
  command -v "$tool" >/dev/null || die "$tool is not installed (see contracts/README.md)"
done

# stellar-cli reads STELLAR_NETWORK / STELLAR_RPC_URL from the environment too.
# Pin the network here so an app .env pointing elsewhere can't redirect a deploy.
export STELLAR_NETWORK="$NETWORK"
unset STELLAR_NETWORK_PASSPHRASE

DEPLOYER="${ESCROW_DEPLOYER:-centient-escrow-deployer}"
ADMIN="${ESCROW_ADMIN:-${STELLAR_PLATFORM_ACCOUNT:-}}"
PAYOUT="${ESCROW_PAYOUT:-$ADMIN}"
USDC_ISSUER="${STELLAR_USDC_ISSUER:-$CIRCLE_TESTNET_USDC}"
USDC_CODE="${STELLAR_USDC_CODE:-USDC}"

is_account() { [[ "$1" =~ ^G[A-Z2-7]{55}$ ]]; }
is_contract() { [[ "$1" =~ ^C[A-Z2-7]{55}$ ]]; }

# --- verify -------------------------------------------------------------------

# verify <contract-id>: config matches the settings and there is no upgrade path.
verify() {
  local id="$1" config fns
  step "verify $id"
  config="$(stellar contract invoke --id "$id" --source-account "$DEPLOYER" --network "$NETWORK" \
    --send=no -- config 2>/dev/null)" || die "config() failed on $id"
  [[ "$(jq -r .admin <<<"$config")" == "$ADMIN" ]] || die "admin is $(jq -r .admin <<<"$config"), expected $ADMIN"
  [[ "$(jq -r .payout <<<"$config")" == "$PAYOUT" ]] || die "payout is $(jq -r .payout <<<"$config"), expected $PAYOUT"
  [[ "$(jq -r .token <<<"$config")" == "$SAC" ]] || die "token is $(jq -r .token <<<"$config"), expected the USDC SAC $SAC"

  fns="$(stellar contract info interface --id "$id" --network "$NETWORK" --output json 2>/dev/null \
    | jq -r '.[] | .function_v0.name // empty' | sort | tr '\n' ' ')"
  [[ -n "$fns" ]] || die "could not read the contract interface"
  if grep -qiE '(^| )(upgrade|set_admin|transfer_ownership)[a-z_]*( |$)' <<<"$fns"; then
    die "the contract exposes an upgrade or admin-change function: $fns"
  fi
  echo "    admin  $ADMIN" >&2
  echo "    payout $PAYOUT" >&2
  echo "    token  $SAC (USDC SAC)" >&2
  echo "    entry points: $fns" >&2
}

# --- settings -----------------------------------------------------------------

is_account "$ADMIN" || die "set ESCROW_ADMIN (or STELLAR_PLATFORM_ACCOUNT) to the payout account (G…)"
is_account "$PAYOUT" || die "ESCROW_PAYOUT is not an account (G…)"
is_account "$USDC_ISSUER" || die "STELLAR_USDC_ISSUER is not an account (G…)"

if ! stellar keys address "$DEPLOYER" >/dev/null 2>&1; then
  step "create testnet deployer identity $DEPLOYER (friendbot)"
  stellar keys generate "$DEPLOYER" --network "$NETWORK" --fund >/dev/null
fi
DEPLOYER_ADDRESS="$(stellar keys address "$DEPLOYER")"

# A payout signer must never deploy (ADR-0014, key custody).
signers="$(curl -fsS "$HORIZON/accounts/$ADMIN" | jq -r '.signers[].key')" \
  || die "could not read $ADMIN from Horizon"
if grep -qx "$DEPLOYER_ADDRESS" <<<"$signers"; then
  die "deployer $DEPLOYER_ADDRESS is a signer on the payout account; use a fresh testnet key"
fi

step "USDC SAC for $USDC_CODE:$USDC_ISSUER"
SAC="$(stellar contract id asset --asset "$USDC_CODE:$USDC_ISSUER" --network "$NETWORK")"
is_contract "$SAC" || die "unexpected SAC id: $SAC"
if ! stellar contract invoke --id "$SAC" --source-account "$DEPLOYER" --network "$NETWORK" \
  --send=no -- decimals >/dev/null 2>&1; then
  step "SAC not deployed yet, deploying it"
  stellar contract asset deploy --asset "$USDC_CODE:$USDC_ISSUER" \
    --source-account "$DEPLOYER" --network "$NETWORK" >/dev/null
fi
echo "    $SAC" >&2

if [[ "${1:-}" == "--verify" ]]; then
  is_contract "${2:-}" || die "usage: deploy.sh --verify <CONTRACT_ID>"
  verify "$2"
  echo "ok" >&2
  exit 0
fi
[[ $# -eq 0 ]] || die "usage: deploy.sh [--verify <CONTRACT_ID>]"

# --- build, upload, deploy ----------------------------------------------------

step "build (stellar contract build --locked)"
(cd "$CONTRACTS" && stellar contract build --locked --package centient-escrow >/dev/null)
WASM_HASH="$(shasum -a 256 "$WASM" | cut -d' ' -f1)"
echo "    wasm sha256 $WASM_HASH" >&2

step "upload wasm"
uploaded="$(stellar contract upload --wasm "$WASM" --source-account "$DEPLOYER" --network "$NETWORK")"
[[ "$uploaded" == "$WASM_HASH" ]] || die "uploaded hash $uploaded differs from the local build $WASM_HASH"

step "deploy with admin, token and payout"
CONTRACT_ID="$(stellar contract deploy --wasm-hash "$WASM_HASH" --source-account "$DEPLOYER" \
  --network "$NETWORK" -- --admin "$ADMIN" --token "$SAC" --payout "$PAYOUT")"
is_contract "$CONTRACT_ID" || die "unexpected contract id: $CONTRACT_ID"

verify "$CONTRACT_ID"

cat <<EOF

Deployed a fresh campaign escrow on $NETWORK.
  contract   $CONTRACT_ID
  wasm hash  $WASM_HASH
  deployer   $DEPLOYER_ADDRESS
  explorer   https://stellar.expert/explorer/$NETWORK/contract/$CONTRACT_ID

To use it, set on the environment (see docs/escrow-runbook.md):
  ESCROW_CONTRACT_ID=$CONTRACT_ID
and add a row to the runbook's Deployments table.
EOF
# The last line on stdout is the bare contract ID, for scripts.
echo "$CONTRACT_ID"
