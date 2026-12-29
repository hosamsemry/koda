from django.db.models.functions import Coalesce
from rest_framework import serializers

from apps.collections.models import ApiRequest
from apps.environments.models import Environment
from apps.testing.models import (
    Assertion,
    AssertionOperator,
    AssertionTarget,
    ExtractorSource,
    TestRun,
    TestStepResult,
    TestSuite,
    TestSuiteStep,
    VariableExtractor,
)


class AssertionSerializer(serializers.ModelSerializer):
    target = serializers.ChoiceField(choices=AssertionTarget.choices)
    operator = serializers.ChoiceField(choices=AssertionOperator.choices)

    class Meta:
        model = Assertion
        fields = [
            "id",
            "target",
            "property",
            "operator",
            "expected_value",
            "enabled",
            "position",
        ]
        read_only_fields = ["id"]


class VariableExtractorSerializer(serializers.ModelSerializer):
    source = serializers.ChoiceField(choices=ExtractorSource.choices)

    class Meta:
        model = VariableExtractor
        fields = [
            "id",
            "source",
            "expression",
            "target_variable",
            "is_secret",
            "enabled",
        ]
        read_only_fields = ["id"]


class RequestRulesSyncSerializer(serializers.Serializer):
    assertions = AssertionSerializer(many=True, required=False)
    extractors = VariableExtractorSerializer(many=True, required=False)


class TestSuiteStepInputSerializer(serializers.Serializer):
    id = serializers.UUIDField(required=False, allow_null=True)
    request = serializers.PrimaryKeyRelatedField(
        queryset=ApiRequest.objects.select_related("collection")
    )
    enabled = serializers.BooleanField(required=False, default=True)
    continue_on_failure = serializers.BooleanField(required=False, default=False)


class TestSuiteStepReadSerializer(serializers.ModelSerializer):
    request_name = serializers.CharField(source="request.name", read_only=True)
    request_method = serializers.CharField(source="request.method", read_only=True)
    request_url = serializers.CharField(source="request.url", read_only=True)
    assertion_count = serializers.SerializerMethodField()
    extractor_count = serializers.SerializerMethodField()
    assertions = serializers.SerializerMethodField()
    extractors = serializers.SerializerMethodField()
    referenced_vars = serializers.SerializerMethodField()

    class Meta:
        model = TestSuiteStep
        fields = [
            "id",
            "request",
            "request_name",
            "request_method",
            "request_url",
            "position",
            "enabled",
            "continue_on_failure",
            "assertion_count",
            "extractor_count",
            "assertions",
            "extractors",
            "referenced_vars",
        ]

    def get_assertion_count(self, obj: TestSuiteStep) -> int:
        return sum(1 for a in obj.request.assertions.all() if a.enabled)

    def get_extractor_count(self, obj: TestSuiteStep) -> int:
        return sum(1 for a in obj.request.extractors.all() if a.enabled)

    def get_assertions(self, obj: TestSuiteStep) -> list[dict]:
        return AssertionSerializer(obj.request.assertions.all(), many=True).data

    def get_extractors(self, obj: TestSuiteStep) -> list[dict]:
        return VariableExtractorSerializer(obj.request.extractors.all(), many=True).data

    def get_referenced_vars(self, obj: TestSuiteStep) -> list[str]:
        from apps.environments.services.resolver import VAR_PATTERN

        req = obj.request
        texts: list[str] = [req.url or "", req.body_raw or ""]
        for item in (req.query_params or []) + (req.headers or []) + (req.body_form or []):
            if isinstance(item, dict) and item.get("enabled", True):
                texts.append(str(item.get("key", "")))
                texts.append(str(item.get("value", "")))
        for assertion in req.assertions.all():
            if assertion.enabled and assertion.expected_value:
                texts.append(assertion.expected_value)
        seen: list[str] = []
        for txt in texts:
            for match in VAR_PATTERN.finditer(txt):
                var_name = match.group(1)
                if var_name not in seen:
                    seen.append(var_name)
        return seen


class TestRunSummarySerializer(serializers.ModelSerializer):
    test_suite_name = serializers.CharField(source="test_suite.name", read_only=True)
    environment_name = serializers.CharField(
        source="environment.name", read_only=True, default=None
    )

    class Meta:
        model = TestRun
        fields = [
            "id",
            "test_suite",
            "test_suite_name",
            "environment",
            "environment_name",
            "trigger",
            "status",
            "total_steps",
            "passed_steps",
            "failed_steps",
            "skipped_steps",
            "total_duration_ms",
            "started_at",
            "finished_at",
            "created_at",
        ]


class TestStepResultSerializer(serializers.ModelSerializer):
    class Meta:
        model = TestStepResult
        fields = [
            "id",
            "step",
            "history",
            "request_name",
            "method",
            "resolved_url",
            "status",
            "status_code",
            "response_time_ms",
            "assertion_results",
            "extracted_var_names",
            "extraction_warnings",
            "error_message",
            "position",
        ]


class TestRunDetailSerializer(TestRunSummarySerializer):
    step_results = TestStepResultSerializer(many=True, read_only=True)

    class Meta(TestRunSummarySerializer.Meta):
        fields = [*TestRunSummarySerializer.Meta.fields, "step_results"]


class TestSuiteSerializer(serializers.ModelSerializer):
    name = serializers.CharField(max_length=160, trim_whitespace=True)
    steps = TestSuiteStepInputSerializer(many=True, required=False, write_only=True)
    latest_run = serializers.SerializerMethodField()

    class Meta:
        model = TestSuite
        fields = [
            "id",
            "workspace",
            "environment",
            "name",
            "description",
            "stop_on_failure",
            "schedule_enabled",
            "cron_expression",
            "steps",
            "latest_run",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]

    def validate_name(self, value: str) -> str:
        if not value.strip():
            raise serializers.ValidationError("Test suite name cannot be blank.")
        return value.strip()

    def get_latest_run(self, obj: TestSuite) -> dict | None:
        latest_runs_map = self.context.get("latest_runs_map")
        if latest_runs_map is not None:
            latest = latest_runs_map.get(str(obj.id))
        else:
            latest = (
                obj.runs.select_related("test_suite", "environment")
                .order_by(Coalesce("started_at", "created_at").desc(), "-created_at")
                .first()
            )
        return TestRunSummarySerializer(latest).data if latest else None

    def to_representation(self, instance: TestSuite) -> dict:
        data = super().to_representation(instance)
        if hasattr(instance, "prefetched_steps"):
            steps_list = instance.prefetched_steps
        else:
            steps_list = (
                instance.steps.select_related("request")
                .prefetch_related("request__assertions", "request__extractors")
                .order_by("position", "created_at")
            )
        data["steps"] = TestSuiteStepReadSerializer(steps_list, many=True).data
        return data


class RunTestSuiteInputSerializer(serializers.Serializer):
    environment_id = serializers.PrimaryKeyRelatedField(
        queryset=Environment.objects.all(),
        source="environment",
        required=False,
        allow_null=True,
    )
    run_async = serializers.BooleanField(required=False, default=False)
