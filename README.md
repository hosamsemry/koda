<div align="center">
  <img src="frontend/public/favicon.svg" alt="Koda Logo" width="64" height="64" />
  <h1>Koda</h1>
  <p><strong>A fast, local-first API client that runs privately on your own machine.</strong></p>
  <p>Send HTTP requests, organize collections, run automated API tests, monitor endpoints, and generate docs — with <strong>zero accounts</strong>, <strong>zero cloud sync</strong>, and <strong>zero AI bloat</strong>.</p>

  <p>
    <a href="https://github.com/hosamsemry/koda/releases/latest">
      <img src="https://img.shields.io/badge/Download-Windows_%7C_macOS_%7C_Linux-10B981?style=flat-square" alt="Download for Windows, macOS, and Linux" />
    </a>
    <img src="https://img.shields.io/badge/Import-Postman_v2.1_%26_OpenAPI_3.x-3B82F6?style=flat-square" alt="Postman v2.1 and OpenAPI 3.x" />
    <img src="https://img.shields.io/badge/Privacy-100%25_Local_%C2%B7_No_Account-1F2937?style=flat-square" alt="100% Local, No Account" />
    <a href="LICENSE">
      <img src="https://img.shields.io/badge/License-MIT-64748B?style=flat-square" alt="MIT License" />
    </a>
  </p>

  <p>
    <a href="#download--install">Download</a> ·
    <a href="#features">Features</a> ·
    <a href="#keyboard-shortcuts">Shortcuts</a> ·
    <a href="#privacy--local-data">Privacy & Data</a>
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

## Why Koda?

- **Switch in seconds:** Import your existing **Postman Collection v2.1** JSON or **OpenAPI 3.0 / 3.1** specs right out of the box.
- **Double-click to run:** Standalone desktop apps for **Windows**, **macOS**, and **Linux** — no account, no cloud workspace, no runtime or database setup.
- **No paywalls on everyday work:** Unlimited local workspaces, unlimited automated test runs, built-in endpoint monitoring, and exportable API documentation.
- **Built for speed:** Paste `cURL` directly into the URL bar, jump anywhere with `Ctrl/Cmd+K`, autocomplete `{{variables}}` with live resolved previews, cancel in-flight requests, and copy snippets (`cURL`, `fetch`, `axios`, `Python`).
- **Private by default:** Works seamlessly against `localhost` and LAN services. All data stays on your device, and secrets are encrypted at rest and automatically redacted from history, exports, and docs.

---

## Download & Install

Grab the latest standalone build for your OS from **[GitHub Releases](https://github.com/hosamsemry/koda/releases/latest)** — no Python, Node.js, or Docker required.

| Platform | Download | How to Run |
|---|---|---|
| **Windows** | `Koda.exe` | Double-click `Koda.exe`. On first launch, Windows SmartScreen may show *"Windows protected your PC"* because the binary is unsigned — click **More info → Run anyway**. |
| **macOS** *(Apple Silicon)* | `Koda-macOS-arm64.zip` | Unzip and move `Koda.app` to `/Applications`. On first launch, right-click `Koda.app` → **Open** (or run `xattr -dr com.apple.quarantine /Applications/Koda.app`). |
| **Linux** *(x64)* | `Koda-Linux-x64` | Run `chmod +x Koda-Linux-x64 && ./Koda-Linux-x64`. |

Koda opens in a clean desktop window using your installed Chromium browser (Edge, Chrome, Brave, or Chromium) and shuts down cleanly when you close the window.

<details>
<summary><strong>Verify download checksums (SHA-256)</strong></summary>

Each release includes `.sha256` checksum files alongside the binaries:

- **Windows (PowerShell):** `Get-FileHash .\Koda.exe -Algorithm SHA256`
- **macOS:** `shasum -a 256 -c Koda-macOS-arm64.zip.sha256`
- **Linux:** `sha256sum -c Koda-Linux-x64.sha256`

</details>

<details>
<summary><strong>Run from source or Docker (optional)</strong></summary>

Requires **Git**, **Python 3.12+**, and **Node.js 20+** (or **Docker** for Compose).

**Desktop launcher from source:**
- **Windows:** Clone the repo and double-click `Koda.bat` *(optional Desktop shortcut: `powershell -ExecutionPolicy Bypass -File .\scripts\create-windows-shortcut.ps1`)*.
- **macOS / Linux:**
  ```bash
  git clone https://github.com/hosamsemry/koda.git
  cd koda
  chmod +x Koda.sh && ./Koda.sh
  ```
  *(Optional Linux menu shortcut: `./scripts/install-desktop.sh`.)*

**Docker Compose:**
```bash
cp .env.example .env
# Generate a persistent encryption key and set KODA_ENCRYPTION_KEY in .env:
python3 -c "import base64, os; print(base64.urlsafe_b64encode(os.urandom(32)).decode())"
docker compose up --build
```
Open **http://localhost:3000**.

</details>

---

## Features

| Area | Highlights |
|---|---|
| **Request Builder** | Full HTTP method support (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`), live request cancellation, bidirectional URL ↔ query params sync, Bulk Edit for headers/params/form bodies, JSON / raw / form bodies, Basic / Bearer / API Key / OAuth 2.0 auth, direct `cURL` paste with Undo, tab restore, opt-in collection-scoped token sharing, code snippet export, and Dark / Light themes. |
| **Response Inspector** | Pretty and Raw views with inline search (match count & lines-only filter), live JSONPath filtering (`$.items[*].id`, `$..token`), one-click Copy & Download, headers, assertion results, and timing breakdown. |
| **Quick Switcher (`Ctrl/Cmd+K`)** | Fuzzy-search saved requests across collections and nested folders, switch environments or workspaces, and run layout or theme actions from the keyboard. |
| **Collections & Workspaces** | Organize endpoints into isolated workspaces, collections, and nested folders; import & export **Postman v2.1** and **Koda JSON**. |
| **Environments & Secrets** | Switch between Local, Staging, and Prod environments with `{{variable}}` inline autocomplete, live URL and hover previews, one-click variable creation, and encrypted masked secrets. |
| **Request History** | Automatic local log of past requests with status, latency, headers, and bodies — search, filter, and rerun in one click. |
| **Automated Test Suites** | Declarative assertions (status, latency, headers, JSONPath, regex) and variable extraction across multi-step suites with no scripting boilerplate. |
| **Endpoint Monitoring** | Schedule recurring health checks with in-app alerts when status codes or latency thresholds fail. |
| **API Documentation** | Auto-generated docs from your collections with saved response examples; import and export **OpenAPI 3.x**, **Markdown**, and standalone **HTML**. |
| **Workspace Analytics** | Request volume, success rates, latency trends, slowest endpoints, and monitor uptime at a glance. |

### Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl/Cmd + K` | Open Quick Switcher |
| `Ctrl/Cmd + Enter` | Send active request |
| `Ctrl/Cmd + S` | Save active request |
| `Ctrl/Cmd + L` | Focus & select URL bar |
| `Ctrl/Cmd + B` | Toggle sidebar |
| `Ctrl/Cmd + Alt + T` | Open new request tab |
| `Ctrl/Cmd + Alt + W` | Close active tab |
| `Ctrl/Cmd + Shift + T` | Reopen last closed tab |

---

## Privacy & Local Data

Koda runs entirely on your machine with **no telemetry, no analytics tracking, and no cloud sync**. Outbound requests are sent only to the endpoints you explicitly configure, and stored secrets are encrypted locally.

- **Data & logs location:**
  - **Windows:** `%LOCALAPPDATA%\Koda\`
  - **macOS:** `~/Library/Application Support/Koda/`
  - **Linux:** `~/.local/share/koda/` *(respects `$XDG_DATA_HOME`)*
- **Uninstalling:** Delete the `Koda.exe`, `Koda.app`, or `Koda-Linux-x64` binary. To remove all local workspaces, history, and encryption keys as well, delete the data folder above.

---

## License

Koda is open-source software licensed under the [MIT License](LICENSE).  
Interested in how Koda is built? See [docs/architecture.md](docs/architecture.md).
