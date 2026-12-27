"""Shared .env loader invoked before Django resolves DJANGO_SETTINGS_MODULE."""
import os
import sys
from pathlib import Path

from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = BACKEND_DIR.parent


def load_project_env() -> None:
    """Load backend/.env (local overrides) and then repo-root .env without clobbering shell env."""
    if getattr(sys, "frozen", False) or os.environ.get("KODA_SKIP_PROJECT_ENV") == "1":
        return
    load_dotenv(BACKEND_DIR / ".env", override=False)
    load_dotenv(REPO_ROOT / ".env", override=False)
