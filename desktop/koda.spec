# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec to build standalone single-file Koda.exe (Windows) or Koda binary."""
import importlib.util
from pathlib import Path
import sys

from PyInstaller.utils.hooks import collect_data_files, collect_submodules

SPEC_DIR = Path(SPECPATH).resolve()
REPO_ROOT = SPEC_DIR.parent
BACKEND_DIR = REPO_ROOT / "backend"
FRONTEND_DIST = REPO_ROOT / "frontend" / "dist"
ICON_ICO = REPO_ROOT / "frontend" / "public" / "koda.ico"
ICON_ICNS = SPEC_DIR / "koda.icns"
VERSION_INFO = SPEC_DIR / "version_info.txt"

# Ensure backend packages (`apps`, `config`) are discoverable during PyInstaller analysis
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

if not (FRONTEND_DIST / "index.html").is_file():
    raise FileNotFoundError(
        f"Missing built frontend at {FRONTEND_DIST}. Run `cd frontend && npm run build` first."
    )

hiddenimports = [
    "waitress",
    "tzdata",
    "cryptography",
    "cryptography.fernet",
    "httpx",
    "httpcore",
    "h11",
    "anyio",
    "certifi",
    "yaml",
    "dotenv",
    "sqlite3",
    "_sqlite3",
    "regex",
    "regex._regex",
]

for pkg in (
    "apps",
    "config",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "django.db.backends.sqlite3",
    "rest_framework",
    "corsheaders",
    "django_filters",
    "django_celery_beat",
    "timezone_field",
    "celery",
    "kombu",
):
    hiddenimports += collect_submodules(pkg)

for pkg in (
    "django.db.backends.postgresql",
    "psycopg",
    "psycopg_binary",
    "django_redis",
    "redis",
):
    try:
        if importlib.util.find_spec(pkg) is not None:
            hiddenimports += collect_submodules(pkg)
    except Exception:
        pass

datas = [
    (str(FRONTEND_DIST), "frontend_dist"),
]

# Include migration .py files and package data so `manage.py migrate` works inside frozen binary
for pkg in (
    "apps",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django_celery_beat",
    "rest_framework",
    "timezone_field",
    "tzdata",
):
    datas += collect_data_files(pkg, include_py_files=True)

a = Analysis(
    [str(SPEC_DIR / "koda_desktop.py")],
    pathex=[str(BACKEND_DIR), str(SPEC_DIR)],
    binaries=[],
    datas=datas,
    hiddenimports=list(dict.fromkeys(hiddenimports)),
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["tkinter", "matplotlib", "numpy", "scipy", "pandas", "pytest", "ruff", "gunicorn"],
    noarchive=False,
    optimize=0,
)

pyz = PYZ(a.pure)

if sys.platform == "darwin":
    # macOS: onedir + native .app bundle (faster launch & clean Finder double-click)
    exe = EXE(
        pyz,
        a.scripts,
        [],
        exclude_binaries=True,
        name="Koda",
        debug=False,
        bootloader_ignore_signals=False,
        strip=False,
        upx=False,
        console=False,
        disable_windowed_traceback=False,
        argv_emulation=False,
        target_arch=None,
        codesign_identity=None,
        entitlements_file=None,
        icon=str(ICON_ICNS) if ICON_ICNS.is_file() else None,
    )
    coll = COLLECT(
        exe,
        a.binaries,
        a.datas,
        strip=False,
        upx=False,
        upx_exclude=[],
        name="Koda",
    )
    app = BUNDLE(
        coll,
        name="Koda.app",
        icon=str(ICON_ICNS) if ICON_ICNS.is_file() else None,
        bundle_identifier="dev.koda.desktop",
        info_plist={
            "CFBundleDisplayName": "Koda",
            "CFBundleName": "Koda",
            "NSHighResolutionCapable": True,
            "LSUIElement": False,
        },
    )
else:
    # Windows (Koda.exe) & Linux (Koda): single-file standalone executable
    exe = EXE(
        pyz,
        a.scripts,
        a.binaries,
        a.datas,
        [],
        name="Koda",
        debug=False,
        bootloader_ignore_signals=False,
        strip=False,
        upx=False,
        upx_exclude=[],
        runtime_tmpdir=None,
        console=False,
        disable_windowed_traceback=False,
        argv_emulation=False,
        target_arch=None,
        codesign_identity=None,
        entitlements_file=None,
        icon=str(ICON_ICO) if (sys.platform == "win32" and ICON_ICO.is_file()) else None,
        version=str(VERSION_INFO) if (sys.platform == "win32" and VERSION_INFO.is_file()) else None,
    )
