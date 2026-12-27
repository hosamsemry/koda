# Koda System Architecture & Database Schema

This document describes the architecture, data model, security controls, and deployment topology of **Koda** — a local-first developer API management, automated testing, and monitoring platform.

---

## 1. System Architecture & Component Diagram

Koda separates HTTP transport, domain services, background execution, and UI state into clear layers. Business logic lives exclusively in service classes (`apps/*/services/`), keeping Django views and DRF serializers thin.

```mermaid
flowchart TB
    subgraph Client["React + TypeScript SPA (Vite / Nginx)"]
        UI_Shell["Workspace Shell & Resizable Split-Pane"]
        UI_Builder["Request Builder & CodeMirror 6 Editor"]
        UI_Org["Collections, Nested Folders & Environments"]
        UI_Test["Test Suites, Assertions & Chained Extractors"]
        UI_Mon["Monitors, In-App Alerts & Recharts Analytics"]
        UI_Docs["API Docs Viewer & OpenAPI / Postman Import"]
        State["TanStack Query (Server Cache) + Zustand (UI/Tabs)"]
    end

    subgraph Backend["Django 5.1 + Django REST Framework API"]
        Router["/api/v1/ REST Router & Rate Throttling"]
        subgraph Services["Service Layer (Clean Domain Logic)"]
            WS_Svc["WorkspaceService"]
            Col_Svc["CollectionService & CollectionTransferService"]
            Env_Svc["VariableResolverService (Global > Collection > Env)"]
            Exec_Svc["RequestExecutionService + AuthInjector + UrlSafety"]
            Test_Svc["AssertionEvaluator + VariableExtractor + TestSuiteRunner"]
            Mon_Svc["MonitorService + MonitorRunner (Alert State Machine)"]
            Docs_Svc["DocsGeneratorService + OpenApiService (3.x JSON/YAML)"]
            Ana_Svc["AnalyticsService (Redis-Cached Rollups)"]
            Crypto_Svc["EncryptionService (Fernet / MultiFernet + Scrubbing)"]
        end
    end

    subgraph Async["Celery Background Execution"]
        Beat["Celery Beat (django-celery-beat DB Scheduler)"]
        Worker["Celery Worker (prefork on Linux / threads on Windows)"]
    end

    subgraph Data["Data & Cache Layer"]
        PG[("PostgreSQL 16\n(Indexed Relational Data)")]
        Redis[("Redis 7\n(Broker, Analytics Cache, Throttling)")]
    end

    Targets["Target HTTP/HTTPS APIs\n(localhost, LAN IPs, Public APIs)"]

    Client -->|HTTP JSON| Router
    Router --> Services
    Services --> PG
    Services --> Redis
    Exec_Svc -->|httpx Sync Client\nTimeouts & Size Caps| Targets
    Beat -->|Cron & Interval Triggers| Redis
    Redis --> Worker
    Worker --> Test_Svc
    Worker --> Mon_Svc
    Worker --> Exec_Svc
    Worker --> PG
```

---

## 2. Database Schema & Entity Relationships

All tables use UUID primary keys (`TimeStampedModel`) and B-tree indexes on high-frequency query paths (workspace scoping, execution timestamps, status codes, monitor check windows).

```mermaid
erDiagram
    Workspace ||--o{ Collection : owns
    Workspace ||--o{ Environment : owns
    Workspace ||--o{ Variable : "owns global vars"
    Workspace ||--o{ RequestHistory : records
    Workspace ||--o{ TestSuite : owns
    Workspace ||--o{ Monitor : owns
    Workspace ||--o{ MonitorAlert : tracks

    Collection ||--o{ Folder : contains
    Collection ||--o{ ApiRequest : contains
    Collection ||--o{ Variable : "collection vars"

    Folder ||--o{ Folder : "nested parent"
    Folder ||--o{ ApiRequest : groups

    Environment ||--o{ Variable : defines

    ApiRequest ||--o{ RequestExample : "saved examples"
    ApiRequest ||--o{ Assertion : validates
    ApiRequest ||--o{ VariableExtractor : extracts
    ApiRequest ||--o{ TestSuiteStep : "referenced by"
    ApiRequest ||--o{ Monitor : "monitored by"
    ApiRequest ||--o{ RequestHistory : "optional link"

    TestSuite ||--o{ TestSuiteStep : orders
    TestSuite ||--o{ TestRun : executes
    TestRun ||--o{ TestStepResult : logs

    Monitor ||--o{ MonitorCheck : samples
    Monitor ||--o{ MonitorAlert : raises

    Workspace {
        uuid id PK
        string name
        text description
        boolean is_default
        int default_timeout_ms
        int history_retention_days
    }

    Collection {
        uuid id PK
        uuid workspace_id FK
        string name
        string default_auth_type
        json default_auth_config
        int position
    }

    Folder {
        uuid id PK
        uuid collection_id FK
        uuid parent_id FK
        string name
        int position
    }

    ApiRequest {
        uuid id PK
        uuid collection_id FK
        uuid folder_id FK
        string name
        string method
        text url
        json query_params
        json headers
        string body_type
        text body_raw
        string auth_type
        json auth_config
        int position
    }

    RequestExample {
        uuid id PK
        uuid request_id FK
        string name
        string request_method
        text request_url
        json request_headers
        text request_body
        int response_status
        json response_headers
        text response_body
    }

    Environment {
        uuid id PK
        uuid workspace_id FK
        string name
        boolean is_active
    }

    Variable {
        uuid id PK
        uuid workspace_id FK
        uuid collection_id FK
        uuid environment_id FK
        string scope
        string key
        text value_plain
        text value_encrypted
        boolean is_secret
        boolean enabled
    }

    RequestHistory {
        uuid id PK
        uuid workspace_id FK
        uuid request_id FK
        string method
        text url
        int status_code
        int response_time_ms
        int response_size_bytes
        boolean is_error
        datetime executed_at
    }

    TestSuite {
        uuid id PK
        uuid workspace_id FK
        uuid environment_id FK
        string name
        boolean stop_on_failure
        boolean schedule_enabled
        string schedule_cron
    }

    TestSuiteStep {
        uuid id PK
        uuid suite_id FK
        uuid request_id FK
        int position
        boolean enabled
    }

    TestRun {
        uuid id PK
        uuid suite_id FK
        string status
        string trigger
        int total_steps
        int passed_steps
        int failed_steps
        int skipped_steps
    }

    Monitor {
        uuid id PK
        uuid workspace_id FK
        uuid request_id FK
        uuid environment_id FK
        string name
        int interval_seconds
        int expected_status_code
        int max_response_time_ms
        int failure_threshold
        int consecutive_failures
        string last_status
        boolean is_active
    }

    MonitorCheck {
        uuid id PK
        uuid monitor_id FK
        string status
        int status_code
        int response_time_ms
        datetime checked_at
    }

    MonitorAlert {
        uuid id PK
        uuid workspace_id FK
        uuid monitor_id FK
        string severity
        string alert_type
        text message
        boolean acknowledged
    }
```

---

## 3. Core Architectural Decisions

1. **Local-First Multi-Workspace Model (No Login Wall):**
   - Designed to feel like local Postman without requiring account registration.
   - All entities are partitioned by `Workspace`, enabling clean separation between projects, teams, or environments on a single machine.
2. **Zero AI / Zero Server-Side User Code Execution:**
   - Assertions (`status_code`, `response_time`, `header`, `json_path`, `body_contains`, `body_regex`) and chained variable extractors (`json_path`, `header`, `regex`) are 100% declarative and evaluated by pure Python logic (`apps/testing/services/json_path.py` and `evaluator.py`). No `eval`, `exec`, or sandboxed JS runtime exists on the server.
3. **Defense-in-Depth Secret Handling:**
   - Secret environment/collection/global variables and saved auth credentials (`password`, `token`, `api_key`, `client_secret`) are encrypted at rest with **Fernet / MultiFernet** (`KODA_ENCRYPTION_KEY` / legacy `GETMAN_ENCRYPTION_KEY`, comma-separated keys for seamless rotation).
   - API responses mask secrets as `••••••••`; history snapshots, request examples, Postman/OpenAPI/Markdown/HTML exports, and structured JSON logs automatically redact sensitive headers, query parameters, and body fields (`[REDACTED]`).
   - **Stored secrets only go to approved hosts.** Masking protects what is read back, not what the server sends. Each saved credential and secret variable keeps a list of hosts (`host[:port]`) it may be sent to (`apps/execution/services/secret_hosts.py`). A request that would send one anywhere else — in the URL, a header, the body, or after a redirect — is refused with `409 secret_host_confirmation_required`; the UI asks the user and repeats the request with `allow_secret_hosts`. Credentials saved with a literal URL are pre-approved for that host; changing the URL while keeping the stored secret does not widen the list. Suite runs and monitors cannot confirm, so they fail with a message until the request has been sent once from the builder. Secrets typed into the request itself are not gated.

   ![What every request passes through after the security hardening](diagrams/security-hardening.png)

4. **Local API Access Control (`apps/core/middleware.py`):**
   - There is no login, so reaching the port is reaching the data. Every `/api/` request from a browser origin other than the API's own host or `CORS_ALLOWED_ORIGINS` is rejected with 403 (not merely left unreadable), and the API accepts JSON bodies only, so no state-changing request can be sent cross-origin without a preflight.
   - The desktop app runs `config.settings.desktop`: no CORS at all, and a **per-launch token** (`X-Koda-Token`) required on every API call except the liveness probe. The launcher generates the token; the server writes it into the `index.html` it serves, which other origins cannot read. `KODA_API_TOKEN` enables the same check in any other deployment.
   - `config.settings.dev` no longer allows all origins.
5. **Bounded Execution:**
   - One wall-clock deadline (`timeout_ms`) covers connect, TLS, headers, body, and redirects of an outgoing request; it is enforced inside the network layer (`apps/execution/services/net.py`) so a response trickled byte-by-byte cannot outlive it. Behind an HTTP(S) proxy the deadline is checked between body chunks instead.
   - Interactive sends are capped at `MAX_CONCURRENT_EXECUTIONS` in flight (default 6) so slow targets cannot occupy every server thread.
   - User-supplied regular expressions (assertions, extractors) run on the `regex` engine with a `REGEX_TIMEOUT_MS` limit (default 1000 ms) and without holding the GIL.
   - SQLite transactions begin `IMMEDIATE`, so concurrent writers queue on the busy timeout instead of failing with "database is locked".
6. **Configurable SSRF Protection (`BLOCK_PRIVATE_IPS`):**
   - Scheme allowlist (`http://`, `https://` only) is **always** enforced — `file://`, `ftp://`, `gopher://`, etc. are unconditionally rejected.
   - `BLOCK_PRIVATE_IPS=false` by default for local development (`localhost`, `127.0.0.1`, LAN IPs).
   - Setting `BLOCK_PRIVATE_IPS=true` resolves hostnames (including IPv4-mapped IPv6 unwrapping) and blocks loopback, RFC1918 private, link-local (`169.254.169.254`), and multicast targets before sending and on every redirect hop.
   - The connection is then opened to the address that was checked, not to the name, so a hostname cannot resolve public for the check and private for the connect. (Not applicable when an HTTP(S) proxy performs the resolution.)
7. **Windows + Linux Parity:**
   - Native Windows development runs Celery with `--pool=threads` via `scripts/dev.ps1` (bypassing Celery's Unix-only `prefork` pool) while sharing the exact same PostgreSQL + Redis stack.
   - Full Docker Compose adds `extra_hosts: ["host.docker.internal:host-gateway"]` so containerized workers can still test services on the host machine.
