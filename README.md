# Getman

**Getman** is a local-first developer API management, automated testing, documentation, and monitoring platform built with **Django REST Framework**, **PostgreSQL 16**, **Redis**, **Celery**, and **React 19 + TypeScript**.

- **No login or registration wall** — launch and switch freely between multiple local workspaces.
- **Test any local or remote endpoint** — works with `localhost`, `127.0.0.1`, LAN IPs, and public APIs out of the box, with opt-in SSRF blocking (`BLOCK_PRIVATE_IPS=true`) for hosted deployments.
- **Encrypted secrets at rest** — Fernet / MultiFernet encryption for secret variables & auth credentials, masked in API responses, and redacted across logs, history, examples, and exports.
- **Zero AI & zero server-side script execution** — all test assertions and chained variable extractors use declarative rules.

See [docs/architecture.md](docs/architecture.md) for the full system architecture diagram, database schema ERD, and security design.

---

## Features

| Area | Capabilities |
|---|---|
| **API Request Builder** | `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`; query params, headers, JSON / raw / URL-encoded / form-data bodies; No Auth, Basic, Bearer, API Key (header/query), OAuth 2.0 (direct + Client Credentials fetch); CodeMirror 6 JSON/XML/HTML syntax highlighting; copy cURL & response; Postman-style resizable sidebar & split panes. |
| **Collections & Organization** | Multiple workspaces, collections, arbitrarily nested folders, save/edit/rename/duplicate/reorder/delete requests, Native JSON & Postman Collection v2.1 import/export. |
| **Environments & Variables** | Global, collection, and environment-scoped `{{variable}}` resolution across URLs, params, headers, bodies, and auth; instant environment switching; Fernet encryption & UI masking for secrets. |
| **Request History** | Automatic execution logging with method, URL, status code, duration, size, headers, and body; filter by method, status group, search query, and date range; one-click rerun; configurable daily retention pruning via Celery Beat. |
| **Automated API Testing** | Declarative assertions (status code, response time threshold, headers, JSONPath, body contains/regex); chained request variable extractors (JSONPath, header, regex); sequential Test Suites with stop-on-failure, detailed step reports (passed/failed/skipped), and Celery Beat cron schedules. |
| **API Monitoring** | Endpoint health checks at configurable intervals via `django-celery-beat`; uptime & latency tracking; configurable status & response-time thresholds; failure/recovery in-app alerts with unread badge & acknowledgement. |
| **API Documentation** | Auto-generated interactive docs per collection with TOC, safe cURL snippets, and saved request/response examples; export to **Markdown**, standalone **HTML**, and **OpenAPI 3.0.3 JSON**; import **OpenAPI 3.0 / 3.1** (JSON or YAML). |
| **Dashboard & Analytics** | Redis-cached analytics rollup (total executions, success/failure rates, average latency, method distribution, slowest endpoints, daily volume & latency trends, test suite stats, monitor uptime) with interactive Recharts visualizations. |

---

## Quick Start

### Option A — Windows Native Dev (Recommended on Windows)
Runs Django, Celery (`--pool=threads`), Celery Beat, and React directly on Windows so requests to `localhost` and LAN IPs require zero container network translation.

1. Prerequisites: **Python 3.12+**, **Node.js 20+**, and either **Docker Desktop** (for Postgres + Redis) or native PostgreSQL + Redis/Memurai.
2. Copy environment defaults:
   ```powershell
   Copy-Item .env.example .env
   ```
3. Launch all services with PowerShell:
   ```powershell
   # With Docker Desktop for PostgreSQL + Redis:
   .\scripts\dev.ps1

   # Or 100% native (if PostgreSQL + Redis/Memurai are already installed locally):
   .\scripts\dev.ps1 -SkipDockerInfra
   ```
4. Open **http://localhost:5173** (API health check: `http://127.0.0.1:8000/api/v1/health/`).

> **Windows Celery note:** Celery's default `prefork` pool is Unix-only; `scripts/dev.ps1` automatically runs Celery with `--pool=threads --concurrency=4`.

---

### Option B — Linux / macOS Native Dev
```bash
cp .env.example .env
chmod +x scripts/dev.sh
./scripts/dev.sh

# Or if PostgreSQL & Redis are already running natively:
SKIP_DOCKER_INFRA=true ./scripts/dev.sh
```
Open **http://localhost:5173**.

---

### Option C — Full Docker Compose (Windows Docker Desktop & Linux)
```bash
cp .env.example .env
# Generate a strong encryption key for persistent secret storage:
python3 -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
# Put the generated key into .env as GETMAN_ENCRYPTION_KEY=...

docker compose up --build
```
- **Frontend UI:** `http://localhost:3000`
- **Backend API:** `http://localhost:8000/api/v1/health/`
- `extra_hosts: ["host.docker.internal:host-gateway"]` is preconfigured so requests from Docker can reach services on your host machine (`http://host.docker.internal:<port>`).

---

## Configuration & Production Hardening

All settings are environment-driven (see [.env.example](.env.example)):

| Variable | Default (Dev) | Production Recommendation |
|---|---|---|
| `DJANGO_SETTINGS_MODULE` | `config.settings.dev` | `config.settings.prod` |
| `DJANGO_SECRET_KEY` | dev key | Strong random 50+ char secret |
| `GETMAN_ENCRYPTION_KEY` | ephemeral dev key | Required Fernet key; supports comma-separated keys (`new_key,old_key`) for zero-downtime key rotation |
| `BLOCK_PRIVATE_IPS` | `false` | `true` when deployed on a shared/remote server to block SSRF to loopback, RFC1918, and cloud metadata IPs |
| `DEFAULT_REQUEST_TIMEOUT_MS` | `30000` | `10000`–`30000` |
| `MAX_RESPONSE_SIZE_BYTES` | `10485760` (10 MB) | Tune per memory budget |
| `POSTGRES_*` / `REDIS_URL` | local defaults | Managed PostgreSQL 16 & Redis 7 |

---

## API Overview (`/api/v1/`)

- **Health:** `GET /api/v1/health/`
- **Workspaces:** `GET/POST /api/v1/workspaces/`, `GET/PATCH/DELETE /api/v1/workspaces/{id}/`
- **Execution & History:** `POST /api/v1/execution/send/`, `POST /api/v1/execution/oauth2/token/`, `GET/DELETE /api/v1/execution/history/`
- **Collections & Folders:** `GET /api/v1/collections/tree/`, `CRUD /api/v1/collections/`, `/folders/`, `/requests/`, `GET /api/v1/collections/{id}/export/?export_format=native|postman`, `POST /api/v1/collections/import/`
- **Environments & Variables:** `CRUD /api/v1/environments/`, `POST /api/v1/environments/activate/`, `CRUD /api/v1/environments/variables/`
- **Automated Testing:** `CRUD /api/v1/testing/assertions/`, `/extractors/`, `/suites/`, `POST /api/v1/testing/suites/{id}/run/`, `GET /api/v1/testing/runs/{id}/`
- **Monitoring:** `CRUD /api/v1/monitoring/monitors/`, `POST /api/v1/monitoring/monitors/{id}/check-now/`, `GET /api/v1/monitoring/monitors/{id}/checks/`, `GET /api/v1/monitoring/alerts/`, `POST /api/v1/monitoring/alerts/{id}/acknowledge/`
- **Docs & OpenAPI:** `GET /api/v1/docs/collections/{id}/`, `GET /api/v1/docs/collections/{id}/export/?export_format=markdown|html|openapi`, `POST /api/v1/docs/openapi/import/`, `GET/POST/DELETE /api/v1/docs/examples/`
- **Analytics:** `GET /api/v1/analytics/dashboard/?workspace=<uuid>&days=7&refresh=false`

---

## Running Tests & Quality Checks

### Backend
```bash
cd backend
.venv/bin/ruff check .
.venv/bin/python manage.py check --settings=config.settings.test
.venv/bin/pytest
```
*(On Windows use `.venv\Scripts\ruff.exe`, `.venv\Scripts\python.exe`, and `.venv\Scripts\pytest.exe`.)*

### Frontend
```bash
cd frontend
npm run typecheck
npm test
npm run build
```

---

## Build Phases
- [x] **Phase 1:** Foundation, PostgreSQL + Redis + Celery setup, Fernet encryption, structured logging, multi-workspace API & React Workspace Shell, Windows & Docker setup.
- [x] **Phase 2:** HTTP Request Execution Engine, Auth Tabs, Request History & Split-Pane Request Builder UI.
- [x] **Phase 3:** Collections, Nested Folders, Scoped Environments & Postman v2.1 Import/Export.
- [x] **Phase 4:** Automated Test Suites, Declarative Assertions, Chained Extractors & Scheduled Runs.
- [x] **Phase 5:** API Monitoring, In-App Alerts & Analytics Dashboard.
- [x] **Phase 6:** Auto-Generated API Docs, Request/Response Examples, Markdown/HTML Export, OpenAPI 3.x Import/Export & Final Hardening.
