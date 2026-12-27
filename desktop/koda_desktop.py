"""Koda Standalone Desktop Launcher (PyInstaller Entrypoint).

Packages the Django REST API, bundled React SPA (`frontend/dist`), Waitress WSGI
server, SQLite (WAL) database, and built-in in-process scheduler into a single
double-clickable executable (`Koda.exe` on Windows) that opens in a frameless
Chrome / Edge / Brave `--app` window with zero external dependencies.
"""
from __future__ import annotations

import json
import logging
import os
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.error
import urllib.request
import webbrowser
from pathlib import Path

DEFAULT_PORT = 8741


def _is_frozen() -> bool:
    return bool(getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"))


def _bundle_root() -> Path:
    if _is_frozen():
        return Path(sys._MEIPASS)  # type: ignore[attr-defined]
    return Path(__file__).resolve().parent.parent


def _backend_dir() -> Path:
    root = _bundle_root()
    return root if _is_frozen() else (root / "backend")


def _frontend_dist_dir() -> Path:
    root = _bundle_root()
    if _is_frozen():
        return root / "frontend_dist"
    return root / "frontend" / "dist"


def _user_data_dir() -> Path:
    if sys.platform == "win32":
        base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
        path = base / "Koda"
    elif sys.platform == "darwin":
        path = Path.home() / "Library" / "Application Support" / "Koda"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
        path = base / "koda"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _show_error_dialog(title: str, message: str) -> None:
    if sys.platform == "win32":
        try:
            import ctypes

            ctypes.windll.user32.MessageBoxW(0, message, title, 0x10)
            return
        except Exception:
            pass
    elif sys.platform == "darwin":
        try:
            escaped_msg = message.replace("\\", "\\\\").replace('"', '\\"')
            escaped_title = title.replace("\\", "\\\\").replace('"', '\\"')
            subprocess.run(
                [
                    "osascript",
                    "-e",
                    f'display alert "{escaped_title}" message "{escaped_msg}" as critical',
                ],
                check=False,
                timeout=30,
            )
            return
        except Exception:
            pass
    print(f"[{title}] {message}", file=sys.stderr)


def _read_or_create_secret(path: Path, generator) -> str:
    if path.is_file():
        val = path.read_text(encoding="utf-8").strip()
        if val:
            return val
    val = generator()
    if os.name == "posix":
        fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        try:
            os.chmod(fd, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(val + "\n")
        except Exception:
            try:
                os.close(fd)
            except OSError:
                pass
            raise
    else:
        path.write_text(val + "\n", encoding="utf-8")
    return val


def _is_koda_already_running(port: int) -> bool:
    try:
        with urllib.request.urlopen(
            f"http://127.0.0.1:{port}/api/v1/health/", timeout=0.6
        ) as resp:
            if resp.status == 200:
                payload = json.loads(resp.read().decode("utf-8"))
                return payload.get("service") == "getman-api"
    except Exception:
        return False
    return False


def _pick_port(preferred: int = DEFAULT_PORT) -> int:
    if preferred > 0:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                sock.bind(("127.0.0.1", preferred))
                return int(sock.getsockname()[1])
            except OSError:
                pass

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _wait_for_server(url: str, timeout: float = 20.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1.0) as resp:
                if 200 <= resp.status < 500:
                    return True
        except Exception:
            time.sleep(0.15)
    return False


def _find_chromium_browser() -> str | None:
    if sys.platform == "win32":
        pf = os.environ.get("ProgramFiles", r"C:\Program Files")
        pf86 = os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")
        local = os.environ.get("LocalAppData", "")
        candidates = [
            Path(pf) / "Google" / "Chrome" / "Application" / "chrome.exe",
            Path(pf86) / "Google" / "Chrome" / "Application" / "chrome.exe",
            Path(local) / "Google" / "Chrome" / "Application" / "chrome.exe",
            Path(pf86) / "Microsoft" / "Edge" / "Application" / "msedge.exe",
            Path(pf) / "Microsoft" / "Edge" / "Application" / "msedge.exe",
            Path(pf) / "BraveSoftware" / "Brave-Browser" / "Application" / "brave.exe",
            Path(local) / "BraveSoftware" / "Brave-Browser" / "Application" / "brave.exe",
        ]
        for candidate in candidates:
            if candidate.is_file():
                return str(candidate)
        for cmd in ("chrome", "msedge", "brave"):
            found = shutil.which(cmd)
            if found:
                return found
        return None

    if sys.platform == "darwin":
        for app in (
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ):
            if Path(app).is_file():
                return app
        return None

    for cmd in (
        "google-chrome",
        "google-chrome-stable",
        "chromium",
        "chromium-browser",
        "brave-browser",
        "microsoft-edge",
        "microsoft-edge-stable",
    ):
        found = shutil.which(cmd)
        if found:
            return found
    return None


class _WindowTracker:
    """Tells when the last app window has been closed, from the browser's own events.

    Fed the browser's "target" messages one at a time. A window is a target of type
    "page"; background workers and extensions are other types and are ignored.
    """

    def __init__(self) -> None:
        self._open_pages: set[str] = set()
        self._seen_a_window = False

    def feed(self, message: dict) -> bool:
        """Return True once every window that was opened has been closed."""
        method = message.get("method")
        params = message.get("params") or {}
        if method == "Target.targetCreated":
            info = params.get("targetInfo") or {}
            if info.get("type") == "page" and info.get("targetId"):
                self._open_pages.add(info["targetId"])
                self._seen_a_window = True
        elif method == "Target.targetDestroyed":
            self._open_pages.discard(params.get("targetId"))
        return self._seen_a_window and not self._open_pages


def _run_browser_until_window_closes(cmd: list[str]) -> bool:
    """macOS: run the app window and return when the user closes it.

    On Windows and Linux the browser process ends with its last window, so waiting
    for the process is enough. On macOS an application stays alive with no windows
    until it is quit, so the launcher (and the local server) would keep running after
    the window is gone. Here we ask the browser to report its windows over a private
    pipe and quit it ourselves when the last one closes.

    The pipe is inherited by the browser alone (file descriptors 3 and 4). No
    debugging port is opened, so nothing else on the machine can attach.

    Returns False if the browser could not be started this way; the caller then
    falls back to the plain wait.
    """
    import fcntl
    import signal

    to_browser_r: int | None = None
    to_browser_w: int | None = None
    from_browser_r: int | None = None
    from_browser_w: int | None = None
    child_in: int | None = None
    child_out: int | None = None
    dup_cmd = getattr(fcntl, "F_DUPFD_CLOEXEC", fcntl.F_DUPFD)

    try:
        to_browser_r, to_browser_w = os.pipe()
        from_browser_r, from_browser_w = os.pipe()
        # Move the two ends the browser needs clear of 3 and 4 before mapping them there.
        child_in = fcntl.fcntl(to_browser_r, dup_cmd, 10)
        child_out = fcntl.fcntl(from_browser_w, dup_cmd, 10)
        pid = os.posix_spawn(
            cmd[0],
            [*cmd, "--remote-debugging-pipe"],
            os.environ,
            file_actions=[
                (os.POSIX_SPAWN_DUP2, child_in, 3),
                (os.POSIX_SPAWN_DUP2, child_out, 4),
                (os.POSIX_SPAWN_CLOSE, child_in),
                (os.POSIX_SPAWN_CLOSE, child_out),
            ],
        )
    except (OSError, AttributeError) as exc:
        logging.warning("Could not start browser with window tracking: %s", exc)
        for fd in (to_browser_w, from_browser_r):
            if fd is not None:
                try:
                    os.close(fd)
                except OSError:
                    pass
        return False
    finally:
        for fd in (to_browser_r, from_browser_w, child_in, child_out):
            if fd is not None:
                try:
                    os.close(fd)
                except OSError:
                    pass

    def watch() -> None:
        tracker = _WindowTracker()
        buffer = b""
        try:
            os.write(
                to_browser_w,
                json.dumps(
                    {"id": 1, "method": "Target.setDiscoverTargets", "params": {"discover": True}}
                ).encode()
                + b"\0",
            )
            while True:
                chunk = os.read(from_browser_r, 65536)
                if not chunk:
                    return  # browser exited
                buffer += chunk
                *messages, buffer = buffer.split(b"\0")
                for raw in messages:
                    try:
                        message = json.loads(raw)
                    except ValueError:
                        continue
                    if tracker.feed(message):
                        logging.info("Last Koda window closed; quitting the browser.")
                        os.kill(pid, signal.SIGTERM)
                        return
        except OSError:
            return

    threading.Thread(target=watch, name="koda-window-watch", daemon=True).start()
    try:
        os.waitpid(pid, 0)
    except ChildProcessError:
        pass
    finally:
        for fd in (to_browser_w, from_browser_r):
            try:
                os.close(fd)
            except OSError:
                pass
    return True


def _configure_environment(data_dir: Path, frontend_dist: Path, smoke_test: bool) -> None:
    # Allow optional user overrides via <data_dir>/.env (e.g. external Postgres/MySQL/MSSQL)
    user_env = data_dir / ".env"
    if not smoke_test and user_env.is_file():
        from dotenv import load_dotenv

        load_dotenv(user_env, override=False)

    from cryptography.fernet import Fernet

    secret_key = _read_or_create_secret(
        data_dir / "secret.key", lambda: secrets.token_urlsafe(48)
    )
    fernet_key = _read_or_create_secret(
        data_dir / "fernet.key", lambda: Fernet.generate_key().decode("ascii")
    )

    # Forced, not defaulted: the desktop app must never come up with development
    # settings or without an API token, whatever a stray .env says.
    os.environ["DJANGO_SETTINGS_MODULE"] = "config.settings.desktop"
    os.environ["KODA_API_TOKEN"] = secrets.token_urlsafe(32)
    os.environ.setdefault("DJANGO_DEBUG", "false")
    os.environ.setdefault("DJANGO_SECRET_KEY", secret_key)
    os.environ.setdefault("KODA_ENCRYPTION_KEY", fernet_key)
    os.environ.setdefault("DB_ENGINE", "sqlite")
    os.environ.setdefault("SQLITE_PATH", str(data_dir / "koda.sqlite3"))
    os.environ.setdefault("USE_REDIS", "false")
    os.environ.setdefault("KODA_FORCE_SCHEDULER", "false" if smoke_test else "true")
    os.environ["KODA_FRONTEND_DIST_DIR"] = str(frontend_dist)


def _start_django_waitress(port: int) -> threading.Thread:
    backend_dir = _backend_dir()
    if str(backend_dir) not in sys.path:
        sys.path.insert(0, str(backend_dir))

    import django
    from django.core.management import call_command

    django.setup()
    call_command("migrate", interactive=False, verbosity=0)

    from waitress import serve

    from config.wsgi import application

    server_thread = threading.Thread(
        target=serve,
        args=(application,),
        kwargs={
            "host": "127.0.0.1",
            "port": port,
            # Outgoing executions are capped below this (MAX_CONCURRENT_EXECUTIONS), so
            # slow targets cannot starve the UI of threads.
            "threads": 16,
            "_quiet": True,
        },
        name="koda-waitress",
        daemon=True,
    )
    server_thread.start()
    return server_thread


def _safe_print(msg: str, stderr: bool = False) -> None:
    stream = sys.stderr if stderr else sys.stdout
    if stream is not None:
        print(msg, file=stream, flush=True)


def _run_smoke_test(port: int) -> int:
    base_url = f"http://127.0.0.1:{port}"
    if not _wait_for_server(f"{base_url}/api/v1/health/", timeout=25.0):
        logging.error("Smoke test failed: server did not become ready on %s", base_url)
        _safe_print("FAIL: server did not become ready", stderr=True)
        return 1

    with urllib.request.urlopen(f"{base_url}/api/v1/health/", timeout=5.0) as resp:
        assert resp.status == 200, f"health status {resp.status}"
        data = json.loads(resp.read().decode("utf-8"))
        assert data["status"] == "ok", f"health payload: {data}"
        assert data["runtime"]["database"] == "sqlite", f"unexpected db: {data}"

    with urllib.request.urlopen(f"{base_url}/", timeout=5.0) as resp:
        assert resp.status == 200, f"index status {resp.status}"
        html = resp.read().decode("utf-8")
        assert "Koda" in html, "index.html missing Koda title"

    with urllib.request.urlopen(f"{base_url}/favicon.svg", timeout=5.0) as resp:
        assert resp.status == 200, f"favicon status {resp.status}"

    # The API must refuse callers without the per-launch token and accept the bundled UI.
    from django.conf import settings as django_settings

    token = django_settings.KODA_API_TOKEN
    assert token, "desktop settings did not configure an API token"
    assert f'content="{token}"' in html, "index.html did not receive the API token"
    api_url = f"{base_url}/api/v1/workspaces/"
    try:
        urllib.request.urlopen(api_url, timeout=5.0)
        raise AssertionError("API answered without a token")
    except urllib.error.HTTPError as exc:
        assert exc.code == 401, f"expected 401 without token, got {exc.code}"
    with urllib.request.urlopen(
        urllib.request.Request(api_url, headers={"X-Koda-Token": token}), timeout=5.0
    ) as resp:
        assert resp.status == 200, f"workspaces status with token {resp.status}"
    forged = urllib.request.Request(
        api_url,
        data=b"name=x",
        headers={"X-Koda-Token": token, "Origin": "http://localhost:9113"},
        method="POST",
    )
    try:
        urllib.request.urlopen(forged, timeout=5.0)
        raise AssertionError("API accepted a cross-origin write")
    except urllib.error.HTTPError as exc:
        assert exc.code == 403, f"expected 403 for foreign origin, got {exc.code}"

    logging.info("SMOKE TEST PASSED on %s: %s", base_url, data["runtime"])
    _safe_print(f"SMOKE TEST PASSED on {base_url}: {data['runtime']}")
    return 0


def main() -> int:
    smoke_test = "--smoke-test" in sys.argv
    keep_browser_detached = "--detached" in sys.argv

    temp_dir: Path | None = None
    if smoke_test:
        temp_dir = Path(tempfile.mkdtemp(prefix="koda-smoke-"))
        data_dir = temp_dir
    else:
        data_dir = _user_data_dir()

    log_file = data_dir / "koda.log"
    logging.basicConfig(
        filename=str(log_file),
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )

    try:
        frontend_dist = _frontend_dist_dir()
        if not (frontend_dist / "index.html").is_file():
            raise RuntimeError(
                f"Bundled frontend not found at {frontend_dist}. "
                "Run `npm run build` in frontend/ before launching."
            )

        # If Koda is already live on DEFAULT_PORT, just open a window immediately!
        if not smoke_test and _is_koda_already_running(DEFAULT_PORT):
            port = DEFAULT_PORT
        else:
            _configure_environment(data_dir, frontend_dist, smoke_test=smoke_test)
            port = _pick_port(0 if smoke_test else DEFAULT_PORT)
            _start_django_waitress(port)

        if smoke_test:
            return _run_smoke_test(port)

        base_url = f"http://127.0.0.1:{port}"
        if not _wait_for_server(f"{base_url}/api/v1/health/", timeout=25.0):
            raise RuntimeError(
                f"Koda server did not respond in time on {base_url}. See log: {log_file}"
            )

        browser = _find_chromium_browser()
        profile_dir = data_dir / "browser-profile"
        profile_dir.mkdir(parents=True, exist_ok=True)

        if browser:
            cmd = [
                browser,
                f"--app={base_url}",
                f"--user-data-dir={profile_dir}",
                "--window-size=1440,900",
                "--no-first-run",
                "--no-default-browser-check",
            ]
            if sys.platform.startswith("linux"):
                cmd.append("--class=Koda")

            tracked = (
                sys.platform == "darwin"
                and not keep_browser_detached
                and _run_browser_until_window_closes(cmd)
            )
            if not tracked:
                proc = subprocess.Popen(cmd)
                if not keep_browser_detached:
                    proc.wait()
        else:
            webbrowser.open(base_url)
            # Keep background server alive until terminated if no dedicated Chromium app window
            while True:
                time.sleep(60)

        return 0
    except Exception as exc:
        logging.exception("Fatal Koda desktop startup error")
        err_text = f"{exc}\n\nDetails saved to:\n{log_file}\n\n{traceback.format_exc(limit=4)}"
        if smoke_test:
            _safe_print(err_text, stderr=True)
        else:
            _show_error_dialog("Koda failed to start", err_text)
        return 1
    finally:
        if temp_dir is not None:
            shutil.rmtree(temp_dir, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
