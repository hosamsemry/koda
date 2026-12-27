from datetime import UTC, datetime
from pathlib import Path

from apps.core.scheduler import cron_matches
from config import runtime


def test_resolve_database_explicit_engines(monkeypatch, tmp_path: Path):
    monkeypatch.delenv("DATABASE_URL", raising=False)

    monkeypatch.setenv("DB_ENGINE", "sqlite")
    monkeypatch.setenv("SQLITE_PATH", str(tmp_path / "custom.sqlite3"))
    label, cfg = runtime.resolve_database_config(tmp_path)
    assert label == "sqlite"
    assert cfg["ENGINE"] == "django.db.backends.sqlite3"
    assert cfg["NAME"].endswith("custom.sqlite3")

    monkeypatch.setenv("DB_ENGINE", "mysql")
    monkeypatch.setenv("MYSQL_DB", "koda_mysql")
    label, cfg = runtime.resolve_database_config(tmp_path)
    assert label == "mysql"
    assert cfg["ENGINE"] == "django.db.backends.mysql"
    assert cfg["NAME"] == "koda_mysql"

    monkeypatch.setenv("DB_ENGINE", "mssql")
    monkeypatch.setenv("MSSQL_DB", "koda_sqlserver")
    label, cfg = runtime.resolve_database_config(tmp_path)
    assert label == "mssql"
    assert cfg["ENGINE"] == "mssql"
    assert cfg["NAME"] == "koda_sqlserver"


def test_resolve_database_auto_falls_back_to_sqlite(monkeypatch, tmp_path: Path):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setenv("DB_ENGINE", "auto")
    monkeypatch.setattr(runtime, "_tcp_reachable", lambda host, port, timeout=0.25: False)

    label, cfg = runtime.resolve_database_config(tmp_path)
    assert label == "sqlite"
    assert cfg["ENGINE"] == "django.db.backends.sqlite3"
    assert cfg["NAME"] == str(tmp_path / "koda.sqlite3")


def test_resolve_database_url_parsing(monkeypatch, tmp_path: Path):
    monkeypatch.setenv("DATABASE_URL", "postgresql://u:p@db.local:5432/koda_prod")
    label, cfg = runtime.resolve_database_config(tmp_path)
    assert label == "postgresql"
    assert cfg["HOST"] == "db.local"
    assert cfg["NAME"] == "koda_prod"


def test_resolve_redis_availability_modes(monkeypatch):
    monkeypatch.setenv("USE_REDIS", "false")
    assert runtime.resolve_redis_availability("redis://127.0.0.1:6379/0") is False

    monkeypatch.setenv("USE_REDIS", "true")
    assert runtime.resolve_redis_availability("redis://127.0.0.1:6379/0") is True

    monkeypatch.setenv("USE_REDIS", "auto")
    monkeypatch.setattr(runtime, "_tcp_reachable", lambda host, port, timeout=0.25: False)
    assert runtime.resolve_redis_availability("redis://127.0.0.1:6379/0") is False


def test_cron_matches_standard_expressions():
    # 2026-12-27 is a Sunday (weekday() == 6 -> cron_dow == 0)
    sunday_14_30 = datetime(2026, 12, 27, 14, 30, tzinfo=UTC)
    assert cron_matches("* * * * *", sunday_14_30) is True
    assert cron_matches("*/15 14 * * *", sunday_14_30) is True
    assert cron_matches("30 14 * * 0", sunday_14_30) is True
    assert cron_matches("30 14 * * 7", sunday_14_30) is True
    assert cron_matches("0 14 * * *", sunday_14_30) is False
    assert cron_matches("30 14 * * 1-5", sunday_14_30) is False
    assert cron_matches("invalid", sunday_14_30) is False


def test_serve_spa_asset_serves_files_and_blocks_traversal(settings, tmp_path: Path):
    import pytest
    from django.http import Http404
    from django.test import RequestFactory

    from apps.core.views import serve_spa_asset

    (tmp_path / "index.html").write_text("<title>Koda</title>", encoding="utf-8")
    assets = tmp_path / "assets"
    assets.mkdir()
    (assets / "app.js").write_text("console.log('koda');", encoding="utf-8")
    outside = tmp_path.parent / "secret.txt"
    outside.write_text("top-secret", encoding="utf-8")

    settings.KODA_FRONTEND_DIST_DIR = str(tmp_path)
    rf = RequestFactory()

    res_index = serve_spa_asset(rf.get("/"), "")
    assert res_index.status_code == 200
    assert b"<title>Koda</title>" in res_index.content
    assert res_index["Cache-Control"] == "no-store"

    res_js = serve_spa_asset(rf.get("/assets/app.js"), "assets/app.js")
    assert res_js.status_code == 200
    assert "javascript" in res_js["Content-Type"]

    # SPA client-side route falls back to index.html
    res_spa = serve_spa_asset(rf.get("/workspaces/123"), "workspaces/123")
    assert res_spa.status_code == 200
    assert b"<title>Koda</title>" in res_spa.content

    # Path traversal blocked
    with pytest.raises(Http404):
        serve_spa_asset(rf.get("/../secret.txt"), "../secret.txt")

