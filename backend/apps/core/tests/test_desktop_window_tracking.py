"""The desktop launcher must notice when the last app window is closed (macOS)."""

from __future__ import annotations

import importlib.util
from pathlib import Path

LAUNCHER = Path(__file__).resolve().parents[4] / "desktop" / "koda_desktop.py"
_spec = importlib.util.spec_from_file_location("koda_desktop", LAUNCHER)
koda_desktop = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(koda_desktop)


def created(target_id: str, kind: str = "page") -> dict:
    return {
        "method": "Target.targetCreated",
        "params": {"targetInfo": {"targetId": target_id, "type": kind}},
    }


def destroyed(target_id: str) -> dict:
    return {"method": "Target.targetDestroyed", "params": {"targetId": target_id}}


def test_closing_the_only_window_is_reported() -> None:
    tracker = koda_desktop._WindowTracker()
    assert tracker.feed(created("w1")) is False
    assert tracker.feed(destroyed("w1")) is True


def test_nothing_is_reported_before_a_window_has_opened() -> None:
    tracker = koda_desktop._WindowTracker()
    assert tracker.feed({"id": 1, "result": {}}) is False
    assert tracker.feed(created("sw1", kind="service_worker")) is False
    assert tracker.feed(destroyed("sw1")) is False


def test_stays_open_while_any_window_remains() -> None:
    tracker = koda_desktop._WindowTracker()
    tracker.feed(created("w1"))
    tracker.feed(created("w2"))
    assert tracker.feed(destroyed("w1")) is False
    assert tracker.feed(destroyed("w2")) is True


def test_background_workers_do_not_keep_the_app_alive() -> None:
    tracker = koda_desktop._WindowTracker()
    tracker.feed(created("w1"))
    tracker.feed(created("sw1", kind="service_worker"))
    assert tracker.feed(destroyed("w1")) is True


def test_page_reload_or_unknown_messages_do_not_close() -> None:
    tracker = koda_desktop._WindowTracker()
    tracker.feed(created("w1"))
    assert tracker.feed({"method": "Target.targetInfoChanged", "params": {}}) is False
    assert tracker.feed({"method": "Something.else"}) is False
    assert tracker.feed(destroyed("unknown")) is False
