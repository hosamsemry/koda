"""Time-limited regular expression matching for user-supplied patterns.

The standard `re` module backtracks without bound and holds the GIL while it does, so a
pattern like `^(a+)+$` can freeze every thread in the process for minutes. The `regex`
engine accepts the same syntax, supports a timeout, and releases the GIL while matching.
"""

from __future__ import annotations

import regex
from django.conf import settings

MAX_PATTERN_LENGTH = 500
MAX_SUBJECT_LENGTH = 262_144

RegexError = regex.error


class RegexTimeoutError(Exception):
    """Raised when a pattern does not finish matching within the time limit."""


def regex_timeout_seconds() -> float:
    return max(0.05, getattr(settings, "KODA_REGEX_TIMEOUT_MS", 1_000) / 1000.0)


def safe_search(pattern: str, text: str, *, timeout: float | None = None) -> regex.Match | None:
    """`re.search` with a hard time limit. Raises RegexError or RegexTimeoutError."""
    limit = regex_timeout_seconds() if timeout is None else timeout
    compiled = regex.compile(pattern)
    try:
        return compiled.search(text[:MAX_SUBJECT_LENGTH], timeout=limit)
    except TimeoutError as exc:
        raise RegexTimeoutError(
            f"Regex did not finish within {int(limit * 1000)} ms; "
            "simplify the pattern (nested quantifiers are the usual cause)."
        ) from exc
