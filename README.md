<div align="center">
  <img src="frontend/public/favicon.svg" alt="Koda Logo" width="64" height="64" />
  <h1>Koda</h1>
  <p><strong>A fast, local-first Postman alternative that runs privately on your own machine.</strong></p>
  <p>Send HTTP requests, organize collections, run automated API tests, and generate docs — with <strong>zero login walls</strong>, <strong>zero cloud sync</strong>, and <strong>zero AI bloat</strong>.</p>

  <p>
    <a href="https://github.com/hosamsemry/koda/releases">
      <img src="https://img.shields.io/badge/Download-Windows_%7C_macOS_%7C_Linux-10B981?style=flat-square" alt="Download for Windows, macOS, and Linux" />
    </a>
    <img src="https://img.shields.io/badge/Import-Postman_v2.1_%26_OpenAPI_3.x-3B82F6?style=flat-square" alt="Postman v2.1 and OpenAPI 3.x" />
    <img src="https://img.shields.io/badge/Privacy-100%25_Local_%C2%B7_No_Account-1F2937?style=flat-square" alt="100% Local, No Account" />
    <a href="LICENSE">
      <img src="https://img.shields.io/badge/License-MIT-64748B?style=flat-square" alt="MIT License" />
    </a>
  </p>

  <p>
    <a href="#what-is-koda">What is Koda?</a> ·
    <a href="#features">Features</a> ·
    <a href="#quick-start">Quick Start</a> ·
    <a href="#configuration--production-hardening">Configuration</a> ·
    <a href="#code-signing-policy">Code Signing Policy</a> ·
    <a href="docs/architecture.md">Architecture</a>
  </p>
</div>

<p align="center">
  <img src="docs/screenshots/koda-dark.png" alt="Koda API Workspace — Dark Mode" width="100%" />
</p>

<details>
  <summary><strong>Preview Light Mode</strong></summary>
  <p align="center">
    <img src="docs/screenshots/koda-light.png" alt="Koda API Workspace — Light Mode" width="100%" />
  </p>
</details>

---

## What is Koda?

Koda is a **desktop API testing and development client** (similar to Postman or Insomnia) built for developers and teams who want their API specs, auth tokens, and local endpoints to stay completely private.

- **Drop-in Postman replacement:** Import your existing **Postman Collection v2.1** JSON or **OpenAPI 3.0 / 3.1** specs in seconds.
- **One double-click to run:** Download a standalone binary for **Windows** (`Koda.exe`), **macOS** (`Koda.app`), or **Linux** (`Koda-Linux-x64`) — no account sign-in, no cloud workspace, no Docker or database setup required.
- **No paywalls on daily workflows:** Unlimited local workspaces, unlimited automated Test Suite runs, built-in endpoint monitors, and exportable API documentation.
- **Smart everyday helpers without script bloat:** Paste `cURL` directly into the URL bar, jump anywhere with the `Ctrl+K` Command Palette, use `{{variable}}` autocomplete with live resolution previews and one-click define, cancel in-flight requests, share auth tokens strictly within a collection, and copy one-click code snippets (`cURL`, `fetch`, `axios`, `Python requests`).
- **Private by design:** Works natively against `localhost` and LAN services; secrets are encrypted at rest, never written to browser storage, and automatically redacted from history, exports, and docs.

---

## Features

| Area | What you can do |
|---|---|
| **Request Builder** | Send or **cancel** `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, and `OPTIONS` requests with **bidirectional URL ↔ query params sync**, **Bulk Edit** for headers/params/form bodies, JSON / raw / form bodies, and Basic / Bearer / API Key / OAuth 2.0 auth. Includes **direct `cURL` paste** (with Undo), **safe tab restore & Reopen Closed Tab**, **opt-in collection-strict auth token sharing**, **code snippets** (`cURL`, `fetch`, `axios`, `Python`), and **Dark & Light** themes. |
| **Response Inspector** | Inspect Pretty/Raw bodies with inline **search** (match count & lines-only filter), live **JSONPath filtering** (`$.items[*].id`, `$..token`), one-click **Copy** & **Download**, headers, assertion results, and timing metrics. |
| **Quick Switcher (`Ctrl+K`)** | Fuzzy-search saved requests across collections and nested folders, switch environments or workspaces, and trigger layout/theme actions without leaving the keyboard. |
| **Collections & Workspaces** | Group endpoints into isolated workspaces, collections, and nested folders; import & export **Postman v2.1** and **Koda JSON**. |
| **Environments & Secrets** | Switch between Local / Staging / Prod environments with `{{variable}}` **inline autocomplete**, **live URL & hover variable previews**, **one-click define** for unresolved variables, and encrypted, masked secret values. |
| **Request History** | Automatically log past requests with status, latency, headers, and bodies; filter, search, and rerun in one click. |
| **Automated Test Suites** | Add declarative assertions (status, latency, headers, JSONPath, regex) and chain extracted variables across multi-step suites — no scripting boilerplate required. |
| **API Monitoring & Alerts** | Schedule recurring endpoint health checks and get in-app alerts when status codes or latency thresholds fail. |
| **API Documentation** | Auto-generate interactive docs from your collections with saved response examples; import/export **OpenAPI 3.x**, **Markdown**, and standalone **HTML**. |
| **Workspace Analytics** | Track request volume, success/failure rates, latency trends, slowest endpoints, and monitor uptime. |

<details>
<summary><strong>Keyboard Shortcuts</strong></summary>

| Shortcut | Action |
|---|---|
| `Ctrl/Cmd + K` | Open Quick Switcher / Command Palette |
| `Ctrl/Cmd + Enter` | Send active request |
| `Ctrl/Cmd + S` | Save active request |
| `Ctrl/Cmd + L` | Focus & select URL bar |
| `Ctrl/Cmd + B` | Toggle sidebar |
| `Ctrl/Cmd + Alt + T` | Open new request tab |
| `Ctrl/Cmd + Alt + W` | Close active tab |
| `Ctrl/Cmd + Shift + T` | Reopen last closed tab |

</details>

---

## Tech Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 19, TypeScript, Vite, Tailwind CSS v4, Zustand, TanStack Query, CodeMirror 6, Recharts |
| **Backend** | Python 3.12+, Django, Django REST Framework, `httpx`, Cryptography (`MultiFernet`) |
| **Storage (Auto-Detected)** | Zero-setup **SQLite (WAL)** by default — or automatically connects to **PostgreSQL**, **MySQL**, or **SQL Server** when configured |
| **Background Tasks** | Built-in **In-Process Scheduler & Local Cache** by default — or **Redis 7 + Celery** when running |
| **Packaging & Launch** | Standalone binaries (`Koda.exe`, `Koda.app`, `Koda-Linux-x64`), source launchers (`Koda.bat`, `Koda.sh`), and Docker Compose |

See [docs/architecture.md](docs/architecture.md) for the system architecture diagram, database schema ERD, and security design (including `MultiFernet` key rotation and opt-in `BLOCK_PRIVATE_IPS` SSRF protection).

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

### Uninstalling Koda

- **Standalone binaries:** Delete the downloaded `Koda.exe`, `Koda.app`, or `Koda-Linux-x64` binary. To also erase local workspaces, history, and encryption keys, delete the data directory listed above.
- **Optional desktop shortcuts:** Delete the Desktop shortcut on Windows, or remove `~/.local/share/applications/koda.desktop` on Linux.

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
| `CORS_ALLOWED_ORIGINS` | Vite/nginx dev origins | Exact origin(s) of your frontend; API calls from any other browser origin are rejected with 403 |
| `KODA_API_TOKEN` | unset (the desktop app generates one per launch) | Optional shared token required in `X-Koda-Token` on every API call |
| `DEFAULT_REQUEST_TIMEOUT_MS` | `30000` | `10000`–`30000` (a total deadline for the whole exchange, not per read) |
| `MAX_CONCURRENT_EXECUTIONS` | `6` | Outgoing interactive sends allowed in flight at once |
| `REGEX_TIMEOUT_MS` | `1000` | Time limit for one regex assertion/extractor |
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

---

## Code signing policy

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/) *(application in progress — signed Windows releases will be published via [GitHub Actions](.github/workflows/build-desktop.yml) once approved)*.

- **Build provenance:** Release binaries (`Koda.exe`) are built strictly from this public repository's source code on GitHub-hosted runners and require manual maintainer approval before signing.
- **Team roles:**
  - **Committers and reviewers:** [Hosam Semry (@hosamsemry)](https://github.com/hosamsemry)
  - **Approvers:** [Hosam Semry (@hosamsemry)](https://github.com/hosamsemry)
- **Privacy policy:** This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it. All workspaces, collections, request history, and Fernet-encrypted secrets remain local on the user's machine; outbound HTTP requests are sent exclusively to target endpoints explicitly configured by the user.

---

## License

Koda is open-source software licensed under the [MIT License](LICENSE).
