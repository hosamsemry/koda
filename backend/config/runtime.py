"""Runtime auto-detection for database, cache, and Celery/standalone execution.

Allows Koda to run out of the box with zero external services (SQLite + LocMemCache
+ built-in in-process scheduler) while seamlessly using PostgreSQL, MySQL, SQL Server,
and Redis + Celery whenever configured or available.
"""
from __future__ import annotations

import importlib.util
import os
import socket
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse


def _tcp_reachable(host: str, port: int, timeout: float = 0.25) -> bool:
    """Fast non-blocking-style TCP probe used in `auto` mode."""
    if not host or port <= 0:
        return False
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def _module_available(module_name: str) -> bool:
    return importlib.util.find_spec(module_name) is not None


def _ensure_mysql_driver() -> bool:
    if _module_available("MySQLdb"):
        return True
    if _module_available("pymysql"):
        import pymysql  # type: ignore[import-not-found]

        pymysql.install_as_MySQLdb()
        return True
    return False


def _sqlite_config(base_dir: Path, path_override: str | None = None) -> dict[str, Any]:
    raw_path = (
        path_override if path_override is not None else os.getenv("SQLITE_PATH", "")
    ).strip()
    if raw_path == ":memory:" or raw_path.startswith("file::memory:"):
        db_name = raw_path
    else:
        db_path = Path(raw_path) if raw_path else (base_dir / "koda.sqlite3")
        if not db_path.is_absolute():
            db_path = base_dir / db_path
        db_path.parent.mkdir(parents=True, exist_ok=True)
        db_name = str(db_path)
    return {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": db_name,
        "OPTIONS": {
            "timeout": 20,
            # Take the write lock when a transaction begins. With the default (DEFERRED)
            # a transaction that reads first and writes later fails immediately with
            # "database is locked" if another writer got in between; the busy timeout
            # does not apply to that upgrade.
            "transaction_mode": "IMMEDIATE",
        },
    }


def _postgres_config() -> dict[str, Any]:
    return {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": os.getenv("POSTGRES_DB", "getman"),
        "USER": os.getenv("POSTGRES_USER", "getman"),
        "PASSWORD": os.getenv("POSTGRES_PASSWORD", "getman_dev_password"),
        "HOST": os.getenv("POSTGRES_HOST", "127.0.0.1"),
        "PORT": os.getenv("POSTGRES_PORT", "5432"),
        "CONN_MAX_AGE": int(os.getenv("POSTGRES_CONN_MAX_AGE", "60")),
        "CONN_HEALTH_CHECKS": True,
    }


def _mysql_config() -> dict[str, Any]:
    _ensure_mysql_driver()
    return {
        "ENGINE": "django.db.backends.mysql",
        "NAME": os.getenv("MYSQL_DB", "koda"),
        "USER": os.getenv("MYSQL_USER", "root"),
        "PASSWORD": os.getenv("MYSQL_PASSWORD", ""),
        "HOST": os.getenv("MYSQL_HOST", "127.0.0.1"),
        "PORT": os.getenv("MYSQL_PORT", "3306"),
        "CONN_MAX_AGE": int(os.getenv("DB_CONN_MAX_AGE", "60")),
        "CONN_HEALTH_CHECKS": True,
        "OPTIONS": {
            "charset": "utf8mb4",
        },
    }


def _mssql_config() -> dict[str, Any]:
    return {
        "ENGINE": "mssql",
        "NAME": os.getenv("MSSQL_DB", "koda"),
        "USER": os.getenv("MSSQL_USER", "sa"),
        "PASSWORD": os.getenv("MSSQL_PASSWORD", ""),
        "HOST": os.getenv("MSSQL_HOST", "127.0.0.1"),
        "PORT": os.getenv("MSSQL_PORT", "1433"),
        "CONN_MAX_AGE": int(os.getenv("DB_CONN_MAX_AGE", "60")),
        "OPTIONS": {
            "driver": os.getenv("MSSQL_DRIVER", "ODBC Driver 18 for SQL Server"),
            "extra_params": os.getenv("MSSQL_EXTRA_PARAMS", "TrustServerCertificate=yes"),
        },
    }


def _parse_database_url(url: str, base_dir: Path) -> tuple[str, dict[str, Any]]:
    parsed = urlparse(url)
    scheme = (parsed.scheme or "").lower()
    if scheme in ("postgres", "postgresql"):
        return "postgresql", {
            "ENGINE": "django.db.backends.postgresql",
            "NAME": unquote(parsed.path.lstrip("/")) or "koda",
            "USER": unquote(parsed.username or ""),
            "PASSWORD": unquote(parsed.password or ""),
            "HOST": parsed.hostname or "127.0.0.1",
            "PORT": str(parsed.port or 5432),
            "CONN_MAX_AGE": int(os.getenv("POSTGRES_CONN_MAX_AGE", "60")),
            "CONN_HEALTH_CHECKS": True,
        }
    if scheme in ("mysql", "mariadb"):
        _ensure_mysql_driver()
        return "mysql", {
            "ENGINE": "django.db.backends.mysql",
            "NAME": unquote(parsed.path.lstrip("/")) or "koda",
            "USER": unquote(parsed.username or ""),
            "PASSWORD": unquote(parsed.password or ""),
            "HOST": parsed.hostname or "127.0.0.1",
            "PORT": str(parsed.port or 3306),
            "CONN_MAX_AGE": int(os.getenv("DB_CONN_MAX_AGE", "60")),
            "CONN_HEALTH_CHECKS": True,
            "OPTIONS": {"charset": "utf8mb4"},
        }
    if scheme in ("mssql", "sqlserver"):
        return "mssql", {
            "ENGINE": "mssql",
            "NAME": unquote(parsed.path.lstrip("/")) or "koda",
            "USER": unquote(parsed.username or ""),
            "PASSWORD": unquote(parsed.password or ""),
            "HOST": parsed.hostname or "127.0.0.1",
            "PORT": str(parsed.port or 1433),
            "OPTIONS": {
                "driver": os.getenv("MSSQL_DRIVER", "ODBC Driver 18 for SQL Server"),
                "extra_params": os.getenv("MSSQL_EXTRA_PARAMS", "TrustServerCertificate=yes"),
            },
        }
    if scheme in ("sqlite", "sqlite3"):
        if parsed.netloc:
            path = unquote(parsed.netloc + parsed.path)
        else:
            path = unquote(parsed.path)
            if path.startswith("/"):
                path = path[1:]
        return "sqlite", _sqlite_config(base_dir, path or None)
    raise ValueError(f"Unsupported DATABASE_URL scheme: {scheme!r}")


def resolve_database_config(base_dir: Path) -> tuple[str, dict[str, Any]]:
    """Return `(engine_label, django_db_dict)` for `DATABASES['default']`."""
    database_url = os.getenv("DATABASE_URL", "").strip()
    if database_url:
        return _parse_database_url(database_url, base_dir)

    engine = os.getenv("DB_ENGINE", "auto").strip().lower()
    if engine in ("postgres", "postgresql"):
        return "postgresql", _postgres_config()
    if engine in ("mysql", "mariadb"):
        return "mysql", _mysql_config()
    if engine in ("mssql", "sqlserver"):
        return "mssql", _mssql_config()
    if engine in ("sqlite", "sqlite3"):
        return "sqlite", _sqlite_config(base_dir)

    # Auto-detection order: PostgreSQL -> MySQL -> SQL Server -> SQLite fallback
    pg_host = os.getenv("POSTGRES_HOST", "127.0.0.1")
    pg_port = int(os.getenv("POSTGRES_PORT", "5432"))
    if _module_available("psycopg") and _tcp_reachable(pg_host, pg_port):
        return "postgresql", _postgres_config()

    mysql_host = os.getenv("MYSQL_HOST", "").strip()
    mysql_db = os.getenv("MYSQL_DB", "").strip()
    if (mysql_host or mysql_db) and _ensure_mysql_driver():
        host = mysql_host or "127.0.0.1"
        port = int(os.getenv("MYSQL_PORT", "3306"))
        if _tcp_reachable(host, port):
            return "mysql", _mysql_config()

    mssql_host = os.getenv("MSSQL_HOST", "").strip()
    mssql_db = os.getenv("MSSQL_DB", "").strip()
    if (mssql_host or mssql_db) and _module_available("mssql"):
        host = mssql_host or "127.0.0.1"
        port = int(os.getenv("MSSQL_PORT", "1433"))
        if _tcp_reachable(host, port):
            return "mssql", _mssql_config()

    return "sqlite", _sqlite_config(base_dir)


def resolve_redis_availability(redis_url: str) -> bool:
    """Determine whether Redis should be used (`USE_REDIS=auto|true|false`)."""
    mode = os.getenv("USE_REDIS", "auto").strip().lower()
    if mode in ("0", "false", "no", "off"):
        return False
    if mode in ("1", "true", "yes", "on"):
        return True

    if not _module_available("django_redis") or not _module_available("redis"):
        return False

    parsed = urlparse(redis_url)
    host = parsed.hostname or "127.0.0.1"
    port = parsed.port or 6379
    return _tcp_reachable(host, port)
