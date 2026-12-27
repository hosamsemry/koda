"""Declarative HTTP response assertion evaluator (zero user code execution)."""

from __future__ import annotations

import json
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Any

from apps.core.services.safe_regex import (
    MAX_PATTERN_LENGTH,
    RegexError,
    RegexTimeoutError,
    safe_search,
)
from apps.testing.models import AssertionOperator, AssertionTarget
from apps.testing.services.json_path import resolve_json_path


@dataclass
class AssertionSpec:
    target: str
    operator: str
    property: str = ""
    expected_value: str = ""
    enabled: bool = True


def _json_type_name(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, int):
        return "integer"
    if isinstance(value, float):
        return "number"
    if isinstance(value, str):
        return "string"
    if isinstance(value, list):
        return "array"
    if isinstance(value, dict):
        return "object"
    return type(value).__name__


def _to_number(value: Any) -> Decimal | None:
    if isinstance(value, bool) or value is None:
        return None
    try:
        if isinstance(value, int):
            num = Decimal(value)
        elif isinstance(value, float):
            num = Decimal(str(value))
        else:
            num = Decimal(str(value).strip())
    except (InvalidOperation, TypeError, ValueError):
        return None
    if not num.is_finite():
        return None
    return num


def _to_match_text(value: Any) -> str:
    """Serialize non-string JSON values as JSON (not Python repr) for text/regex matching."""
    if isinstance(value, str):
        return value
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (dict, list)):
        return json.dumps(value, separators=(",", ":"))
    return str(value)


def _stringify_actual(value: Any, found: bool) -> str:
    if not found:
        return "<missing>"
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (dict, list)):
        text = json.dumps(value, separators=(",", ":"))
        return text if len(text) <= 200 else f"{text[:197]}..."
    text = str(value)
    return text if len(text) <= 200 else f"{text[:197]}..."


class AssertionEvaluatorService:
    """Evaluates declarative assertions against an executed HTTP response."""

    @classmethod
    def evaluate_all(
        cls,
        assertions: list[AssertionSpec],
        *,
        status_code: int | None,
        response_headers: dict[str, str],
        response_body: str,
        response_time_ms: int,
        is_error: bool = False,
        error_message: str = "",
    ) -> list[dict[str, Any]]:
        enabled_specs = [a for a in assertions if a.enabled]
        if not enabled_specs:
            return []

        headers_lower = {k.lower(): v for k, v in (response_headers or {}).items()}
        parsed_json: Any = None
        json_parsed_ok = False
        if response_body and not is_error:
            try:
                parsed_json = json.loads(response_body)
                json_parsed_ok = True
            except ValueError:
                json_parsed_ok = False

        results: list[dict[str, Any]] = []
        for spec in enabled_specs:
            results.append(
                cls._evaluate_one(
                    spec=spec,
                    status_code=status_code,
                    headers_lower=headers_lower,
                    response_body=response_body,
                    response_time_ms=response_time_ms,
                    parsed_json=parsed_json,
                    json_parsed_ok=json_parsed_ok,
                    is_error=is_error,
                    error_message=error_message,
                )
            )
        return results

    @classmethod
    def _evaluate_one(
        cls,
        *,
        spec: AssertionSpec,
        status_code: int | None,
        headers_lower: dict[str, str],
        response_body: str,
        response_time_ms: int,
        parsed_json: Any,
        json_parsed_ok: bool,
        is_error: bool,
        error_message: str,
    ) -> dict[str, Any]:
        if is_error:
            return {
                "target": spec.target,
                "property": spec.property,
                "operator": spec.operator,
                "expected": spec.expected_value,
                "actual": "<network error>",
                "passed": False,
                "message": f"Request failed: {error_message or 'connection error'}",
            }

        found = False
        actual: Any = None

        if spec.target == AssertionTarget.STATUS_CODE:
            found = status_code is not None
            actual = status_code
        elif spec.target == AssertionTarget.RESPONSE_TIME:
            found = True
            actual = response_time_ms
        elif spec.target == AssertionTarget.HEADER:
            prop_key = spec.property.strip().lower()
            if prop_key in headers_lower:
                found = True
                actual = headers_lower[prop_key]
        elif spec.target == AssertionTarget.BODY:
            found = True
            actual = response_body
        elif spec.target == AssertionTarget.JSON_PATH:
            if json_parsed_ok:
                found, actual = resolve_json_path(parsed_json, spec.property)
            elif spec.operator == AssertionOperator.NOT_EXISTS:
                found, actual = False, None
            else:
                return {
                    "target": spec.target,
                    "property": spec.property,
                    "operator": spec.operator,
                    "expected": spec.expected_value,
                    "actual": "<non-JSON response>",
                    "passed": False,
                    "message": "Response body is not valid JSON.",
                }
        else:
            return {
                "target": spec.target,
                "property": spec.property,
                "operator": spec.operator,
                "expected": spec.expected_value,
                "actual": "<unsupported target>",
                "passed": False,
                "message": f"Unsupported assertion target '{spec.target}'.",
            }

        passed, message = cls._compare(found, actual, spec.operator, spec.expected_value)
        return {
            "target": spec.target,
            "property": spec.property,
            "operator": spec.operator,
            "expected": spec.expected_value,
            "actual": _stringify_actual(actual, found),
            "passed": passed,
            "message": message,
        }

    @staticmethod
    def _compare(found: bool, actual: Any, operator: str, expected: str) -> tuple[bool, str]:
        if operator == AssertionOperator.EXISTS:
            ok = found and actual is not None
            return ok, "Value exists." if ok else "Expected value to exist, but it was missing."

        if operator == AssertionOperator.NOT_EXISTS:
            ok = not found or actual is None
            return ok, "Value does not exist." if ok else "Expected value to be missing."

        if not found:
            return False, "Target value was not found in response."

        if operator == AssertionOperator.EQ:
            ok = _loose_equals(actual, expected)
            return ok, "Matched." if ok else f"Expected '{expected}', got '{actual}'."

        if operator == AssertionOperator.NEQ:
            ok = not _loose_equals(actual, expected)
            return ok, "Matched." if ok else f"Expected value not equal to '{expected}'."

        if operator in {
            AssertionOperator.GT,
            AssertionOperator.LT,
            AssertionOperator.GTE,
            AssertionOperator.LTE,
        }:
            a_num = _to_number(actual)
            e_num = _to_number(expected)
            if a_num is None or e_num is None:
                return (
                    False,
                    "Numeric comparison requires numbers "
                    f"(actual={actual!r}, expected={expected!r}).",
                )
            ops = {
                AssertionOperator.GT: a_num > e_num,
                AssertionOperator.LT: a_num < e_num,
                AssertionOperator.GTE: a_num >= e_num,
                AssertionOperator.LTE: a_num <= e_num,
            }
            ok = ops[operator]
            return ok, "Matched." if ok else f"Expected {a_num} {operator} {e_num}."

        if operator == AssertionOperator.CONTAINS:
            if isinstance(actual, list):
                ok = any(_loose_equals(item, expected) for item in actual)
            else:
                ok = expected in _to_match_text(actual)
            return ok, "Matched." if ok else f"Expected value to contain '{expected}'."

        if operator == AssertionOperator.NOT_CONTAINS:
            if isinstance(actual, list):
                ok = not any(_loose_equals(item, expected) for item in actual)
            else:
                ok = expected not in _to_match_text(actual)
            return ok, "Matched." if ok else f"Expected value not to contain '{expected}'."

        if operator == AssertionOperator.REGEX:
            if len(expected) > MAX_PATTERN_LENGTH:
                return False, "Regex pattern exceeds maximum allowed length (500 chars)."
            try:
                ok = safe_search(expected, _to_match_text(actual)) is not None
            except RegexError as exc:
                return False, f"Invalid regex pattern: {exc}"
            except RegexTimeoutError as exc:
                return False, str(exc)
            return ok, "Matched." if ok else f"Value did not match regex '{expected}'."

        if operator == AssertionOperator.TYPE_IS:
            actual_type = _json_type_name(actual)
            wanted = expected.strip().lower()
            # Treat "number" as matching both int and float
            ok = actual_type == wanted or (wanted == "number" and actual_type == "integer")
            return ok, "Matched." if ok else f"Expected type '{wanted}', got '{actual_type}'."

        return False, f"Unsupported operator '{operator}'."


def _loose_equals(actual: Any, expected: str) -> bool:
    """Compare JSON scalar or string cleanly against a string expected_value."""
    if isinstance(actual, bool):
        return str(actual).lower() == expected.strip().lower()
    if actual is None:
        return expected.strip().lower() in {"null", "none", ""}
    if isinstance(actual, (int, float)):
        a_num = _to_number(actual)
        e_num = _to_number(expected)
        if a_num is not None and e_num is not None:
            return a_num == e_num
    return str(actual) == expected
