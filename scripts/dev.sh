#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND_DIR="$REPO_ROOT/backend"
FRONTEND_DIR="$REPO_ROOT/frontend"

if [[ ! -f "$REPO_ROOT/.env" ]]; then
  cp "$REPO_ROOT/.env.example" "$REPO_ROOT/.env"
fi

read_dotenv_var() {
  local key="$1" env_file="$REPO_ROOT/.env"
  [[ -f "$env_file" ]] || return 1
  local line raw_val="" found=1
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    line="${line#"${line%%[![:space:]]*}"}"
    [[ -z "$line" || "$line" == \#* ]] && continue
    if [[ "$line" == export\ * || "$line" == export$'\t'* ]]; then
      line="${line#export}"
      line="${line#"${line%%[![:space:]]*}"}"
    fi
    if [[ "$line" == "${key}"=* || "$line" =~ ^${key}[[:space:]]*= ]]; then
      raw_val="${line#*=}"
      raw_val="${raw_val#"${raw_val%%[![:space:]]*}"}"
      if [[ "$raw_val" == \"*\" && ${#raw_val} -ge 2 ]]; then
        raw_val="${raw_val:1:${#raw_val}-2}"
      elif [[ "$raw_val" == \'*\' && ${#raw_val} -ge 2 ]]; then
        raw_val="${raw_val:1:${#raw_val}-2}"
      else
        raw_val="${raw_val%%[[:space:]]#*}"
        raw_val="${raw_val%"${raw_val##*[![:space:]]}"}"
      fi
      found=0
    fi
  done < "$env_file"
  if [[ $found -eq 0 ]]; then
    printf '%s' "$raw_val"
    return 0
  fi
  return 1
}

get_env_or_dotenv() {
  local key="$1" default_val="${2:-}"
  if [[ -n "${!key:-}" ]]; then
    printf '%s' "${!key}"
    return 0
  fi
  local val
  if val="$(read_dotenv_var "$key")" && [[ -n "$val" ]]; then
    printf '%s' "$val"
    return 0
  fi
  printf '%s' "$default_val"
}

port_open() {
  python3 - "$1" "$2" <<'PY' 2>/dev/null
import socket, sys
s = socket.socket()
s.settimeout(0.25)
try:
    s.connect((sys.argv[1], int(sys.argv[2])))
    sys.exit(0)
except OSError:
    sys.exit(1)
finally:
    s.close()
PY
}

EFFECTIVE_USE_REDIS="$(get_env_or_dotenv "USE_REDIS" "auto")"
PG_PORT="$(get_env_or_dotenv "POSTGRES_PORT" "5432")"
RD_PORT="$(get_env_or_dotenv "REDIS_PORT" "6379")"

# Start Docker infra only when requested, Docker is available, and ports aren't already bound.
if [[ "${SKIP_DOCKER_INFRA:-false}" != "true" ]] && command -v docker >/dev/null 2>&1; then
  SERVICES_TO_START=()
  if ! port_open 127.0.0.1 "$PG_PORT"; then
    SERVICES_TO_START+=(postgres)
  fi
  if [[ "$EFFECTIVE_USE_REDIS" != "false" ]] && ! port_open 127.0.0.1 "$RD_PORT"; then
    SERVICES_TO_START+=(redis)
  fi
  if [[ ${#SERVICES_TO_START[@]} -gt 0 ]]; then
    docker compose -f "$REPO_ROOT/docker-compose.infra.yml" up -d --wait "${SERVICES_TO_START[@]}" \
      || echo "[Koda] Docker infra unavailable; continuing in standalone mode (SQLite + in-process scheduler)."
  fi
fi

hash_files() {
  if command -v sha256sum >/dev/null 2>&1; then
    cat "$@" | sha256sum | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    cat "$@" | shasum -a 256 | awk '{print $1}'
  else
    python3 - "$@" <<'PY'
import hashlib, sys
h = hashlib.sha256()
for path in sys.argv[1:]:
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
print(h.hexdigest())
PY
  fi
}

if [[ ! -x "$BACKEND_DIR/.venv/bin/python" ]]; then
  if command -v uv >/dev/null 2>&1; then
    uv venv "$BACKEND_DIR/.venv"
  else
    python3 -m venv "$BACKEND_DIR/.venv"
  fi
fi

REQ_HASH="$(hash_files "$BACKEND_DIR/requirements.txt" "$BACKEND_DIR/requirements-dev.txt")"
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

LOCK_HASH="$(hash_files "$FRONTEND_DIR/package-lock.json")"
LOCK_STAMP="$FRONTEND_DIR/node_modules/.lock.sha256"
if [[ ! -d "$FRONTEND_DIR/node_modules" ]] || [[ ! -f "$LOCK_STAMP" ]] || [[ "$(cat "$LOCK_STAMP")" != "$LOCK_HASH" ]]; then
  (cd "$FRONTEND_DIR" && npm install)
  echo "$LOCK_HASH" > "$LOCK_STAMP"
fi

PIDS=()
kill_tree() {
  local pid="$1"
  local child
  for child in $(pgrep -P "$pid" 2>/dev/null || true); do
    kill_tree "$child"
  done
  kill "$pid" 2>/dev/null || true
}
cleanup() {
  for pid in "${PIDS[@]:-}"; do
    [[ -n "$pid" ]] && kill_tree "$pid"
  done
  wait 2>/dev/null || true
}
trap cleanup INT TERM EXIT

(cd "$BACKEND_DIR" && .venv/bin/python manage.py runserver 127.0.0.1:8000) & PIDS+=($!)

if [[ "$EFFECTIVE_USE_REDIS" != "false" ]] && port_open 127.0.0.1 "$RD_PORT" && [[ -x "$BACKEND_DIR/.venv/bin/celery" ]]; then
  (cd "$BACKEND_DIR" && .venv/bin/celery -A config worker --loglevel=info --concurrency=4) & PIDS+=($!)
  (cd "$BACKEND_DIR" && .venv/bin/celery -A config beat --loglevel=info) & PIDS+=($!)
else
  echo "[Koda] Redis not detected — running with built-in in-process scheduler & local cache."
fi

(cd "$FRONTEND_DIR" && npm run dev) & PIDS+=($!)

echo "Koda running -> UI: http://127.0.0.1:5173 | API: http://127.0.0.1:8000/api/v1/health/"
if (( BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1) )); then
  wait -n "${PIDS[@]}"
elif (( BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 3) )); then
  wait -n
else
  wait "${PIDS[@]}"
fi
