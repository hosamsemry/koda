# Getman

Local-first developer API management, automated testing, and monitoring platform built with **Django REST Framework**, **PostgreSQL**, **Redis**, **Celery**, and **React + TypeScript**.

- **No registration or login required** — switch freely between local workspaces.
- **Test any target IP or localhost service** out of the box (with optional SSRF protection toggle for remote deployments).
- **Encrypted secrets at rest** (Fernet / MultiFernet) and automatic redaction from logs and history.
- **Zero AI dependencies & zero server-side user script execution** — all assertions and chained extractors are declarative.

---

## Quick Start

### Option A — Windows Native Dev (Recommended on Windows)
Runs Django, Celery (`--pool=threads`), Celery Beat, and React directly on Windows so requests to `localhost` and LAN IPs work with zero container networking translation.

1. Prerequisites: **Python 3.12+**, **Node.js 20+**, and either **Docker Desktop** (for Postgres + Redis) or native PostgreSQL + Redis/Memurai.
2. Copy environment defaults and generate a Fernet key (optional in dev):
   ```powershell
   Copy-Item .env.example .env
   ```
3. Launch everything with PowerShell:
   ```powershell
   # With Docker Desktop for PostgreSQL + Redis:
   .\scripts\dev.ps1

   # Or 100% native (if PostgreSQL + Redis/Memurai are installed locally):
   .\scripts\dev.ps1 -SkipDockerInfra
   ```
4. Open **http://localhost:5173** (API health check: `http://127.0.0.1:8000/api/v1/health/`).

> **Note for Windows Celery:** Celery's default `prefork` pool is unsupported on Windows; `scripts/dev.ps1` runs Celery with `--pool=threads --concurrency=4`.

---

### Option B — Linux / macOS Native Dev
```bash
chmod +x scripts/dev.sh
./scripts/dev.sh
# Or without Docker infra:
SKIP_DOCKER_INFRA=true ./scripts/dev.sh
```

---

### Option C — Full Docker Compose (Windows Docker Desktop & Linux)
```bash
cp .env.example .env
docker compose up --build
```
- UI: **http://localhost:3000**
- API: **http://localhost:8000/api/v1/health/**
- `extra_hosts: ["host.docker.internal:host-gateway"]` is configured so requests can reach services on your host machine.

---

## Running Tests

### Backend
```bash
cd backend
.venv/bin/pytest           # Linux/macOS
.venv\Scripts\pytest.exe   # Windows
.venv/bin/ruff check .
```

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
- [ ] **Phase 4:** Automated Test Suites, Declarative Assertions, Chained Extractors & Scheduled Runs.
- [ ] **Phase 5:** API Monitoring, In-App Alerts & Analytics Dashboard.
- [ ] **Phase 6:** Auto-Generated API Docs, OpenAPI 3.x Import/Export & Hardening.
