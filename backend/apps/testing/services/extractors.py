"""Declarative post-response variable extraction for chained test steps."""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

from apps.core.services.safe_regex import (
    MAX_PATTERN_LENGTH,
    RegexError,
    RegexTimeoutError,
    safe_search,
)
from apps.testing.models import ExtractorSource
from apps.testing.services.json_path import resolve_json_path


@dataclass
class ExtractorSpec:
    source: str
    expression: str
    target_variable: str
    is_secret: bool = False
    enabled: bool = True


@dataclass
class ExtractionOutcome:
    runtime_variables: dict[str, tuple[str, bool]]
    extracted_names: list[str]
    warnings: list[str]


class VariableExtractorService:
    """Extracts runtime variables from an HTTP response for downstream chained requests."""

    @staticmethod
    def extract(
        extractors: list[ExtractorSpec],
        *,
        status_code: int | None,
        response_headers: dict[str, str],
        response_body: str,
    ) -> ExtractionOutcome:
        runtime_vars: dict[str, tuple[str, bool]] = {}
        extracted_names: list[str] = []
        warnings: list[str] = []

        enabled = [e for e in extractors if e.enabled and e.target_variable.strip()]
        if not enabled:
            return ExtractionOutcome(runtime_vars, extracted_names, warnings)

        headers_lower = {k.lower(): v for k, v in (response_headers or {}).items()}
        parsed_json: Any = None
        json_ok = False
        if response_body:
            try:
                parsed_json = json.loads(response_body)
                json_ok = True
            except ValueError:
                json_ok = False

        for spec in enabled:
            var_name = spec.target_variable.strip()
            found = False
            value: Any = None

            if spec.source == ExtractorSource.STATUS_CODE:
                if status_code is not None:
                    found = True
                    value = str(status_code)
            elif spec.source == ExtractorSource.HEADER:
                h_key = spec.expression.strip().lower()
                if h_key in headers_lower:
                    found = True
                    value = headers_lower[h_key]
            elif spec.source == ExtractorSource.JSON_PATH:
                if json_ok:
                    found, value = resolve_json_path(parsed_json, spec.expression)
                else:
                    warnings.append(
                        f"Extractor '{var_name}' skipped: response body is not valid JSON."
                    )
                    continue
            elif spec.source == ExtractorSource.REGEX:
                if len(spec.expression) > MAX_PATTERN_LENGTH:
                    warnings.append(
                        f"Extractor '{var_name}' skipped: regex exceeds 500 character limit."
                    )
                    continue
                try:
                    match = safe_search(spec.expression, response_body or "")
                except RegexError as exc:
                    warnings.append(f"Extractor '{var_name}' has invalid regex: {exc}")
                    continue
                except RegexTimeoutError as exc:
                    warnings.append(f"Extractor '{var_name}' skipped: {exc}")
                    continue
                if match is not None:
                    found = True
                    groups = match.groups()
                    value = (
                        next((g for g in groups if g is not None), match.group(0))
                        if groups
                        else match.group(0)
                    )

            if found and value is not None:
                if isinstance(value, (dict, list)):
                    str_val = json.dumps(value, separators=(",", ":"))
                elif isinstance(value, bool):
                    str_val = "true" if value else "false"
                else:
                    str_val = str(value)
                runtime_vars[var_name] = (str_val, spec.is_secret)
                extracted_names.append(var_name)
            else:
                warnings.append(
                    f"Extractor '{var_name}' did not match ({spec.source}: {spec.expression})."
                )

        return ExtractionOutcome(runtime_vars, extracted_names, warnings)
