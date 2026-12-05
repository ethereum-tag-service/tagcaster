#!/bin/bash
# Deploy Tagcaster Processor to Fly.io
# Usage: ./deploy-flyio.sh staging [--clean] [--remote] [--unset-obsolete-secrets]
#
# Staging only. fly.toml is the staging config (live: TAGCASTER_DRY_RUN = 'false').
# `production` is refused: no production config exists, and a production
# deploy needs owner approval and its own config file.
#
# This script:
# 1. Validates the secrets in the environment (never printing a value)
# 2. Reads the app's secret names and checks them before staging anything:
#    DB_* must exist; a TAGCASTER_DRY_RUN secret without
#    --unset-obsolete-secrets stops the script; other obsolete secrets warn
# 3. Stages the secrets as Fly.io secrets (values go to flyctl on stdin, not argv)
# 4. With --unset-obsolete-secrets, stages removal of secrets the processor
#    no longer reads (names only)
# 5. Builds the Docker image locally (fast) and deploys to Fly.io; fly.toml's
#    release_command (node dist/migrate-cli.js) applies migrations first
# 6. Checks the deployment
#
# Secrets read from the environment:
#   TAGCASTER_SIGNER_KEY       required: the channel's authorized signer key
#   TAGCASTER_SUBMITTER_KEY    optional: the wallet that sends applyTags; defaults
#                              to the signer key in the processor (MVP)
#   ALCHEMY_API_KEY, NEYNAR_API_KEY  required
#   TAGCASTER_CHANNEL_ADDRESS  required: fly.toml turns the listener on
#
# Options:
#   --clean                   Force clean rebuild (no Docker layer cache)
#   --remote                  Use Fly.io remote builders instead of local Docker (slower)
#   --unset-obsolete-secrets  Also stage `flyctl secrets unset` for
#                             TAGCASTER_MNEMONIC, TEMPORAL_API_KEY,
#                             TEMPORAL_NAMESPACE, TEMPORAL_SERVER_URL and
#                             TAGCASTER_DRY_RUN (a secret would override
#                             fly.toml's TAGCASTER_DRY_RUN)
#
# Without --unset-obsolete-secrets, the script refuses to stage or deploy
# anything if a TAGCASTER_DRY_RUN secret exists on the app, and warns (by name)
# about the other obsolete secrets.
#
# By default, builds run locally (--local-only) for 5-10x faster deploys.
# Use --remote only if local Docker is unavailable.
#
# Examples:
#   ./deploy-flyio.sh staging
#   ./deploy-flyio.sh staging --clean
#   ./deploy-flyio.sh staging --remote
#   ./deploy-flyio.sh staging --unset-obsolete-secrets

set -e

# Secrets earlier versions set on the app that this processor no longer reads.
# TAGCASTER_DRY_RUN is here because a secret overrides fly.toml [env].
OBSOLETE_SECRETS=(
  TAGCASTER_MNEMONIC
  TEMPORAL_API_KEY
  TEMPORAL_NAMESPACE
  TEMPORAL_SERVER_URL
  TAGCASTER_DRY_RUN
)

# Color codes for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Auto-detect Docker socket for local builds (macOS Docker Desktop)
if [[ -z "$DOCKER_HOST" ]]; then
  if [[ -S "$HOME/.docker/run/docker.sock" ]]; then
    export DOCKER_HOST="unix://$HOME/.docker/run/docker.sock"
  fi
fi

# Parse arguments
ENVIRONMENT=${1:-staging}
CLEAN_BUILD=false
REMOTE_BUILD=false
UNSET_OBSOLETE=false

# Check for flags
args=("$@")
for i in "${!args[@]}"; do
  arg="${args[$i]}"
  if [ "$arg" = "--clean" ]; then
    CLEAN_BUILD=true
  elif [ "$arg" = "--remote" ]; then
    REMOTE_BUILD=true
  elif [ "$arg" = "--unset-obsolete-secrets" ]; then
    UNSET_OBSOLETE=true
  fi
done

if [[ "$ENVIRONMENT" = "production" ]]; then
  echo -e "${RED}Error: production deploys are not supported${NC}"
  echo "fly.toml is the staging config. No production config exists."
  echo "A production deploy needs owner approval and its own config file."
  exit 1
fi

if [[ "$ENVIRONMENT" != "staging" ]]; then
  echo -e "${RED}Error: Environment must be 'staging'${NC}"
  echo "Usage: ./deploy-flyio.sh staging [--clean] [--remote] [--unset-obsolete-secrets]"
  exit 1
fi

echo -e "${BLUE}Deploying Tagcaster Processor to Fly.io (${ENVIRONMENT})${NC}"
echo ""

# Navigate to repo root
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

# Secrets come from the environment (e.g. `with-secrets <surface> -- ./scripts/deploy-flyio.sh staging`)

FLY_APP="tagcaster-processor-staging"

# Validate required environment variables
echo ""
echo -e "${BLUE}Validating configuration...${NC}"

MISSING_VARS=()

if [ -z "$ALCHEMY_API_KEY" ]; then
  MISSING_VARS+=("ALCHEMY_API_KEY")
fi

if [ -z "$TAGCASTER_SIGNER_KEY" ]; then
  MISSING_VARS+=("TAGCASTER_SIGNER_KEY")
fi

if [ -z "$NEYNAR_API_KEY" ]; then
  MISSING_VARS+=("NEYNAR_API_KEY")
fi

# fly.toml sets TAGCASTER_ENABLED=true, and the listener refuses to start without it.
if [ -z "$TAGCASTER_CHANNEL_ADDRESS" ]; then
  MISSING_VARS+=("TAGCASTER_CHANNEL_ADDRESS")
fi

if [ ${#MISSING_VARS[@]} -gt 0 ]; then
  echo -e "${RED}Error: Missing required environment variables:${NC}"
  for var in "${MISSING_VARS[@]}"; do
    echo "  - $var"
  done
  echo ""
  echo "Please set these variables in the environment."
  echo "See .env.example for reference."
  exit 1
fi

# Key format check, by variable name only: the processor rejects anything
# but a 0x-prefixed 32-byte hex key.
for var in TAGCASTER_SIGNER_KEY TAGCASTER_SUBMITTER_KEY; do
  if [ -n "${!var}" ] && ! [[ "${!var}" =~ ^0x[0-9a-fA-F]{64}$ ]]; then
    echo -e "${RED}Error: $var must be a 0x-prefixed 32-byte hex private key${NC}"
    exit 1
  fi
done

if ! [[ "$TAGCASTER_CHANNEL_ADDRESS" =~ ^0x[0-9a-fA-F]{40}$ ]]; then
  echo -e "${RED}Error: TAGCASTER_CHANNEL_ADDRESS must be a 0x-prefixed 20-byte hex address${NC}"
  exit 1
fi

echo -e "${GREEN}✓${NC} All required variables present"
echo ""

# Fingerprint a secret: first 12 hex chars of its sha256. printf is a shell
# builtin, so the value never appears in a process argv.
fingerprint() {
  printf '%s' "$1" | sha256sum | cut -c1-12
}

# Display configuration (secrets as fingerprints only)
echo -e "${BLUE}Deployment Configuration:${NC}"
echo "  Environment: $ENVIRONMENT"
echo "  Fly.io App: $FLY_APP"
echo "  Alchemy API Key: $(fingerprint "$ALCHEMY_API_KEY")... (sha256 fingerprint)"
echo "  Neynar API Key: $(fingerprint "$NEYNAR_API_KEY")... (sha256 fingerprint)"
echo "  Signer Key: $(fingerprint "$TAGCASTER_SIGNER_KEY")... (sha256 fingerprint)"
if [ -n "$TAGCASTER_SUBMITTER_KEY" ]; then
  echo "  Submitter Key: $(fingerprint "$TAGCASTER_SUBMITTER_KEY")... (sha256 fingerprint)"
else
  echo "  Submitter Key: not set (the processor uses the signer key)"
fi
echo "  Channel Address: $TAGCASTER_CHANNEL_ADDRESS"
if [ "$UNSET_OBSOLETE" = true ]; then
  echo "  Obsolete secrets to unset: ${OBSOLETE_SECRETS[*]}"
fi
echo ""

# Check if flyctl and jq are installed
if ! command -v flyctl &> /dev/null; then
  echo -e "${RED}Error: flyctl is not installed${NC}"
  echo "Install with: brew install flyctl"
  exit 1
fi
if ! command -v jq &> /dev/null; then
  echo -e "${RED}Error: jq is not installed (needed to read Fly.io secret names)${NC}"
  exit 1
fi

# Check if user is authenticated
if ! flyctl auth whoami &> /dev/null; then
  echo -e "${RED}Error: Not authenticated with Fly.io${NC}"
  echo "Run: flyctl auth login"
  exit 1
fi

# Names of the secrets already on the app. `flyctl secrets list --json` returns
# names and digests, never values. Two steps so a flyctl failure is not masked
# by jq's exit status; flyctl stderr stays visible. jq fails on any entry
# without a non-empty string name (the listing's field name changed): treating
# that as "secret absent" would skip the TAGCASTER_DRY_RUN guard below.
if ! secrets_json=$(flyctl secrets list --app "$FLY_APP" --json) ||
  ! present_names=$(jq -r '.[] | (.Name // .name) | if type == "string" and length > 0 then . else error("bad secret name") end' <<< "$secrets_json"); then
  echo -e "${RED}Error: Could not list Fly.io secret names for $FLY_APP (flyctl failed or unexpected JSON format)${NC}"
  exit 1
fi

# The app and the release_command (migrations) read the database from DB_*.
# This script does not stage them, so they must already be secrets on the app.
MISSING_DB=()
for name in DB_HOST DB_USER DB_PASSWORD DB_NAME; do
  if ! grep -qx "$name" <<< "$present_names"; then
    MISSING_DB+=("$name")
  fi
done
if [ ${#MISSING_DB[@]} -gt 0 ]; then
  echo -e "${RED}Error: Missing database secrets on $FLY_APP: ${MISSING_DB[*]}${NC}"
  echo "Set them as Fly secrets (DB_PORT too unless it is 5434). The app does not read DATABASE_URL."
  exit 1
fi
echo -e "${GREEN}✓${NC} Database secrets present on $FLY_APP (names only)"
echo ""

# Obsolete secrets present on the app (names only). Checked before anything is
# staged: a TAGCASTER_DRY_RUN secret overrides fly.toml [env], and the processor
# treats any value but "true" as live (real applyTags).
obsolete_present=()
for name in "${OBSOLETE_SECRETS[@]}"; do
  if grep -qx "$name" <<< "$present_names"; then
    obsolete_present+=("$name")
  fi
done
if [ "$UNSET_OBSOLETE" != true ]; then
  for name in "${obsolete_present[@]}"; do
    if [ "$name" = "TAGCASTER_DRY_RUN" ]; then
      echo -e "${RED}Error: $FLY_APP has a TAGCASTER_DRY_RUN secret, which overrides fly.toml's TAGCASTER_DRY_RUN${NC}"
      echo "Nothing was staged or deployed. Rerun with --unset-obsolete-secrets to remove it."
      echo "Machines already running on $FLY_APP may have dry-run overridden now. To fix them"
      echo "without deploying, run \`flyctl secrets unset TAGCASTER_DRY_RUN --app $FLY_APP\` (unstaged) or stop the machines."
      exit 1
    fi
  done
  if [ ${#obsolete_present[@]} -gt 0 ]; then
    echo -e "${YELLOW}Warning: Obsolete secrets on $FLY_APP: ${obsolete_present[*]}${NC}"
    echo "  Rerun with --unset-obsolete-secrets to remove them."
    echo ""
  fi
fi

# Set Fly.io secrets
echo -e "${BLUE}Setting Fly.io secrets...${NC}"
echo ""

# --stage prevents an automatic deployment; we deploy below with our build config.
# Values go to `flyctl secrets import` on stdin (NAME=VALUE lines written by the
# printf builtin), so no secret appears in a process argv or in this output.
# DB secrets (DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME) are not staged
# here; they must be set on the app by hand (checked above). `fly postgres
# attach` sets only DATABASE_URL, which the app does not read.
secret_lines() {
  printf 'ALCHEMY_API_KEY=%s\n' "$ALCHEMY_API_KEY"
  printf 'NEYNAR_API_KEY=%s\n' "$NEYNAR_API_KEY"
  printf 'TAGCASTER_SIGNER_KEY=%s\n' "$TAGCASTER_SIGNER_KEY"
  if [ -n "$TAGCASTER_SUBMITTER_KEY" ]; then
    printf 'TAGCASTER_SUBMITTER_KEY=%s\n' "$TAGCASTER_SUBMITTER_KEY"
  fi
  printf 'TAGCASTER_CHANNEL_ADDRESS=%s\n' "$TAGCASTER_CHANNEL_ADDRESS"
}

if ! secret_lines | flyctl secrets import --app "$FLY_APP" --stage >/dev/null; then
  echo -e "${RED}Error: Failed to set Fly.io secrets${NC}"
  exit 1
fi

# Optional, explicit: stage removal of obsolete secrets that are present
# (obsolete_present, from the listing above). Only names are passed to
# `unset` and printed; flyctl stdout is discarded, stderr stays visible.
if [ "$UNSET_OBSOLETE" = true ]; then
  if [ ${#obsolete_present[@]} -eq 0 ]; then
    echo "  Obsolete secrets: none present"
  else
    echo "  Unsetting obsolete secrets (staged): ${obsolete_present[*]}"
    if ! flyctl secrets unset "${obsolete_present[@]}" --app "$FLY_APP" --stage >/dev/null; then
      echo -e "${RED}Error: Failed to unset obsolete Fly.io secrets (names: ${obsolete_present[*]})${NC}"
      exit 1
    fi
  fi
fi

echo ""
echo -e "${GREEN}✓${NC} Secrets configured (staged)"
echo ""

# Deploy to Fly.io
echo -e "${BLUE}Building and deploying to Fly.io...${NC}"

# Build deploy command as array (safer than eval)
DEPLOY_ARGS=(
  "flyctl" "deploy"
  "--app" "$FLY_APP"
  "--config" "fly.toml"
  "--dockerfile" "Dockerfile"
)

# Default to local builds (5-10x faster due to warm Docker cache)
if [[ "$REMOTE_BUILD" == "true" ]]; then
  echo -e "${YELLOW}   Using remote builders (slower)${NC}"
else
  DEPLOY_ARGS+=("--local-only")
  echo -e "${GREEN}   Building locally (fast, cached)${NC}"
fi

# Add --no-cache only if --clean flag was passed
if [[ "$CLEAN_BUILD" == "true" ]]; then
  DEPLOY_ARGS+=("--no-cache")
  echo -e "${YELLOW}   Clean build mode - Docker cache disabled${NC}"
fi

# Execute deploy command
"${DEPLOY_ARGS[@]}"

echo ""
echo -e "${GREEN}✓${NC} Deployment complete!"
echo ""

# Check deployment status
echo -e "${BLUE}Checking deployment status...${NC}"
flyctl status --app "$FLY_APP"

# Verify the machine is actually running
machine_state=$(flyctl machines list --app "$FLY_APP" --json 2>&1 | jq -r '.[0].state' 2>/dev/null) || true
if [[ -z "$machine_state" || "$machine_state" == "null" ]]; then
  echo -e "${YELLOW}Warning: Could not determine machine state — verify manually${NC}"
  echo "  flyctl machines list --app $FLY_APP"
elif [[ "$machine_state" != "started" && "$machine_state" != "running" ]]; then
  echo ""
  echo -e "${YELLOW}Warning: Machine state is '$machine_state' (expected 'started')${NC}"
  echo "  The deploy succeeded but the app may not be healthy."
  echo "  Check logs: flyctl logs --app $FLY_APP"
fi

echo ""
echo -e "${GREEN}Deployment complete.${NC}"
echo ""
echo -e "${BLUE}Next steps:${NC}"
echo "  1. Monitor logs: flyctl logs --app $FLY_APP"
echo "  2. Check health: flyctl proxy 19093:9092 --app $FLY_APP & curl http://localhost:19093/health"
echo ""
echo -e "${BLUE}Resources:${NC}"
echo "  - Fly.io Dashboard: https://fly.io/apps/$FLY_APP"
echo "  - Logs: flyctl logs --app $FLY_APP"
echo ""
