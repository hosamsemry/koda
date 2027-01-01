"""TestSuite lifecycle, Celery Beat schedule sync, and sequential chained execution runner."""

from __future__ import annotations

import json
import logging
import re
import xml.etree.ElementTree as ET
from typing import Any

import httpx
from celery.schedules import crontab as celery_crontab
from django.db import transaction
from django.db.models.functions import Coalesce
from django.utils import timezone
from django_celery_beat.models import CrontabSchedule, PeriodicTask
from rest_framework import status

from apps.collections.models import ApiRequest
from apps.collections.services.auth_crypto import decrypt_auth_config
from apps.core.exceptions import DomainError
from apps.environments.models import Environment
from apps.environments.services.resolver import VariableResolverService
from apps.execution.services.executor import (
    ExecutionRequest,
    KeyValueItem,
    RequestExecutionService,
)
from apps.testing.models import (
    Assertion,
    StepResultStatus,
    TestRun,
    TestRunStatus,
    TestRunTrigger,
    TestStepResult,
    TestSuite,
    TestSuiteStep,
    VariableExtractor,
)
from apps.testing.services.assertions import AssertionEvaluatorService, AssertionSpec
from apps.testing.services.extractors import ExtractorSpec, VariableExtractorService
from apps.workspaces.models import Workspace

logger = logging.getLogger(__name__)

_CRON_PART_RE = re.compile(r"^[0-9*,/\-]+$")


def parse_cron_expression(cron_expr: str) -> tuple[str, str, str, str, str]:
    """Validate and split a standard 5-field cron expression using Celery's crontab parser."""
    parts = (cron_expr or "").strip().split()
    if len(parts) != 5 or not all(_CRON_PART_RE.match(p) for p in parts):
        raise DomainError(
            "Cron expression must have 5 valid fields: "
            "'minute hour day_of_month month day_of_week' (e.g. '*/15 * * * *').",
            code="invalid_cron_expression",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    minute, hour, dom, month, dow = parts
    try:
        celery_crontab(
            minute=minute,
            hour=hour,
            day_of_month=dom,
            month_of_year=month,
            day_of_week=dow,
        )
    except Exception as exc:
        raise DomainError(
            f"Invalid cron expression '{cron_expr}': {exc}",
            code="invalid_cron_expression",
            status_code=status.HTTP_400_BAD_REQUEST,
        ) from exc
    return minute, hour, dom, month, dow


class RequestRulesService:
    """Bulk-syncs declarative Assertions and VariableExtractors on a saved ApiRequest."""

    @staticmethod
    @transaction.atomic
    def sync_request_rules(
        request_obj: ApiRequest,
        *,
        assertions: list[dict[str, Any]] | None = None,
        extractors: list[dict[str, Any]] | None = None,
    ) -> tuple[list[Assertion], list[VariableExtractor]]:
        if assertions is not None:
            Assertion.objects.filter(request=request_obj).delete()
            created_assertions = [
                Assertion.objects.create(
                    request=request_obj,
                    target=item["target"],
                    property=item.get("property", ""),
                    operator=item["operator"],
                    expected_value=item.get("expected_value", ""),
                    enabled=bool(item.get("enabled", True)),
                    position=idx,
                )
                for idx, item in enumerate(assertions)
            ]
        else:
            created_assertions = list(request_obj.assertions.all())

        if extractors is not None:
            VariableExtractor.objects.filter(request=request_obj).delete()
            created_extractors = [
                VariableExtractor.objects.create(
                    request=request_obj,
                    source=item["source"],
                    expression=item.get("expression", ""),
                    target_variable=item["target_variable"].strip(),
                    is_secret=bool(item.get("is_secret", False)),
                    enabled=bool(item.get("enabled", True)),
                )
                for item in extractors
                if item.get("target_variable", "").strip()
            ]
        else:
            created_extractors = list(request_obj.extractors.all())

        return created_assertions, created_extractors


class TestSuiteService:
    """CRUD for TestSuites, ordered steps, and django-celery-beat schedule sync."""

    @classmethod
    @transaction.atomic
    def create_suite(cls, workspace: Workspace, validated_data: dict[str, Any]) -> TestSuite:
        environment: Environment | None = validated_data.get("environment")
        if environment is not None and environment.workspace_id != workspace.id:
            raise DomainError(
                "Environment does not belong to this workspace.",
                code="cross_workspace_access",
            )

        schedule_enabled = bool(validated_data.get("schedule_enabled", False))
        cron_expression = str(validated_data.get("cron_expression") or "").strip()
        if schedule_enabled:
            parse_cron_expression(cron_expression)

        suite = TestSuite.objects.create(
            workspace=workspace,
            environment=environment,
            name=validated_data["name"].strip(),
            description=validated_data.get("description", ""),
            stop_on_failure=bool(validated_data.get("stop_on_failure", False)),
            schedule_enabled=schedule_enabled,
            cron_expression=cron_expression,
        )

        steps_data = validated_data.get("steps")
        if steps_data is not None:
            cls._sync_steps(suite, steps_data)

        cls._sync_periodic_task(suite)
        return suite

    @classmethod
    @transaction.atomic
    def update_suite(cls, suite: TestSuite, validated_data: dict[str, Any]) -> TestSuite:
        if "environment" in validated_data:
            env: Environment | None = validated_data["environment"]
            if env is not None and env.workspace_id != suite.workspace_id:
                raise DomainError(
                    "Environment does not belong to this workspace.",
                    code="cross_workspace_access",
                )
            suite.environment = env

        if "name" in validated_data:
            suite.name = validated_data["name"].strip()
        if "description" in validated_data:
            suite.description = validated_data["description"]
        if "stop_on_failure" in validated_data:
            suite.stop_on_failure = bool(validated_data["stop_on_failure"])
        if "schedule_enabled" in validated_data:
            suite.schedule_enabled = bool(validated_data["schedule_enabled"])
        if "cron_expression" in validated_data:
            suite.cron_expression = str(validated_data["cron_expression"] or "").strip()

        if suite.schedule_enabled:
            parse_cron_expression(suite.cron_expression)

        suite.save()

        if "steps" in validated_data and validated_data["steps"] is not None:
            cls._sync_steps(suite, validated_data["steps"])

        cls._sync_periodic_task(suite)
        return suite

    @staticmethod
    @transaction.atomic
    def delete_suite(suite: TestSuite) -> None:
        periodic_id = suite.periodic_task_id
        suite.delete()
        if periodic_id is not None:
            PeriodicTask.objects.filter(pk=periodic_id).delete()

    @classmethod
    @transaction.atomic
    def duplicate_suite(cls, suite: TestSuite) -> TestSuite:
        """Clone a TestSuite and its ordered steps (with scheduling initially disabled)."""
        copy_name = f"{suite.name} (Copy)"[:160]
        cloned = TestSuite.objects.create(
            workspace=suite.workspace,
            environment=suite.environment,
            name=copy_name,
            description=suite.description,
            stop_on_failure=suite.stop_on_failure,
            schedule_enabled=False,
            cron_expression=suite.cron_expression,
        )
        steps = list(suite.steps.select_related("request").order_by("position", "created_at"))
        for idx, step in enumerate(steps):
            TestSuiteStep.objects.create(
                test_suite=cloned,
                request=step.request,
                position=idx,
                enabled=step.enabled,
                continue_on_failure=step.continue_on_failure,
            )
        return cloned

    @staticmethod
    def get_suite_stats(suite: TestSuite, *, limit: int = 20) -> dict[str, Any]:
        """Compute recent pass-rate, duration trends, and flaky step diagnostics for a suite."""
        recent_runs = list(
            TestRun.objects.filter(test_suite=suite)
            .order_by(Coalesce("started_at", "created_at").desc(), "-created_at")[:limit]
        )
        recent_runs.reverse()

        total_runs = len(recent_runs)
        passed_runs = sum(1 for r in recent_runs if r.status == TestRunStatus.PASSED)
        failed_runs = sum(
            1 for r in recent_runs if r.status in (TestRunStatus.FAILED, TestRunStatus.ERROR)
        )
        pass_rate_pct = round((passed_runs / total_runs) * 100.0, 1) if total_runs > 0 else None
        avg_duration_ms = (
            round(sum(r.total_duration_ms for r in recent_runs) / total_runs, 1)
            if total_runs > 0
            else None
        )

        flaky_steps: list[dict[str, Any]] = []
        if recent_runs:
            run_ids = [r.id for r in recent_runs]
            step_rows = TestStepResult.objects.filter(test_run_id__in=run_ids).values(
                "request_name", "method", "status"
            )
            agg: dict[tuple[str, str], dict[str, int]] = {}
            for row in step_rows:
                key = (row["method"], row["request_name"])
                bucket = agg.setdefault(key, {"passed": 0, "failed": 0})
                if row["status"] == StepResultStatus.PASSED:
                    bucket["passed"] += 1
                elif row["status"] in (StepResultStatus.FAILED, StepResultStatus.ERROR):
                    bucket["failed"] += 1

            for (method, req_name), counts in agg.items():
                if counts["passed"] > 0 and counts["failed"] > 0:
                    total_outcomes = counts["passed"] + counts["failed"]
                    flaky_steps.append(
                        {
                            "method": method,
                            "request_name": req_name,
                            "passed_count": counts["passed"],
                            "failed_count": counts["failed"],
                            "pass_rate_pct": round((counts["passed"] / total_outcomes) * 100.0, 1),
                        }
                    )
            flaky_steps.sort(key=lambda x: (x["pass_rate_pct"], -x["failed_count"]))

        return {
            "total_runs": total_runs,
            "passed_runs": passed_runs,
            "failed_runs": failed_runs,
            "pass_rate_pct": pass_rate_pct,
            "avg_duration_ms": avg_duration_ms,
            "flaky_steps": flaky_steps,
            "runs": [
                {
                    "id": str(r.id),
                    "status": r.status,
                    "trigger": r.trigger,
                    "total_steps": r.total_steps,
                    "passed_steps": r.passed_steps,
                    "failed_steps": r.failed_steps,
                    "skipped_steps": r.skipped_steps,
                    "total_duration_ms": r.total_duration_ms,
                    "started_at": r.started_at.isoformat() if r.started_at else None,
                    "created_at": r.created_at.isoformat(),
                }
                for r in recent_runs
            ],
        }

    @staticmethod
    def export_run_junit_xml(test_run: TestRun) -> str:
        """Render a TestRun and its ordered TestStepResults as standard JUnit XML."""
        steps = list(test_run.step_results.order_by("position", "created_at"))
        failures = sum(1 for s in steps if s.status == StepResultStatus.FAILED)
        errors = sum(1 for s in steps if s.status == StepResultStatus.ERROR)
        skipped = sum(1 for s in steps if s.status == StepResultStatus.SKIPPED)

        suite_el = ET.Element(
            "testsuite",
            {
                "name": test_run.test_suite.name,
                "tests": str(len(steps)),
                "failures": str(failures),
                "errors": str(errors),
                "skipped": str(skipped),
                "time": f"{(test_run.total_duration_ms or 0) / 1000.0:.3f}",
                "timestamp": (test_run.started_at or test_run.created_at).isoformat(),
            },
        )

        for step in steps:
            tc_el = ET.SubElement(
                suite_el,
                "testcase",
                {
                    "classname": test_run.test_suite.name,
                    "name": f"[{step.method}] {step.request_name}",
                    "time": f"{(step.response_time_ms or 0) / 1000.0:.3f}",
                },
            )
            if step.status == StepResultStatus.SKIPPED:
                ET.SubElement(
                    tc_el,
                    "skipped",
                    {"message": step.error_message or "Step skipped"},
                )
            elif step.status == StepResultStatus.ERROR:
                err_el = ET.SubElement(
                    tc_el,
                    "error",
                    {"message": step.error_message or "Step execution error"},
                )
                err_el.text = step.error_message or "Step execution error"
            elif step.status == StepResultStatus.FAILED:
                failed_lines = [
                    (
                        f"{ar.get('target', '')}"
                        f"{'(' + str(ar.get('property')) + ')' if ar.get('property') else ''} "
                        f"{ar.get('operator', '')} {ar.get('expected', '')}: "
                        f"{ar.get('message') or 'assertion failed'}"
                    )
                    for ar in (step.assertion_results or [])
                    if isinstance(ar, dict) and not ar.get("passed")
                ]
                summary = (
                    step.error_message
                    or (failed_lines[0] if failed_lines else "One or more assertions failed")
                )
                fail_el = ET.SubElement(tc_el, "failure", {"message": summary})
                fail_el.text = "\n".join(failed_lines) if failed_lines else summary

        ET.indent(suite_el, space="  ")
        xml_body = ET.tostring(suite_el, encoding="unicode")
        return f'<?xml version="1.0" encoding="UTF-8"?>\n{xml_body}\n'

    @staticmethod
    def _sync_steps(suite: TestSuite, steps_data: list[dict[str, Any]]) -> None:
        existing_by_id = {
            str(s.id): s for s in TestSuiteStep.objects.filter(test_suite=suite)
        }
        kept_ids: set[str] = set()
        for idx, item in enumerate(steps_data):
            req_obj: ApiRequest = item["request"]
            if req_obj.collection.workspace_id != suite.workspace_id:
                raise DomainError(
                    f"Request '{req_obj.name}' does not belong to this workspace.",
                    code="cross_workspace_access",
                )
            step_id = str(item["id"]) if item.get("id") else None
            existing = existing_by_id.get(step_id) if step_id else None
            if existing is not None and str(existing.id) not in kept_ids:
                existing.request = req_obj
                existing.position = idx
                existing.enabled = bool(item.get("enabled", True))
                existing.continue_on_failure = bool(item.get("continue_on_failure", False))
                existing.save(
                    update_fields=[
                        "request",
                        "position",
                        "enabled",
                        "continue_on_failure",
                        "updated_at",
                    ]
                )
                kept_ids.add(str(existing.id))
            else:
                created = TestSuiteStep.objects.create(
                    test_suite=suite,
                    request=req_obj,
                    position=idx,
                    enabled=bool(item.get("enabled", True)),
                    continue_on_failure=bool(item.get("continue_on_failure", False)),
                )
                kept_ids.add(str(created.id))

        delete_ids = [sid for sid in existing_by_id if sid not in kept_ids]
        if delete_ids:
            TestSuiteStep.objects.filter(id__in=delete_ids).delete()

    @staticmethod
    def _sync_periodic_task(suite: TestSuite) -> None:
        task_name = f"getman:test_suite:{suite.id}"
        if not suite.schedule_enabled or not suite.cron_expression:
            if suite.periodic_task is not None:
                periodic = suite.periodic_task
                suite.periodic_task = None
                suite.save(update_fields=["periodic_task", "updated_at"])
                periodic.delete()
            return

        minute, hour, dom, month, dow = parse_cron_expression(suite.cron_expression)
        crontab = (
            CrontabSchedule.objects.filter(
                minute=minute,
                hour=hour,
                day_of_month=dom,
                month_of_year=month,
                day_of_week=dow,
                timezone="UTC",
            ).first()
            or CrontabSchedule.objects.create(
                minute=minute,
                hour=hour,
                day_of_month=dom,
                month_of_year=month,
                day_of_week=dow,
                timezone="UTC",
            )
        )

        if suite.periodic_task is not None:
            periodic = suite.periodic_task
            periodic.crontab = crontab
            periodic.enabled = True
            periodic.kwargs = json.dumps({"test_suite_id": str(suite.id)})
            periodic.save()
        else:
            periodic, _ = PeriodicTask.objects.update_or_create(
                name=task_name,
                defaults={
                    "task": "apps.testing.tasks.run_scheduled_test_suite",
                    "crontab": crontab,
                    "enabled": True,
                    "kwargs": json.dumps({"test_suite_id": str(suite.id)}),
                },
            )
            suite.periodic_task = periodic
            suite.save(update_fields=["periodic_task", "updated_at"])


def _collect_effective_auth_secrets(
    req_obj: ApiRequest,
    var_ctx: Any,
) -> list[str]:
    """Return all secret values injected by request or inherited collection default auth."""
    from apps.execution.models import AuthType
    from apps.execution.services.auth import AuthInjectorService

    effective_auth_type = req_obj.auth_type
    if (
        effective_auth_type == AuthType.NONE
        and req_obj.collection is not None
        and req_obj.collection.default_auth_type != AuthType.NONE
    ):
        effective_auth_type = req_obj.collection.default_auth_type
        raw_auth = decrypt_auth_config(req_obj.collection.default_auth_config_encrypted)
    elif effective_auth_type != AuthType.NONE:
        raw_auth = decrypt_auth_config(req_obj.auth_config_encrypted)
    else:
        return []

    resolved_auth = VariableResolverService.resolve_dict(raw_auth, var_ctx)
    try:
        return list(AuthInjectorService.build_auth(effective_auth_type, resolved_auth).secrets)
    except DomainError:
        return []


def _resolve_assertion_specs(
    assertions: Any,
    var_ctx: Any,
    target_url: str,
) -> list[AssertionSpec]:
    """Resolve assertion expected_values and enforce host approval for stored secret variables."""
    from apps.environments.services.resolver import VAR_PATTERN, VariableContext
    from apps.execution.services.secret_hosts import (
        KIND_VARIABLE,
        GuardedSecret,
        SecretHostPolicy,
    )

    specs: list[AssertionSpec] = []
    guarded_by_key: dict[str, GuardedSecret] = {}

    for a in assertions:
        if not a.enabled:
            continue
        raw_expected = a.expected_value or ""
        assertion_ctx = VariableContext(
            values=var_ctx.values,
            secret_values=var_ctx.secret_values,
            secret_keys=var_ctx.secret_keys,
            secret_sources=var_ctx.secret_sources,
        )
        resolved_expected = VariableResolverService.resolve_text(raw_expected, assertion_ctx)
        for key, var_obj in assertion_ctx.used_secret_variables.items():
            guarded_by_key.setdefault(
                key,
                GuardedSecret(KIND_VARIABLE, key, var_obj, "allowed_hosts"),
            )
        uses_secret = bool(assertion_ctx.used_secret_variables) or any(
            m.group(1) in var_ctx.secret_keys for m in VAR_PATTERN.finditer(raw_expected)
        )
        specs.append(
            AssertionSpec(
                target=a.target,
                operator=a.operator,
                property=a.property,
                expected_value=resolved_expected,
                enabled=True,
                is_secret_expected=uses_secret,
            )
        )

    if guarded_by_key:
        SecretHostPolicy.enforce(guarded_by_key.values(), target_url, ())

    return specs


class TestSuiteRunnerService:
    """Executes a TestSuite sequentially with chained runtime variables and assertions."""

    @staticmethod
    def run_suite(
        suite: TestSuite,
        *,
        environment: Environment | None = None,
        trigger: str = TestRunTrigger.MANUAL,
        transport: httpx.BaseTransport | None = None,
    ) -> TestRun:
        from apps.core.services.crypto import redact_secrets_in_text, scrub_urls_in_text

        effective_env = environment if environment is not None else suite.environment
        if effective_env is not None and effective_env.workspace_id != suite.workspace_id:
            raise DomainError(
                "Environment does not belong to this workspace.",
                code="cross_workspace_access",
            )

        steps = list(
            TestSuiteStep.objects.filter(test_suite=suite)
            .select_related("request", "request__collection")
            .prefetch_related("request__assertions", "request__extractors")
            .order_by("position", "created_at")
        )

        test_run = TestRun.objects.create(
            test_suite=suite,
            environment=effective_env,
            trigger=trigger,
            status=TestRunStatus.RUNNING,
            total_steps=len(steps),
            started_at=timezone.now(),
        )

        runtime_vars: dict[str, tuple[str, bool]] = {}
        passed_count = 0
        failed_count = 0
        skipped_count = 0
        total_duration_ms = 0
        halted = False
        had_error = False

        try:
            for idx, step in enumerate(steps):
                req_obj = step.request

                if not step.enabled or halted:
                    skipped_count += 1
                    TestStepResult.objects.create(
                        test_run=test_run,
                        step=step,
                        request_name=req_obj.name,
                        method=req_obj.method,
                        resolved_url="",
                        status=StepResultStatus.SKIPPED,
                        error_message=(
                            "Skipped because a previous step failed."
                            if halted
                            else "Step is disabled."
                        ),
                        position=idx,
                    )
                    continue

                var_ctx = VariableResolverService.build_context(
                    workspace_id=str(suite.workspace_id),
                    collection_id=str(req_obj.collection_id),
                    environment_id=str(effective_env.id) if effective_env else None,
                    runtime_overrides=dict(runtime_vars),
                )
                step_secrets = list(var_ctx.secret_values) + _collect_effective_auth_secrets(
                    req_obj, var_ctx
                )

                auth_config = decrypt_auth_config(req_obj.auth_config_encrypted)
                exec_req = ExecutionRequest(
                    workspace=suite.workspace,
                    api_request=req_obj,
                    collection=req_obj.collection,
                    environment=effective_env,
                    method=req_obj.method,
                    url=req_obj.url,
                    query_params=[
                        KeyValueItem(
                            key=str(p.get("key", "")),
                            value=str(p.get("value", "")),
                            enabled=bool(p.get("enabled", True)),
                        )
                        for p in (req_obj.query_params or [])
                        if isinstance(p, dict)
                    ],
                    headers=[
                        KeyValueItem(
                            key=str(h.get("key", "")),
                            value=str(h.get("value", "")),
                            enabled=bool(h.get("enabled", True)),
                        )
                        for h in (req_obj.headers or [])
                        if isinstance(h, dict)
                    ],
                    body_type=req_obj.body_type,
                    body_raw=req_obj.body_raw,
                    body_form=[
                        KeyValueItem(
                            key=str(f.get("key", "")),
                            value=str(f.get("value", "")),
                            enabled=bool(f.get("enabled", True)),
                            field_type=str(f.get("field_type", "text")),
                        )
                        for f in (req_obj.body_form or [])
                        if isinstance(f, dict)
                    ],
                    body_raw_content_type=req_obj.body_raw_content_type,
                    auth_type=req_obj.auth_type,
                    auth_config=auth_config,
                    auth_from_store=True,
                    timeout_ms=req_obj.timeout_ms,
                    follow_redirects=req_obj.follow_redirects,
                    verify_ssl=req_obj.verify_ssl,
                    save_history=True,
                    runtime_variables=dict(runtime_vars),
                )

                try:
                    exec_resp = RequestExecutionService.execute(exec_req, transport=transport)
                    assertion_specs = _resolve_assertion_specs(
                        req_obj.assertions.all(),
                        var_ctx,
                        exec_resp.url or req_obj.url,
                    )
                except DomainError as exc:
                    had_error = True
                    failed_count += 1
                    safe_err = scrub_urls_in_text(
                        redact_secrets_in_text(exc.message, step_secrets, case_insensitive=True)
                    )
                    TestStepResult.objects.create(
                        test_run=test_run,
                        step=step,
                        request_name=req_obj.name,
                        method=req_obj.method,
                        resolved_url="",
                        status=StepResultStatus.ERROR,
                        error_message=safe_err,
                        position=idx,
                    )
                    if suite.stop_on_failure and not step.continue_on_failure:
                        halted = True
                    continue

                total_duration_ms += exec_resp.response_time_ms

                extracted_names: list[str] = []
                extraction_warnings: list[str] = []
                if not exec_resp.is_error:
                    extractor_specs = [
                        ExtractorSpec(
                            source=e.source,
                            expression=e.expression,
                            target_variable=e.target_variable,
                            is_secret=e.is_secret,
                            enabled=e.enabled,
                        )
                        for e in req_obj.extractors.all()
                    ]
                    outcome = VariableExtractorService.extract(
                        extractor_specs,
                        status_code=exec_resp.status_code,
                        response_headers=exec_resp.response_headers,
                        response_body=exec_resp.response_body,
                    )
                    runtime_vars.update(outcome.runtime_variables)
                    extracted_names = outcome.extracted_names
                    extraction_warnings = outcome.warnings
                    # Include newly extracted secrets before redacting/truncating (HIGH-05, M-1)
                    for extracted_val, is_sec in outcome.runtime_variables.values():
                        if is_sec and extracted_val:
                            step_secrets.append(extracted_val)

                safe_extraction_warnings = [
                    scrub_urls_in_text(
                        redact_secrets_in_text(w, step_secrets, case_insensitive=True)
                    )
                    for w in extraction_warnings
                ]

                assertion_results = AssertionEvaluatorService.evaluate_all(
                    assertion_specs,
                    status_code=exec_resp.status_code,
                    response_headers=exec_resp.response_headers,
                    response_body=exec_resp.response_body,
                    response_time_ms=exec_resp.response_time_ms,
                    is_error=exec_resp.is_error,
                    error_message=exec_resp.error_message,
                    secrets=step_secrets,
                )

                safe_assertion_results = [
                    {
                        **r,
                        "expected": scrub_urls_in_text(
                            redact_secrets_in_text(
                                str(r.get("expected", "")), step_secrets, case_insensitive=True
                            )
                        ),
                        "actual": scrub_urls_in_text(
                            redact_secrets_in_text(
                                str(r.get("actual", "")), step_secrets, case_insensitive=True
                            )
                        ),
                        "message": scrub_urls_in_text(
                            redact_secrets_in_text(
                                str(r.get("message", "")), step_secrets, case_insensitive=True
                            )
                        ),
                    }
                    for r in assertion_results
                ]

                all_assertions_passed = all(r["passed"] for r in assertion_results)
                if exec_resp.is_error:
                    step_status = StepResultStatus.ERROR
                    had_error = True
                    failed_count += 1
                elif not all_assertions_passed:
                    step_status = StepResultStatus.FAILED
                    failed_count += 1
                else:
                    step_status = StepResultStatus.PASSED
                    passed_count += 1

                TestStepResult.objects.create(
                    test_run=test_run,
                    step=step,
                    history_id=exec_resp.history_id,
                    request_name=req_obj.name,
                    method=req_obj.method,
                    resolved_url=exec_resp.url,
                    status=step_status,
                    status_code=exec_resp.status_code,
                    response_time_ms=exec_resp.response_time_ms,
                    assertion_results=safe_assertion_results,
                    extracted_var_names=extracted_names,
                    extraction_warnings=safe_extraction_warnings,
                    error_message=scrub_urls_in_text(
                        redact_secrets_in_text(
                            exec_resp.error_message, step_secrets, case_insensitive=True
                        )
                    ),
                    position=idx,
                )

                if (
                    step_status in {StepResultStatus.FAILED, StepResultStatus.ERROR}
                    and suite.stop_on_failure
                    and not step.continue_on_failure
                ):
                    halted = True
        except Exception:
            test_run.status = TestRunStatus.ERROR
            test_run.passed_steps = passed_count
            test_run.failed_steps = failed_count
            test_run.skipped_steps = skipped_count
            test_run.total_duration_ms = total_duration_ms
            test_run.finished_at = timezone.now()
            test_run.save()
            raise

        if failed_count > 0:
            final_status = (
                TestRunStatus.ERROR if had_error and passed_count == 0 else TestRunStatus.FAILED
            )
        elif passed_count == 0:
            final_status = TestRunStatus.SKIPPED
        else:
            final_status = TestRunStatus.PASSED

        test_run.status = final_status
        test_run.passed_steps = passed_count
        test_run.failed_steps = failed_count
        test_run.skipped_steps = skipped_count
        test_run.total_duration_ms = total_duration_ms
        test_run.finished_at = timezone.now()
        test_run.save()

        logger.info(
            "Completed test suite run",
            extra={
                "test_suite_id": str(suite.id),
                "test_run_id": str(test_run.id),
                "status": final_status,
                "passed": passed_count,
                "failed": failed_count,
                "skipped": skipped_count,
            },
        )
        return test_run
