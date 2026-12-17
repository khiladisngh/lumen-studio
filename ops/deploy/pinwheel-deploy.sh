#!/usr/bin/env bash
set -euo pipefail

# Atomic release rollout for Pinwheel Docker Compose with automatic rollback on failed /readyz.
if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <image-tag-or-sha> [compose-dir]" >&2
  exit 2
fi

TARGET_TAG="$1"
COMPOSE_DIR="${2:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
IMAGE_REPO="ghcr.io/khiladisngh/lumen-studio-api"
READY_URL="${LUMEN_READY_URL:-http://127.0.0.1:8795/readyz}"

cd "$COMPOSE_DIR"

PREV_IMAGE="$(docker compose ps -q studio-api | xargs -r docker inspect --format '{{.Config.Image}}' || true)"
export LUMEN_STUDIO_IMAGE="${IMAGE_REPO}:${TARGET_TAG}"

echo "[deploy] Pulling ${LUMEN_STUDIO_IMAGE}..."
docker compose pull studio-api

echo "[deploy] Running Alembic migrations..."
docker compose run --rm studio-api alembic upgrade head

echo "[deploy] Recreating studio-api..."
docker compose up -d --remove-orphans studio-api

rollback() {
  if [[ -n "${PREV_IMAGE:-}" ]]; then
    echo "[deploy] Rolling back to ${PREV_IMAGE}..." >&2
    export LUMEN_STUDIO_IMAGE="$PREV_IMAGE"
    docker compose up -d --no-build studio-api || true
  fi
}

echo "[deploy] Polling ${READY_URL} (max 15s)..."
for _ in $(seq 1 15); do
  if curl -fsS "$READY_URL" >/dev/null 2>&1; then
    echo "[deploy] studio-api healthy on ${LUMEN_STUDIO_IMAGE}"
    exit 0
  fi
  sleep 1
done

echo "[deploy] ERROR: readiness check failed within 15s" >&2
rollback
exit 1
