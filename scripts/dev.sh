#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND_DIR="$REPO_ROOT/backend"
FRONTEND_DIR="$REPO_ROOT/frontend"

if [[ ! -f "$REPO_ROOT/.env" ]]; then
  cp "$REPO_ROOT/.env.example" "$REPO_ROOT/.env"
fi

if [[ "${SKIP_DOCKER_INFRA:-false}" != "true" ]]; then
  docker compose -f "$REPO_ROOT/docker-compose.infra.yml" up -d --wait
fi

if [[ ! -x "$BACKEND_DIR/.venv/bin/python" ]]; then
  python3 -m venv "$BACKEND_DIR/.venv"
fi

REQ_HASH="$(cat "$BACKEND_DIR/requirements.txt" "$BACKEND_DIR/requirements-dev.txt" | sha256sum | awk '{print $1}')"
REQ_STAMP="$BACKEND_DIR/.venv/.deps.sha256"
if [[ ! -f "$REQ_STAMP" ]] || [[ "$(cat "$REQ_STAMP")" != "$REQ_HASH" ]]; then
  if [[ -x "$BACKEND_DIR/.venv/bin/pip" ]]; then
    "$BACKEND_DIR/.venv/bin/pip" install -r "$BACKEND_DIR/requirements-dev.txt"
  elif command -v uv >/dev/null 2>&1; then
    uv pip install --python "$BACKEND_DIR/.venv/bin/python" -r "$BACKEND_DIR/requirements-dev.txt"
  else
    "$BACKEND_DIR/.venv/bin/python" -m ensurepip --upgrade
    "$BACKEND_DIR/.venv/bin/pip" install -r "$BACKEND_DIR/requirements-dev.txt"
  fi
  echo "$REQ_HASH" > "$REQ_STAMP"
fi

(cd "$BACKEND_DIR" && .venv/bin/python manage.py migrate --noinput)

LOCK_HASH="$(sha256sum "$FRONTEND_DIR/package-lock.json" | awk '{print $1}')"
LOCK_STAMP="$FRONTEND_DIR/node_modules/.lock.sha256"
if [[ ! -d "$FRONTEND_DIR/node_modules" ]] || [[ ! -f "$LOCK_STAMP" ]] || [[ "$(cat "$LOCK_STAMP")" != "$LOCK_HASH" ]]; then
  (cd "$FRONTEND_DIR" && npm install)
  echo "$LOCK_HASH" > "$LOCK_STAMP"
fi

PIDS=()
cleanup() {
  for pid in "${PIDS[@]:-}"; do
    kill "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
}
trap cleanup INT TERM EXIT

(cd "$BACKEND_DIR" && .venv/bin/python manage.py runserver 127.0.0.1:8000) & PIDS+=($!)
(cd "$BACKEND_DIR" && .venv/bin/celery -A config worker --loglevel=info --concurrency=4) & PIDS+=($!)
(cd "$BACKEND_DIR" && .venv/bin/celery -A config beat --loglevel=info) & PIDS+=($!)
(cd "$FRONTEND_DIR" && npm run dev) & PIDS+=($!)

echo "Koda running -> UI: http://127.0.0.1:5173 | API: http://127.0.0.1:8000/api/v1/health/"
wait -n "${PIDS[@]}"
