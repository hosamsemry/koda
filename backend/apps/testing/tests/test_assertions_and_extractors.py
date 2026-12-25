import json

from apps.testing.models import AssertionOperator, AssertionTarget, ExtractorSource
from apps.testing.services.assertions import AssertionEvaluatorService, AssertionSpec
from apps.testing.services.extractors import ExtractorSpec, VariableExtractorService
from apps.testing.services.json_path import resolve_json_path


def test_json_path_resolution_nested_array_length_and_quoted():
    payload = {
        "user": {"id": 42, "roles": ["admin", "dev"]},
        "meta": {"x-trace-id": "abc-1"},
    }
    assert resolve_json_path(payload, "$.user.id") == (True, 42)
    assert resolve_json_path(payload, "user.roles[0]") == (True, "admin")
    assert resolve_json_path(payload, "$.user.roles[-1]") == (True, "dev")
    assert resolve_json_path(payload, "$.user.roles.length") == (True, 2)
    assert resolve_json_path(payload, "$.meta['x-trace-id']") == (True, "abc-1")
    assert resolve_json_path(payload, "$.user.missing") == (False, None)
    assert resolve_json_path(payload, "$.user.roles[99]") == (False, None)


def test_assertion_operator_matrix():
    body = json.dumps(
        {
            "status": "ok",
            "count": 10,
            "active": True,
            "items": ["alpha", "beta"],
            "token": "tok_99123",
        }
    )
    specs = [
        AssertionSpec(AssertionTarget.STATUS_CODE, AssertionOperator.EQ, expected_value="200"),
        AssertionSpec(AssertionTarget.RESPONSE_TIME, AssertionOperator.LT, expected_value="500"),
        AssertionSpec(
            AssertionTarget.HEADER,
            AssertionOperator.CONTAINS,
            property="Content-Type",
            expected_value="application/json",
        ),
        AssertionSpec(
            AssertionTarget.JSON_PATH,
            AssertionOperator.EQ,
            property="$.status",
            expected_value="ok",
        ),
        AssertionSpec(
            AssertionTarget.JSON_PATH,
            AssertionOperator.GTE,
            property="$.count",
            expected_value="10",
        ),
        AssertionSpec(
            AssertionTarget.JSON_PATH,
            AssertionOperator.TYPE_IS,
            property="$.items",
            expected_value="array",
        ),
        AssertionSpec(
            AssertionTarget.JSON_PATH,
            AssertionOperator.CONTAINS,
            property="$.items",
            expected_value="beta",
        ),
        AssertionSpec(
            AssertionTarget.JSON_PATH,
            AssertionOperator.REGEX,
            property="$.token",
            expected_value=r"^tok_\d+$",
        ),
        AssertionSpec(
            AssertionTarget.JSON_PATH,
            AssertionOperator.EXISTS,
            property="$.active",
        ),
        AssertionSpec(
            AssertionTarget.JSON_PATH,
            AssertionOperator.NOT_EXISTS,
            property="$.nonexistent",
        ),
        AssertionSpec(
            AssertionTarget.BODY,
            AssertionOperator.NOT_CONTAINS,
            expected_value="FATAL",
        ),
        # Intentionally failing assertion
        AssertionSpec(
            AssertionTarget.JSON_PATH,
            AssertionOperator.GT,
            property="$.count",
            expected_value="100",
        ),
    ]

    results = AssertionEvaluatorService.evaluate_all(
        specs,
        status_code=200,
        response_headers={"content-type": "application/json; charset=utf-8"},
        response_body=body,
        response_time_ms=120,
    )

    assert len(results) == 12
    assert all(r["passed"] for r in results[:-1])
    assert results[-1]["passed"] is False


def test_assertion_handles_non_json_and_invalid_regex():
    results = AssertionEvaluatorService.evaluate_all(
        [
            AssertionSpec(AssertionTarget.JSON_PATH, AssertionOperator.EXISTS, property="$.a"),
            AssertionSpec(
                AssertionTarget.BODY, AssertionOperator.REGEX, expected_value="[unclosed"
            ),
        ],
        status_code=200,
        response_headers={},
        response_body="<html>plain</html>",
        response_time_ms=15,
    )
    assert results[0]["passed"] is False
    assert "not valid JSON" in results[0]["message"]
    assert results[1]["passed"] is False
    assert "Invalid regex" in results[1]["message"]


def test_variable_extractors_all_sources():
    outcome = VariableExtractorService.extract(
        [
            ExtractorSpec(ExtractorSource.JSON_PATH, "$.auth.token", "jwt_token", is_secret=True),
            ExtractorSpec(ExtractorSource.HEADER, "X-Request-Id", "req_id", is_secret=False),
            ExtractorSpec(ExtractorSource.STATUS_CODE, "", "last_status"),
            ExtractorSpec(ExtractorSource.REGEX, r'"id":\s*(\d+)', "user_id"),
        ],
        status_code=201,
        response_headers={"x-request-id": "trace-777"},
        response_body='{"id": 55, "auth": {"token": "secret-jwt-abc"}}',
    )
    assert outcome.runtime_variables["jwt_token"] == ("secret-jwt-abc", True)
    assert outcome.runtime_variables["req_id"] == ("trace-777", False)
    assert outcome.runtime_variables["last_status"] == ("201", False)
    assert outcome.runtime_variables["user_id"] == ("55", False)
    assert outcome.extracted_names == ["jwt_token", "req_id", "last_status", "user_id"]
    assert outcome.warnings == []
