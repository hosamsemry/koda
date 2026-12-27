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
deadline = time.time() + timeout
while time.time() < deadline:
    try:
        with urllib.request.urlopen(url, timeout=1.5) as resp:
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

# Ensure Django allows the active UI port origin even when KODA_UI_PORT is customized
EXTRA_CORS="http://127.0.0.1:${UI_PORT},http://localhost:${UI_PORT}"
if [[ -n "${CORS_ALLOWED_ORIGINS:-}" ]]; then
  EFFECTIVE_CORS="${CORS_ALLOWED_ORIGINS},${EXTRA_CORS}"
else
  EFFECTIVE_CORS="http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000,http://127.0.0.1:3000,${EXTRA_CORS}"
fi

# 4. Start Django API if not already listening
if ! port_open 127.0.0.1 "$API_PORT"; then
  (cd "$BACKEND_DIR" && CORS_ALLOWED_ORIGINS="$EFFECTIVE_CORS" .venv/bin/python manage.py runserver --noreload "127.0.0.1:${API_PORT}" >> "$LOG_DIR/backend.log" 2>&1) &
  STARTED_PIDS+=($!)
fi

# 5. Start Celery worker + beat ONLY if Redis is actually reachable
REDIS_PORT="${REDIS_PORT:-6379}"
if [[ "${USE_REDIS:-auto}" != "false" ]] && port_open 127.0.0.1 "$REDIS_PORT"; then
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
wait_http "$HEALTH_URL" 25 || echo "[Koda] Warning: backend took longer than expected (check $LOG_DIR/backend.log)"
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
