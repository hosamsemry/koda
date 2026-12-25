"""Safe, zero-eval JSONPath / dot-notation extractor for assertions and chaining."""

from __future__ import annotations

import re
from typing import Any

_TOKEN_RE = re.compile(
    r"""
    \.([A-Za-z0-9_\-$]+)            # .field
    |\[\s*(-?\d+)\s*\]              # [0] or [-1]
    |\[\s*'([^']+)'\s*\]            # ['quoted.key']
    |\[\s*"([^"]+)"\s*\]            # ["quoted.key"]
    """,
    re.VERBOSE,
)


def resolve_json_path(data: Any, path: str) -> tuple[bool, Any]:
    """
    Resolve simple JSONPath expressions safely without eval:
      - "$" -> root
      - "$.data.token" or "data.token"
      - "$.items[0].id", "$.items[-1].name"
      - "$.items.length" -> len(items) when items is a list or str
      - "$['content-type']"
    Returns (found, value).
    """
    expr = (path or "").strip()
    if not expr:
        return False, None
    if expr == "$":
        return True, data

    if expr.startswith("$"):
        expr = expr[1:]
    elif not expr.startswith(".") and not expr.startswith("["):
        expr = f".{expr}"

    tokens: list[tuple[str, Any]] = []
    pos = 0
    for match in _TOKEN_RE.finditer(expr):
        if match.start() != pos:
            return False, None
        pos = match.end()
        if match.group(1) is not None:
            tokens.append(("key", match.group(1)))
        elif match.group(2) is not None:
            tokens.append(("index", int(match.group(2))))
        elif match.group(3) is not None:
            tokens.append(("key", match.group(3)))
        elif match.group(4) is not None:
            tokens.append(("key", match.group(4)))

    if pos != len(expr):
        return False, None

    current = data
    for kind, token in tokens:
        if kind == "key":
            if isinstance(current, dict) and token in current:
                current = current[token]
            elif token == "length" and isinstance(current, (list, str, dict)):
                current = len(current)
            else:
                return False, None
        else:
            if isinstance(current, list) and -len(current) <= token < len(current):
                current = current[token]
            else:
                return False, None

    return True, current
