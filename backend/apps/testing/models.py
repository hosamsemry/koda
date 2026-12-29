from django.db import models
from django_celery_beat.models import PeriodicTask

from apps.collections.models import ApiRequest
from apps.core.models import TimeStampedModel
from apps.environments.models import Environment
from apps.workspaces.models import Workspace


class AssertionTarget(models.TextChoices):
    STATUS_CODE = "status_code", "Status Code"
    HEADER = "header", "Response Header"
    JSON_PATH = "json_path", "JSON Path"
    RESPONSE_TIME = "response_time", "Response Time (ms)"
    BODY = "body", "Response Body"


class AssertionOperator(models.TextChoices):
    EQ = "eq", "Equals"
    NEQ = "neq", "Not Equals"
    GT = "gt", "Greater Than"
    LT = "lt", "Less Than"
    GTE = "gte", "Greater Than or Equal"
    LTE = "lte", "Less Than or Equal"
    CONTAINS = "contains", "Contains"
    NOT_CONTAINS = "not_contains", "Does Not Contain"
    EXISTS = "exists", "Exists"
    NOT_EXISTS = "not_exists", "Does Not Exist"
    REGEX = "regex", "Matches Regex"
    TYPE_IS = "type_is", "Type Is"


class ExtractorSource(models.TextChoices):
    JSON_PATH = "json_path", "JSON Path"
    HEADER = "header", "Response Header"
    STATUS_CODE = "status_code", "Status Code"
    REGEX = "regex", "Body Regex"


class Assertion(TimeStampedModel):
    """Declarative response validation rule attached to a saved API request."""

    request = models.ForeignKey(
        ApiRequest,
        on_delete=models.CASCADE,
        related_name="assertions",
    )
    target = models.CharField(max_length=20, choices=AssertionTarget.choices)
    property = models.CharField(max_length=255, blank=True, default="")
    operator = models.CharField(max_length=20, choices=AssertionOperator.choices)
    expected_value = models.TextField(blank=True, default="")
    enabled = models.BooleanField(default=True)
    position = models.PositiveIntegerField(default=0)

    class Meta:
        ordering = ["position", "created_at"]
        indexes = [
            models.Index(fields=["request", "position"], name="asrt_req_pos_idx"),
        ]

    def __str__(self) -> str:
        return f"{self.target} {self.operator} {self.expected_value}"


class VariableExtractor(TimeStampedModel):
    """Declarative post-response extraction rule for chaining requests in test suites."""

    request = models.ForeignKey(
        ApiRequest,
        on_delete=models.CASCADE,
        related_name="extractors",
    )
    source = models.CharField(max_length=20, choices=ExtractorSource.choices)
    expression = models.CharField(max_length=255, blank=True, default="")
    target_variable = models.CharField(max_length=160)
    is_secret = models.BooleanField(default=False)
    enabled = models.BooleanField(default=True)

    class Meta:
        ordering = ["created_at"]
        indexes = [
            models.Index(fields=["request"], name="extr_req_idx"),
        ]

    def __str__(self) -> str:
        return f"{self.source}({self.expression}) -> {self.target_variable}"


class TestSuite(TimeStampedModel):
    """Ordered collection of requests executed sequentially with optional Celery schedule."""

    __test__ = False

    workspace = models.ForeignKey(
        Workspace,
        on_delete=models.CASCADE,
        related_name="test_suites",
    )
    environment = models.ForeignKey(
        Environment,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="test_suites",
    )
    name = models.CharField(max_length=160)
    description = models.TextField(blank=True, default="")
    stop_on_failure = models.BooleanField(default=False)
    schedule_enabled = models.BooleanField(default=False, db_index=True)
    cron_expression = models.CharField(max_length=100, blank=True, default="")
    periodic_task = models.OneToOneField(
        PeriodicTask,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="getman_test_suite",
    )

    class Meta:
        ordering = ["name", "created_at"]
        indexes = [
            models.Index(fields=["workspace", "created_at"], name="suite_ws_created_idx"),
        ]

    def __str__(self) -> str:
        return self.name


class TestSuiteStep(TimeStampedModel):
    """Ordered reference to an ApiRequest inside a TestSuite."""

    __test__ = False

    test_suite = models.ForeignKey(
        TestSuite,
        on_delete=models.CASCADE,
        related_name="steps",
    )
    request = models.ForeignKey(
        ApiRequest,
        on_delete=models.CASCADE,
        related_name="suite_steps",
    )
    position = models.PositiveIntegerField(default=0)
    enabled = models.BooleanField(default=True)
    continue_on_failure = models.BooleanField(default=False)

    class Meta:
        ordering = ["position", "created_at"]
        indexes = [
            models.Index(fields=["test_suite", "position"], name="step_suite_pos_idx"),
        ]

    def __str__(self) -> str:
        return f"{self.test_suite.name} #{self.position}: {self.request.name}"


class TestRunStatus(models.TextChoices):
    __test__ = False
    PENDING = "pending", "Pending"
    RUNNING = "running", "Running"
    PASSED = "passed", "Passed"
    FAILED = "failed", "Failed"
    ERROR = "error", "Error"
    SKIPPED = "skipped", "Skipped"


class TestRunTrigger(models.TextChoices):
    __test__ = False
    MANUAL = "manual", "Manual"
    SCHEDULED = "scheduled", "Scheduled"


class TestRun(TimeStampedModel):
    """Execution summary for one run of a TestSuite."""

    __test__ = False

    test_suite = models.ForeignKey(
        TestSuite,
        on_delete=models.CASCADE,
        related_name="runs",
    )
    environment = models.ForeignKey(
        Environment,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="test_runs",
    )
    trigger = models.CharField(
        max_length=20,
        choices=TestRunTrigger.choices,
        default=TestRunTrigger.MANUAL,
    )
    status = models.CharField(
        max_length=20,
        choices=TestRunStatus.choices,
        default=TestRunStatus.PENDING,
        db_index=True,
    )
    total_steps = models.PositiveIntegerField(default=0)
    passed_steps = models.PositiveIntegerField(default=0)
    failed_steps = models.PositiveIntegerField(default=0)
    skipped_steps = models.PositiveIntegerField(default=0)
    total_duration_ms = models.PositiveIntegerField(default=0)
    started_at = models.DateTimeField(null=True, blank=True, db_index=True)
    finished_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-started_at", "-created_at"]
        indexes = [
            models.Index(fields=["test_suite", "-started_at"], name="run_suite_started_idx"),
        ]

    def __str__(self) -> str:
        return f"{self.test_suite.name} [{self.status}]"


class StepResultStatus(models.TextChoices):
    PASSED = "passed", "Passed"
    FAILED = "failed", "Failed"
    SKIPPED = "skipped", "Skipped"
    ERROR = "error", "Error"


class TestStepResult(TimeStampedModel):
    """Per-step outcome, assertion details, and extracted variable names for a TestRun."""

    __test__ = False

    test_run = models.ForeignKey(
        TestRun,
        on_delete=models.CASCADE,
        related_name="step_results",
    )
    step = models.ForeignKey(
        TestSuiteStep,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="results",
    )
    history = models.ForeignKey(
        "execution.RequestHistory",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="test_step_results",
    )
    request_name = models.CharField(max_length=200)
    method = models.CharField(max_length=10)
    resolved_url = models.TextField(blank=True, default="")
    status = models.CharField(max_length=20, choices=StepResultStatus.choices)
    status_code = models.PositiveSmallIntegerField(null=True, blank=True)
    response_time_ms = models.PositiveIntegerField(default=0)
    assertion_results = models.JSONField(default=list, blank=True)
    extracted_var_names = models.JSONField(default=list, blank=True)
    extraction_warnings = models.JSONField(default=list, blank=True)
    error_message = models.TextField(blank=True, default="")
    position = models.PositiveIntegerField(default=0)

    class Meta:
        ordering = ["position", "created_at"]
        indexes = [
            models.Index(fields=["test_run", "position"], name="stepres_run_pos_idx"),
        ]

    def __str__(self) -> str:
        return f"{self.request_name}: {self.status}"
