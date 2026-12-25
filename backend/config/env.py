"""Shared .env loader invoked before Django resolves DJANGO_SETTINGS_MODULE."""
from pathlib import Path

from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = BACKEND_DIR.parent


def load_project_env() -> None:
    """Load backend/.env (local overrides) and then repo-root .env without clobbering shell env."""
    load_dotenv(BACKEND_DIR / ".env", override=False)
    load_dotenv(REPO_ROOT / ".env", override=False)
