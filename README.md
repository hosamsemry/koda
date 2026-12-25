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
| **API Request Builder** | `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`; query params, headers, JSON / raw / URL-encoded / form-data bodies; No Auth, Basic, Bearer, API Key (header/query), and OAuth 2.0 (direct + Client Credentials fetch); CodeMirror 6 JSON/XML/HTML editor; cURL & response copy; resizable split-pane layout with **Dark & Light** Graphite/Emerald themes. |
| **Collections & Organization** | Multi-workspace isolation, collections, arbitrarily nested folders, duplicate/reorder/rename flows, and **Koda JSON** + **Postman Collection v2.1** import/export. |
| **Environments & Variables** | Global, collection, and environment-scoped `{{variable}}` resolution across URLs, params, headers, bodies, and auth; instant environment switching; encrypted & masked secret values. |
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

### Option A — Windows Standalone `Koda.exe` *(Zero Prerequisites)*

Download **`Koda.exe`** from [GitHub Releases](https://github.com/hosamsemry/koda/releases) and double-click it — **no Python, no Node.js, no Docker, no PostgreSQL, and no Redis required**.

- Bundles the Django API, React UI, Waitress server, SQLite (WAL), and built-in scheduler into one executable.
- Stores persistent data and auto-generated encryption keys in `%LOCALAPPDATA%\Koda\` (optional `.env` overrides supported there too).
- Opens in a frameless Edge / Chrome / Brave desktop window and shuts down cleanly when closed.

---

### Option B — One-Click Desktop Launcher from Source *(Windows / Linux / macOS)*

Clone the repository:

```bash
git clone https://github.com/hosamsemry/koda.git
cd koda
```

Opens Koda in a clean **frameless desktop window** (Chrome / Edge / Brave `--app` mode — no browser tabs or address bar), automatically sets up dependencies on first run, uses PostgreSQL / MySQL / SQL Server if running or falls back to local **SQLite**, and runs with or without Redis/Celery. Closing the Koda window shuts down the background processes cleanly.

- **Windows:** Double-click **`Koda.bat`** *(optional: run `.\scripts\create-windows-shortcut.ps1` once to put a **Koda** shortcut with its icon on your Desktop).*
- **Linux / macOS:** Run **`./Koda.sh`** *(optional on Linux: run `./scripts/install-desktop.sh` once to add **Koda** to your Applications menu and Dock).*

### Option C — Terminal Dev Mode (Linux / macOS)

```bash
cp .env.example .env
chmod +x scripts/dev.sh
./scripts/dev.sh

# Or skip Docker completely (uses existing Postgres/Redis or standalone SQLite + in-process scheduler):
SKIP_DOCKER_INFRA=true ./scripts/dev.sh
```

Open **http://localhost:5173** (API health check: `http://127.0.0.1:8000/api/v1/health/`).

### Option D — Terminal Dev Mode (Windows)

Runs Django, Celery (`--pool=threads`), Celery Beat, and Vite directly on Windows so requests to `localhost` and LAN IPs need zero container network translation.

```powershell
cp .env.example .env

# With Docker Desktop for PostgreSQL + Redis:
.\scripts\dev.ps1

# Or 100% native (PostgreSQL/Redis installed locally, or standalone SQLite mode):
.\scripts\dev.ps1 -SkipDockerInfra
```

> **Note:** Celery's default `prefork` pool is Unix-only; `scripts/dev.ps1` automatically configures `--pool=threads --concurrency=4`.

### Option E — Full Docker Compose

```bash
cp .env.example .env
# Generate a persistent Fernet encryption key and add it to .env as KODA_ENCRYPTION_KEY=...
python3 -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"

docker compose up --build
```

- **Frontend UI:** `http://localhost:3000`
- **Backend API:** `http://localhost:8000/api/v1/health/`
- `extra_hosts: ["host.docker.internal:host-gateway"]` is preconfigured so requests from Docker can reach services running on your host (`http://host.docker.internal:<port>`).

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
