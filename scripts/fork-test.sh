#!/usr/bin/env bash
# Fork integration test for the direct submitter.
#
# Starts an Anvil fork of Base Sepolia and a throwaway Postgres container,
# runs the migrate, store and fork integration tests against them, then
# stops both. Uses freshly generated keys only; nothing reaches the real
# network.
#
# Requires: anvil (Foundry), docker, Node 22.
# Env: FORK_URL (default https://sepolia.base.org), ANVIL_PORT (8546),
#      FORK_PG_PORT (55434).
set -euo pipefail

cd "$(dirname "$0")/.."

FORK_URL="${FORK_URL:-https://sepolia.base.org}"
ANVIL_PORT="${ANVIL_PORT:-8546}"
FORK_PG_PORT="${FORK_PG_PORT:-55434}"
PG_CONTAINER="tagcaster-fork-test-pg-$$"
PG_PASSWORD="fork-test-$$"
ANVIL_BIN="${ANVIL_BIN:-$(command -v anvil || echo "$HOME/.foundry/bin/anvil")}"
LOG_DIR="${LOG_DIR:-.stack/logs}"
mkdir -p "$LOG_DIR"

anvil_pid=""
cleanup() {
  if [[ -n "$anvil_pid" ]]; then kill "$anvil_pid" 2>/dev/null || true; fi
  docker stop "$PG_CONTAINER" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "[fork-test] starting anvil fork of $FORK_URL on :$ANVIL_PORT"
"$ANVIL_BIN" --fork-url "$FORK_URL" --port "$ANVIL_PORT" --silent >"$LOG_DIR/fork-test-anvil.log" 2>&1 &
anvil_pid=$!

echo "[fork-test] starting postgres container $PG_CONTAINER on :$FORK_PG_PORT"
docker run --rm -d --name "$PG_CONTAINER" \
  -e POSTGRES_USER=tagcaster -e POSTGRES_PASSWORD="$PG_PASSWORD" -e POSTGRES_DB=tagcaster \
  -p "127.0.0.1:$FORK_PG_PORT:5432" --tmpfs /var/lib/postgresql/data postgres:16-alpine >/dev/null

for _ in $(seq 1 60); do
  if curl -sf -X POST -H 'content-type: application/json' \
    --data '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' "http://127.0.0.1:$ANVIL_PORT" >/dev/null; then
    break
  fi
  sleep 1
done
for _ in $(seq 1 60); do
  if docker exec "$PG_CONTAINER" pg_isready -U tagcaster -d tagcaster >/dev/null 2>&1; then break; fi
  sleep 1
done
# pg_isready can pass during the init restart; give the final server a moment.
sleep 2

echo "[fork-test] running vitest"
TAGCASTER_FORK_TEST=1 \
  RPC_URL="http://127.0.0.1:$ANVIL_PORT" \
  DB_HOST=127.0.0.1 DB_PORT="$FORK_PG_PORT" DB_USER=tagcaster DB_PASSWORD="$PG_PASSWORD" DB_NAME=tagcaster \
  LOG_LEVEL="${LOG_LEVEL:-warn}" \
  corepack pnpm vitest run --no-file-parallelism \
    src/__tests__/migrate.integration.test.ts \
    src/submitter/__tests__/store.integration.test.ts src/submitter/__tests__/fork.integration.test.ts "$@"
