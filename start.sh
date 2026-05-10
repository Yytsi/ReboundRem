#!/usr/bin/env bash
# Launches all three services: local SD server, backend API, frontend dev server.
# Run ./setup.sh once before using this.

set -u

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"
LOCAL_SERVER_DIR="$ROOT_DIR/local_server"

# ─── Prerequisites ───────────────────────────────────────────────────

if [[ ! -d "$BACKEND_DIR/.venv" || ! -d "$LOCAL_SERVER_DIR/.venv" || ! -d "$FRONTEND_DIR/node_modules" ]]; then
  echo "Setup not complete. Run ./setup.sh first."
  exit 1
fi

if [[ ! -f "$BACKEND_DIR/.env" ]]; then
  echo "Missing backend/.env. Run ./setup.sh and edit backend/.env to set LLM_API_KEY."
  exit 1
fi

if [[ ! -f "$ROOT_DIR/.env" ]]; then
  echo "Missing root .env (declares ports). Copy .env.example to .env and edit if needed:"
  echo "  cp .env.example .env"
  exit 1
fi

# ─── Topology (root .env) ────────────────────────────────────────────
# Strict: every required var must be set in root .env. No fallbacks here.

# shellcheck disable=SC1091
set -a
. "$ROOT_DIR/.env"
set +a

require_var() {
  local name="$1"
  if [[ -z "${!name:-}" ]]; then
    echo "Missing required env var '$name' in $ROOT_DIR/.env (see .env.example)."
    exit 1
  fi
}

require_var LOCAL_SERVER_PORT
require_var BACKEND_PORT
require_var FRONTEND_PORT

# Cross-service URLs — derived from ports, injected into subprocesses.
LOCAL_SERVER_URL="http://localhost:$LOCAL_SERVER_PORT"
BACKEND_URL="http://localhost:$BACKEND_PORT"

# ─── Pre-flight port checks ──────────────────────────────────────────
# Fail loud on conflict with actionable instructions. No auto-fallback —
# auto-bumping a port silently breaks the cross-service URL contract.

check_port_free() {
  local port="$1"
  local label="$2"
  local var_name="$3"

  local holders
  holders="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null || true)"
  if [[ -n "$holders" ]]; then
    echo "✗ Port $port ($label) is already in use:"
    while read -r pid; do
      [[ -z "$pid" ]] && continue
      local info
      info="$(ps -p "$pid" -o pid=,comm=,args= 2>/dev/null || true)"
      echo "    $info"
    done <<< "$holders"
    echo
    echo "  Options:"
    # shellcheck disable=SC2001
    local pids_inline
    pids_inline="$(echo "$holders" | tr '\n' ' ' | sed 's/ *$//')"
    echo "    1. Stop the process(es):  kill $pids_inline"
    echo "    2. Use a different port for this run:  $var_name=<other> ./start.sh"
    echo "    3. Permanently change it:  edit .env and set $var_name=<other>"
    return 1
  fi
  return 0
}

conflicts=0
check_port_free "$LOCAL_SERVER_PORT" "LOCAL_SERVER_PORT" "LOCAL_SERVER_PORT" || conflicts=1
check_port_free "$BACKEND_PORT"      "BACKEND_PORT"      "BACKEND_PORT"      || conflicts=1
check_port_free "$FRONTEND_PORT"     "FRONTEND_PORT"     "FRONTEND_PORT"     || conflicts=1

if [[ "$conflicts" -ne 0 ]]; then
  echo
  echo "Aborting — resolve port conflicts above and re-run ./start.sh."
  exit 1
fi

# ─── Launch ──────────────────────────────────────────────────────────

LOCAL_SERVER_PID=""
BACKEND_PID=""
FRONTEND_PID=""

cleanup() {
  local exit_code=$?
  trap - INT TERM EXIT

  echo
  echo "Stopping dev servers..."

  for pid in "$LOCAL_SERVER_PID" "$BACKEND_PID" "$FRONTEND_PID"; do
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
    fi
  done

  for pid in "$LOCAL_SERVER_PID" "$BACKEND_PID" "$FRONTEND_PID"; do
    if [[ -n "$pid" ]]; then
      wait "$pid" 2>/dev/null || true
    fi
  done

  echo "All servers stopped."
  exit "$exit_code"
}

trap cleanup INT TERM EXIT

echo "Starting local SD server on $LOCAL_SERVER_URL ..."
(
  cd "$LOCAL_SERVER_DIR" || exit 1
  PYTORCH_MPS_HIGH_WATERMARK_RATIO=0.0 \
    ./.venv/bin/python -m uvicorn server:app \
      --host 0.0.0.0 --port "$LOCAL_SERVER_PORT"
) &
LOCAL_SERVER_PID=$!

echo "Starting backend on $BACKEND_URL ..."
(
  cd "$BACKEND_DIR" || exit 1
  GPU_SERVER_URL="$LOCAL_SERVER_URL" \
    ./.venv/bin/python -m uvicorn main:app \
      --reload --port "$BACKEND_PORT"
) &
BACKEND_PID=$!

echo "Starting frontend on http://localhost:$FRONTEND_PORT ..."
(
  cd "$FRONTEND_DIR" || exit 1
  VITE_BACKEND_URL="$BACKEND_URL" \
    npm run dev -- --port "$FRONTEND_PORT" --strictPort
) &
FRONTEND_PID=$!

echo
echo "Local SD server PID: $LOCAL_SERVER_PID"
echo "Backend PID:         $BACKEND_PID"
echo "Frontend PID:        $FRONTEND_PID"
echo "Press Ctrl+C to stop all."

while true; do
  if ! kill -0 "$LOCAL_SERVER_PID" 2>/dev/null; then
    echo "Local SD server exited."
    break
  fi
  if ! kill -0 "$BACKEND_PID" 2>/dev/null; then
    echo "Backend exited."
    break
  fi
  if ! kill -0 "$FRONTEND_PID" 2>/dev/null; then
    echo "Frontend exited."
    break
  fi
  sleep 1
done

exit 0
