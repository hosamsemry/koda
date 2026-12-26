<div align="center">
  <img src="frontend/public/favicon.svg" alt="Koda Logo" width="64" height="64" />
  <h1>Koda</h1>
  <p><strong>Local-first API client, automated testing, monitoring, and documentation platform.</strong></p>
  <p>No login walls. No cloud lock-in. No AI bloat. Built for fast, private API workflows.</p>

  <p>
    <img src="https://img.shields.io/badge/Python-3.12+-3776AB?style=flat-square&logo=python&logoColor=white" alt="Python 3.12+" />
    <img src="https://img.shields.io/badge/Django_REST-DRF-092E20?style=flat-square&logo=django&logoColor=white" alt="Django REST Framework" />
    <img src="https://img.shields.io/badge/React-19-149ECA?style=flat-square&logo=react&logoColor=white" alt="React 19" />
    <img src="https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/PostgreSQL-16-4169E1?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL 16" />
    <img src="https://img.shields.io/badge/Redis_%2B_Celery-Async-DC382D?style=flat-square&logo=redis&logoColor=white" alt="Redis and Celery" />
  </p>

  <p>
    <a href="#features">Features</a> ·
    <a href="#quick-start">Quick Start</a> ·
    <a href="#configuration--production-hardening">Configuration</a> ·
    <a href="#api-reference">API Reference</a> ·
    <a href="docs/architecture.md">Architecture</a>
  </p>
</div>

---

## Why Koda?

- **Zero Login or Cloud Account Wall** — Launch locally and switch seamlessly across isolated workspaces without creating an account or syncing sensitive specs to a third-party cloud.
- **Localhost & LAN Native** — Test `localhost`, `127.0.0.1`, LAN IPs, and public APIs out of the box, with opt-in SSRF protection (`BLOCK_PRIVATE_IPS=true`) for hosted deployments.
- **Encrypted Secrets at Rest** — Secret variables and auth credentials are encrypted with **Fernet / MultiFernet** (supporting zero-downtime key rotation), masked in API responses, and redacted across logs, history, examples, and exports.
- **Deterministic & Script-Free** — Zero AI dependencies and zero server-side script execution; all assertions and chained variable extractors use safe, declarative rules.

---

## Features

| Area | Capabilities |
|---|---|
| **API Request Builder** | `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`; query params, headers, JSON / raw / URL-encoded / form-data bodies; No Auth, Basic, Bearer, API Key (header/query), and OAuth 2.0 (direct + Client Credentials fetch); **opt-in, collection-strict auth token detection & tab sharing**; CodeMirror 6 JSON/XML/HTML editor; **multi-language code snippets (`cURL`, `fetch`, `axios`, `Python requests`)**; resizable split-pane layout with **Dark & Light** Graphite/Emerald themes. |
| **Collections & Organization** | Multi-workspace isolation, collections, arbitrarily nested folders, duplicate/reorder/rename flows, and **Koda JSON** + **Postman Collection v2.1** import/export. |
| **Environments & Variables** | Global, collection, and environment-scoped `{{variable}}` resolution across URLs, params, headers, bodies, and auth; **live URL & variable resolution hover preview** (flags unresolved vars and keeps secrets masked); instant environment switching; encrypted & masked secret values. |
| **Request History** | Automatic execution logging with method, URL, status, latency, payload size, headers, and body; filter by method, status group, search, and date range; one-click rerun and scheduled retention pruning. |
| **Automated Test Suites** | Declarative assertions (status code, response time threshold, headers, JSONPath, body contains/regex); chained request variable extractors (JSONPath, header, regex); sequential Test Suites with stop-on-failure, step-by-step reports, and Celery Beat cron schedules. |
| **API Monitoring & Alerts** | Interval-based endpoint health checks via `django-celery-beat`, uptime & latency tracking, configurable status/latency thresholds, and in-app failure/recovery alerts with acknowledgement. |
| **Interactive API Docs** | Auto-generated collection documentation with table of contents, safe cURL snippets, and saved request/response examples; export to **Markdown**, standalone **HTML**, and **OpenAPI 3.0.3 JSON**; import **OpenAPI 3.0 / 3.1** (JSON or YAML). |
| **Workspace Analytics** | Redis-cached analytics rollups covering request volume, success/failure rates, average latency trends, method distribution, slowest endpoints, test suite pass rates, and monitor uptime via Recharts. |

---

## Tech Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 19, TypeScript, Vite, Tailwind CSS v4, Zustand, TanStack Query, CodeMirror 6, Recharts, Lucide |
| **Backend** | Python 3.12+, Django, Django REST Framework, `httpx`, Cryptography (`MultiFernet`) |
| **Database** | Auto-detects **PostgreSQL** → **MySQL** → **SQL Server** → zero-setup **SQLite** (WAL mode) |
| **Caching & Scheduling** | **Redis 7 + Celery** when running, or automatic **Local Cache + Built-In In-Process Scheduler** (zero Redis/Celery needed) |
| **Desktop & Deployment** | One-click frameless desktop launchers (`Koda.bat`, `Koda.sh`), terminal scripts (`dev.sh`, `dev.ps1`), and Docker Compose |

See [docs/architecture.md](docs/architecture.md) for the full system architecture diagram, database schema ERD, and security design.

---

## Quick Start

Choose your operating system below. Every local launch mode automatically detects PostgreSQL, MySQL, or SQL Server if running (or falls back to zero-setup **SQLite** in WAL mode), and works with or without Redis/Celery.

> **Jump to:** [Windows](#windows) · [macOS](#macos) · [Linux](#linux) · [Docker Compose (All OSes)](#docker-compose-windows--macos--linux)

---

### Windows

#### Option 1 — Standalone `Koda.exe` *(Recommended · Zero Prerequisites)*

Download **`Koda.exe`** from [GitHub Releases](https://github.com/hosamsemry/koda/releases) and double-click it — **no Python, Node.js, Docker, PostgreSQL, or Redis required**.

- Bundles the Django API, React UI, Waitress server, SQLite (WAL), and built-in scheduler into a single executable.
- Opens in a frameless Edge / Chrome / Brave desktop window and shuts down cleanly when closed.
- **First-run SmartScreen prompt:** Because `Koda.exe` is unsigned, Windows Defender SmartScreen may show *"Windows protected your PC"*. Click **More info → Run anyway**.
- **Optional checksum verification (PowerShell):**
  ```powershell
  Get-FileHash .\Koda.exe -Algorithm SHA256
  # Compare with the value in Koda.exe.sha256 from the same release
  ```
- **Data & logs:** Stored in `%LOCALAPPDATA%\Koda\` (optional `.env` overrides are supported there too).

#### Option 2 — Run from Source *(Windows)*

**Prerequisites:** [Git](https://git-scm.com/), [Python 3.12+](https://www.python.org/downloads/), and [Node.js 20+](https://nodejs.org/).

```powershell
git clone https://github.com/hosamsemry/koda.git
cd koda
```

- **One-click desktop window:** Double-click **`Koda.bat`** *(installs dependencies automatically on first run and opens a frameless desktop window; run `powershell -ExecutionPolicy Bypass -File .\scripts\create-windows-shortcut.ps1` once to add a **Koda** Desktop shortcut).*
- **Terminal dev mode:**
  ```powershell
  copy .env.example .env

  # Standalone (local Postgres/Redis if running, or zero-setup SQLite):
  powershell -ExecutionPolicy Bypass -File .\scripts\dev.ps1 -SkipDockerInfra

  # Or with Docker Desktop for PostgreSQL + Redis:
  powershell -ExecutionPolicy Bypass -File .\scripts\dev.ps1
  ```
  Open **http://localhost:5173** (API health: `http://127.0.0.1:8000/api/v1/health/`).
  *(Note: `scripts\dev.ps1` uses Celery `--pool=threads --concurrency=4` because `prefork` is Unix-only.)*

---

### macOS

#### Option 1 — Standalone `Koda.app` *(Recommended · Zero Prerequisites · Apple Silicon)*

Download **`Koda-macOS-arm64.zip`** from [GitHub Releases](https://github.com/hosamsemry/koda/releases), unzip it, and move **`Koda.app`** into `/Applications` — **no Python, Node.js, or Docker required**.

- **First-run Gatekeeper prompt:** Because `Koda.app` is unsigned, right-click **`Koda.app` → Open** (or run `xattr -dr com.apple.quarantine /Applications/Koda.app` once).
- **Optional checksum verification:** `shasum -a 256 -c Koda-macOS-arm64.zip.sha256`
- **Data & logs:** Stored in `~/Library/Application Support/Koda/`.

#### Option 2 — Run from Source *(macOS — Apple Silicon & Intel)*

**Prerequisites:** [Homebrew](https://brew.sh/) + Python 3.12+, Node.js 20+, and Git:

```bash
brew install python@3.12 node git
git clone https://github.com/hosamsemry/koda.git
cd koda
```

- **One-click desktop window:**
  ```bash
  chmod +x Koda.sh
  ./Koda.sh
  ```
  On first run this creates `backend/.venv`, installs backend & frontend dependencies, runs migrations, and opens Koda in a frameless Chrome / Brave / Edge / Chromium window. Closing the window shuts down the background processes cleanly.
  *(If none of those Chromium browsers are installed, Koda opens in your default browser such as Safari and keeps the local servers running in the background; check `.koda/logs/` if you need to inspect or stop them.)*
- **Terminal dev mode:**
  ```bash
  cp .env.example .env
  chmod +x scripts/dev.sh

  # Standalone (no Docker needed — uses local Postgres/Redis or SQLite + built-in scheduler):
  SKIP_DOCKER_INFRA=true ./scripts/dev.sh

  # Or with Docker for PostgreSQL + Redis:
  ./scripts/dev.sh
  ```
  Open **http://localhost:5173** (API health: `http://127.0.0.1:8000/api/v1/health/`).

---

### Linux

#### Option 1 — Standalone `Koda-Linux-x64` *(Recommended · Zero Prerequisites)*

Download **`Koda-Linux-x64`** from [GitHub Releases](https://github.com/hosamsemry/koda/releases), make it executable, and run it — **no Python, Node.js, or Docker required**:

```bash
chmod +x Koda-Linux-x64
./Koda-Linux-x64
```

- **Optional checksum verification:** `sha256sum -c Koda-Linux-x64.sha256`
- **Data & logs:** Stored in `~/.local/share/koda/` (respects `XDG_DATA_HOME`).

#### Option 2 — Run from Source *(Linux)*

**Prerequisites:** Python 3.12+ (including `python3-venv`), Node.js 20+ (`npm`), and Git.

```bash
# Example on Debian / Ubuntu:
sudo apt-get update && sudo apt-get install -y git python3 python3-venv nodejs npm
git clone https://github.com/hosamsemry/koda.git
cd koda
```

- **One-click desktop window:**
  ```bash
  chmod +x Koda.sh
  ./Koda.sh
  ```
  *(Optional: run `./scripts/install-desktop.sh` once to add **Koda** with its icon to your Linux Applications menu and Dock.)*
- **Terminal dev mode:**
  ```bash
  cp .env.example .env
  chmod +x scripts/dev.sh

  # With Docker for PostgreSQL + Redis (auto-falls back to SQLite if Docker isn't running):
  ./scripts/dev.sh

  # Or skip Docker completely:
  SKIP_DOCKER_INFRA=true ./scripts/dev.sh
  ```
  Open **http://localhost:5173** (API health: `http://127.0.0.1:8000/api/v1/health/`).

---

### Docker Compose *(Windows / macOS / Linux)*

**Prerequisites:** Docker & Docker Compose.

```bash
cp .env.example .env
# Generate a persistent Fernet encryption key (works on any OS with Python 3 — no extra packages needed)
# and add it to .env as KODA_ENCRYPTION_KEY=<generated-key>:
python3 -c "import base64, os; print(base64.urlsafe_b64encode(os.urandom(32)).decode())"
# (On Windows PowerShell without python3, use `python -c ...` or `docker run --rm python:3.12-slim python -c "..."`.)

docker compose up --build
```

- **Frontend UI:** `http://localhost:3000`
- **Backend API:** `http://localhost:8000/api/v1/health/`
- `extra_hosts: ["host.docker.internal:host-gateway"]` is preconfigured so requests from Docker can reach services running on your host (`http://host.docker.internal:<port>`).

---

### Where Data & Logs Are Stored

- **Standalone desktop binaries:**
  - Windows (`Koda.exe`): `%LOCALAPPDATA%\Koda\`
  - macOS (`Koda.app`): `~/Library/Application Support/Koda/`
  - Linux (`Koda-Linux-x64`): `~/.local/share/koda/` (or `$XDG_DATA_HOME/koda/`)
- **Source launchers (`Koda.bat` / `Koda.sh`):** Startup & service logs are written to `.koda/logs/`, and the SQLite fallback database is stored in `backend/db.sqlite3`.

---

## Configuration & Production Hardening

All configuration is driven through environment variables (see [.env.example](.env.example)):

| Variable | Dev Default | Production Recommendation |
|---|---|---|
| `DB_ENGINE` | `auto` | `postgresql` (also supports `mysql`, `mssql`, `sqlite`, or `DATABASE_URL`) |
| `USE_REDIS` | `auto` | `true` with managed Redis 7 (`false` uses local cache + built-in scheduler) |
| `DJANGO_SETTINGS_MODULE` | `config.settings.dev` | `config.settings.prod` |
| `DJANGO_SECRET_KEY` | dev key | Strong random 50+ char secret |
| `KODA_ENCRYPTION_KEY` | ephemeral dev key | Required Fernet key (comma-separated `new_key,old_key` supported for zero-downtime rotation; legacy `GETMAN_ENCRYPTION_KEY` also accepted) |
| `BLOCK_PRIVATE_IPS` | `false` | `true` on hosted/shared servers to block SSRF to loopback, RFC1918, and cloud metadata IPs |
| `DEFAULT_REQUEST_TIMEOUT_MS` | `30000` | `10000`–`30000` |
| `MAX_RESPONSE_SIZE_BYTES` | `10485760` (10 MB) | Tune to memory budget |

---

## API Reference

<details>
<summary><strong>REST API Endpoints (<code>/api/v1/</code>)</strong></summary>

| Domain | Endpoints |
|---|---|
| **Health** | `GET /api/v1/health/` |
| **Workspaces** | `GET/POST /api/v1/workspaces/`, `GET/PATCH/DELETE /api/v1/workspaces/{id}/` |
| **Execution & History** | `POST /api/v1/execution/send/`, `POST /api/v1/execution/oauth2/token/`, `GET/DELETE /api/v1/execution/history/` |
| **Collections & Folders** | `GET /api/v1/collections/tree/`, `CRUD /api/v1/collections/`, `/folders/`, `/requests/`, `GET /api/v1/collections/{id}/export/?export_format=native\|postman`, `POST /api/v1/collections/import/` |
| **Environments & Variables** | `CRUD /api/v1/environments/`, `POST /api/v1/environments/activate/`, `CRUD /api/v1/environments/variables/` |
| **Automated Testing** | `CRUD /api/v1/testing/assertions/`, `/extractors/`, `/suites/`, `POST /api/v1/testing/suites/{id}/run/`, `GET /api/v1/testing/runs/{id}/` |
| **Monitoring & Alerts** | `CRUD /api/v1/monitoring/monitors/`, `POST /api/v1/monitoring/monitors/{id}/check-now/`, `GET /api/v1/monitoring/monitors/{id}/checks/`, `GET /api/v1/monitoring/alerts/`, `POST /api/v1/monitoring/alerts/{id}/acknowledge/` |
| **Docs & OpenAPI** | `GET /api/v1/docs/collections/{id}/`, `GET /api/v1/docs/collections/{id}/export/?export_format=markdown\|html\|openapi`, `POST /api/v1/docs/openapi/import/`, `GET/POST/DELETE /api/v1/docs/examples/` |
| **Analytics** | `GET /api/v1/analytics/dashboard/?workspace=<uuid>&days=7&refresh=false` |

</details>

---

## Testing & Quality Checks

### Backend

```bash
cd backend
.venv/bin/ruff check .
.venv/bin/python manage.py check --settings=config.settings.test
.venv/bin/pytest
```

*(On Windows, use `.venv\Scripts\ruff.exe`, `.venv\Scripts\python.exe`, and `.venv\Scripts\pytest.exe`.)*

### Frontend

```bash
cd frontend
npm run typecheck
npm test
npm run build
```
