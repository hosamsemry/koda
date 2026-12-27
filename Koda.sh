#!/usr/bin/env bash
# Koda — One-Click Desktop App Launcher (Linux & macOS)
# Starts Koda's backend & UI cleanly (works with PostgreSQL, MySQL, SQL Server, or zero-setup SQLite,
# and with or without Redis/Celery) and opens a frameless Chrome/Edge/Brave app window.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$REPO_ROOT/backend"
FRONTEND_DIR="$REPO_ROOT/frontend"
STATE_DIR="$REPO_ROOT/.koda"
LOG_DIR="$STATE_DIR/logs"
PROFILE_DIR="$STATE_DIR/browser-profile"

API_PORT="${KODA_API_PORT:-8000}"
UI_PORT="${KODA_UI_PORT:-5173}"
UI_URL="http://127.0.0.1:${UI_PORT}"
HEALTH_URL="http://127.0.0.1:${API_PORT}/api/v1/health/"
KEEP_RUNNING=false

for arg in "$@"; do
  case "$arg" in
    --keep-running) KEEP_RUNNING=true ;;
  esac
done

mkdir -p "$LOG_DIR" "$PROFILE_DIR"

if [[ ! -f "$REPO_ROOT/.env" && -f "$REPO_ROOT/.env.example" ]]; then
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
  local host="$1" port="$2"
  python3 - "$host" "$port" <<'PY' 2>/dev/null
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

wait_http() {
  local url="$1" timeout="${2:-25}"
  python3 - "$url" "$timeout" <<'PY' 2>/dev/null
import sys, time, urllib.request
url, timeout = sys.argv[1], float(sys.argv[2])
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
deadline = time.time() + timeout
while time.time() < deadline:
    try:
        with opener.open(url, timeout=1.5) as resp:
            if 200 <= resp.status < 500:
                sys.exit(0)
    except Exception:
        time.sleep(0.3)
sys.exit(1)
PY
}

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

# 1. Ensure Python venv & dependencies
if [[ ! -x "$BACKEND_DIR/.venv/bin/python" ]]; then
  echo "[Koda] Setting up Python virtual environment (first run)..."
  if command -v uv >/dev/null 2>&1; then
    uv venv "$BACKEND_DIR/.venv"
  else
    python3 -m venv "$BACKEND_DIR/.venv"
  fi
fi

REQ_HASH="$(hash_files "$BACKEND_DIR/requirements.txt")"
REQ_STAMP="$BACKEND_DIR/.venv/.koda-deps.sha256"
if [[ ! -f "$REQ_STAMP" ]] || [[ "$(cat "$REQ_STAMP")" != "$REQ_HASH" ]]; then
  echo "[Koda] Installing backend dependencies..."
  if [[ -x "$BACKEND_DIR/.venv/bin/pip" ]]; then
    "$BACKEND_DIR/.venv/bin/pip" install -q -r "$BACKEND_DIR/requirements.txt"
  elif command -v uv >/dev/null 2>&1; then
    uv pip install --python "$BACKEND_DIR/.venv/bin/python" -r "$BACKEND_DIR/requirements.txt"
  else
    "$BACKEND_DIR/.venv/bin/python" -m ensurepip --upgrade
    "$BACKEND_DIR/.venv/bin/pip" install -q -r "$BACKEND_DIR/requirements.txt"
  fi
  echo "$REQ_HASH" > "$REQ_STAMP"
fi

# 2. Ensure Frontend dependencies
LOCK_HASH="$(hash_files "$FRONTEND_DIR/package-lock.json")"
LOCK_STAMP="$FRONTEND_DIR/node_modules/.lock.sha256"
if [[ ! -d "$FRONTEND_DIR/node_modules" ]] || [[ ! -f "$LOCK_STAMP" ]] || [[ "$(cat "$LOCK_STAMP")" != "$LOCK_HASH" ]]; then
  echo "[Koda] Installing frontend dependencies..."
  (cd "$FRONTEND_DIR" && npm install --silent)
  echo "$LOCK_HASH" > "$LOCK_STAMP"
fi

# 3. Apply database migrations (auto-uses PostgreSQL / MySQL / SQL Server / SQLite)
(cd "$BACKEND_DIR" && .venv/bin/python manage.py migrate --noinput >> "$LOG_DIR/migrate.log" 2>&1)

STARTED_PIDS=()
kill_tree() {
  local pid="$1"
  local child
  for child in $(pgrep -P "$pid" 2>/dev/null || true); do
    kill_tree "$child"
  done
  kill "$pid" 2>/dev/null || true
}
cleanup() {
  if [[ "$KEEP_RUNNING" == "true" ]]; then
    return
  fi
  for pid in "${STARTED_PIDS[@]:-}"; do
    [[ -n "$pid" ]] && kill_tree "$pid"
  done
  wait 2>/dev/null || true
}
trap cleanup INT TERM EXIT

# Ensure Django allows the active UI port origin without clobbering .env CORS_ALLOWED_ORIGINS
EFFECTIVE_CORS="$(get_env_or_dotenv "CORS_ALLOWED_ORIGINS" "http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000,http://127.0.0.1:3000")"
for origin in "http://127.0.0.1:${UI_PORT}" "http://localhost:${UI_PORT}"; do
  if [[ ",${EFFECTIVE_CORS}," != *",${origin},"* ]]; then
    EFFECTIVE_CORS="${EFFECTIVE_CORS},${origin}"
  fi
done

# 4. Start Django API if not already listening
if ! port_open 127.0.0.1 "$API_PORT"; then
  (cd "$BACKEND_DIR" && CORS_ALLOWED_ORIGINS="$EFFECTIVE_CORS" .venv/bin/python manage.py runserver --noreload "127.0.0.1:${API_PORT}" >> "$LOG_DIR/backend.log" 2>&1) &
  STARTED_PIDS+=($!)
fi

# 5. Start Celery worker + beat ONLY if Redis is enabled and actually reachable
EFFECTIVE_USE_REDIS="$(get_env_or_dotenv "USE_REDIS" "auto")"
EFFECTIVE_REDIS_PORT="$(get_env_or_dotenv "REDIS_PORT" "6379")"
if [[ "$EFFECTIVE_USE_REDIS" != "false" ]] && port_open 127.0.0.1 "$EFFECTIVE_REDIS_PORT"; then
  if [[ -x "$BACKEND_DIR/.venv/bin/celery" ]] && ! pgrep -f "celery -A config worker" >/dev/null 2>&1; then
    (cd "$BACKEND_DIR" && .venv/bin/celery -A config worker --loglevel=warning --concurrency=2 >> "$LOG_DIR/celery-worker.log" 2>&1) &
    STARTED_PIDS+=($!)
    (cd "$BACKEND_DIR" && .venv/bin/celery -A config beat --loglevel=warning >> "$LOG_DIR/celery-beat.log" 2>&1) &
    STARTED_PIDS+=($!)
  fi
fi

# 6. Start Vite UI if not already listening
if ! port_open 127.0.0.1 "$UI_PORT"; then
  (cd "$FRONTEND_DIR" && VITE_PROXY_TARGET="http://127.0.0.1:${API_PORT}" npx vite --host 127.0.0.1 --port "$UI_PORT" --strictPort >> "$LOG_DIR/frontend.log" 2>&1) &
  STARTED_PIDS+=($!)
fi

echo "[Koda] Starting workspace..."
wait_http "$HEALTH_URL" 25 || { echo "[Koda] Backend failed to start (check $LOG_DIR/backend.log)"; exit 1; }
wait_http "$UI_URL" 25 || { echo "[Koda] Frontend failed to start (check $LOG_DIR/frontend.log)"; exit 1; }

# 7. Launch frameless desktop app window (Chrome / Chromium / Brave / Edge)
find_browser() {
  local candidates=(
    google-chrome
    google-chrome-stable
    chromium
    chromium-browser
    brave-browser
    microsoft-edge
    microsoft-edge-stable
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
    "/Applications/Chromium.app/Contents/MacOS/Chromium"
  )
  for bin in "${candidates[@]}"; do
    if command -v "$bin" >/dev/null 2>&1; then
      command -v "$bin"
      return 0
    elif [[ -x "$bin" ]]; then
      echo "$bin"
      return 0
    fi
  done
  return 1
}

if BROWSER_BIN="$(find_browser)"; then
  echo "[Koda] Opening desktop window ($UI_URL)"
  "$BROWSER_BIN" \
    --app="$UI_URL" \
    --user-data-dir="$PROFILE_DIR" \
    --class=Koda \
    --window-size=1440,900 \
    --no-first-run \
    --no-default-browser-check \
    >> "$LOG_DIR/browser.log" 2>&1
else
  echo "[Koda] Chromium browser not found; opening default browser ($UI_URL)"
  KEEP_RUNNING=true
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$UI_URL" >/dev/null 2>&1 || true
  elif command -v open >/dev/null 2>&1; then
    open "$UI_URL" >/dev/null 2>&1 || true
  fi
fi
