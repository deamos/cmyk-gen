#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_PORT="${PORT:-8080}"
FRONTEND_PORT="${FRONTEND_PORT:-5173}"

# Ensure Python virtualenv and dependencies exist
if [ ! -x "$ROOT_DIR/backend/.venv/bin/uvicorn" ]; then
  echo "[dev] Setting up backend virtualenv..."
  python3 -m venv "$ROOT_DIR/backend/.venv"
  "$ROOT_DIR/backend/.venv/bin/pip" install -r "$ROOT_DIR/backend/requirements.txt"
fi

# Ensure frontend dependencies exist
if [ ! -d "$ROOT_DIR/frontend/node_modules" ]; then
  echo "[dev] Installing frontend dependencies..."
  (cd "$ROOT_DIR/frontend" && npm install)
fi

export DATA_DIR="${DATA_DIR:-$ROOT_DIR/data}"
mkdir -p "$DATA_DIR/projects"

# Load .env if present
if [ -f "$ROOT_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT_DIR/.env"
  set +a
fi

BACKEND_PID=""
FRONTEND_PID=""

cleanup() {
  echo ""
  echo "[dev] Shutting down..."
  if [ -n "$FRONTEND_PID" ] && kill -0 "$FRONTEND_PID" 2>/dev/null; then
    kill "$FRONTEND_PID" 2>/dev/null || true
  fi
  if [ -n "$BACKEND_PID" ] && kill -0 "$BACKEND_PID" 2>/dev/null; then
    kill "$BACKEND_PID" 2>/dev/null || true
  fi
  wait 2>/dev/null || true
}
trap cleanup INT TERM EXIT

echo "[dev] Starting FastAPI backend on http://localhost:${BACKEND_PORT}"
(
  cd "$ROOT_DIR"
  exec "$ROOT_DIR/backend/.venv/bin/uvicorn" backend.app.main:app \
    --reload \
    --host 0.0.0.0 \
    --port "$BACKEND_PORT"
) &
BACKEND_PID=$!

echo "[dev] Starting Vite frontend on http://localhost:${FRONTEND_PORT}"
(
  cd "$ROOT_DIR/frontend"
  exec npm run dev -- --host 0.0.0.0 --port "$FRONTEND_PORT"
) &
FRONTEND_PID=$!

echo "[dev] Ready! Open http://localhost:${FRONTEND_PORT} (Ctrl+C to stop both servers)"
wait "$BACKEND_PID" "$FRONTEND_PID"
