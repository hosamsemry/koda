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
  "$BACKEND_DIR/.venv/bin/pip" install -r "$BACKEND_DIR/requirements-dev.txt"
fi

(cd "$BACKEND_DIR" && .venv/bin/python manage.py migrate --noinput)

if [[ ! -d "$FRONTEND_DIR/node_modules" ]]; then
  (cd "$FRONTEND_DIR" && npm install)
fi

trap 'kill 0' EXIT

(cd "$BACKEND_DIR" && .venv/bin/python manage.py runserver 127.0.0.1:8000) &
(cd "$BACKEND_DIR" && .venv/bin/celery -A config worker --loglevel=info --concurrency=4) &
(cd "$BACKEND_DIR" && .venv/bin/celery -A config beat --loglevel=info) &
(cd "$FRONTEND_DIR" && npm run dev) &

echo "Getman running -> UI: http://localhost:5173 | API: http://127.0.0.1:8000/api/v1/health/"
wait
