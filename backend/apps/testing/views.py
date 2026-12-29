import json
from typing import Any

from django.db.models import OuterRef, Subquery
from django.db.models.functions import Coalesce
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.collections.models import ApiRequest
from apps.core.exceptions import DomainError
from apps.testing.models import TestRun, TestSuite
from apps.testing.serializers import (
    AssertionSerializer,
    RequestRulesSyncSerializer,
    RunTestSuiteInputSerializer,
    TestRunDetailSerializer,
    TestRunSummarySerializer,
    TestSuiteSerializer,
    VariableExtractorSerializer,
)
from apps.testing.services.runner import (
    RequestRulesService,
    TestSuiteRunnerService,
    TestSuiteService,
)
from apps.testing.tasks import run_test_suite_async


class RequestRulesView(APIView):
    """Get or bulk-sync Assertions and VariableExtractors for a saved ApiRequest."""

    def get(self, request: Request, request_id: str) -> Response:
        req_obj = get_object_or_404(ApiRequest, id=request_id)
        return Response(
            {
                "assertions": AssertionSerializer(req_obj.assertions.all(), many=True).data,
                "extractors": VariableExtractorSerializer(req_obj.extractors.all(), many=True).data,
            }
        )

    def put(self, request: Request, request_id: str) -> Response:
        req_obj = get_object_or_404(ApiRequest, id=request_id)
        serializer = RequestRulesSyncSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        assertions, extractors = RequestRulesService.sync_request_rules(
            req_obj,
            assertions=serializer.validated_data.get("assertions"),
            extractors=serializer.validated_data.get("extractors"),
        )
        return Response(
            {
                "assertions": AssertionSerializer(assertions, many=True).data,
                "extractors": VariableExtractorSerializer(extractors, many=True).data,
            }
        )


class TestSuiteViewSet(viewsets.ModelViewSet):
    """REST endpoints for TestSuites, steps, Celery schedules, and running suites."""

    serializer_class = TestSuiteSerializer
    pagination_class = None

    def get_queryset(self):
        from django.db.models import Prefetch

        from apps.testing.models import TestSuiteStep

        qs = (
            TestSuite.objects.select_related("workspace", "environment")
            .prefetch_related(
                Prefetch(
                    "steps",
                    queryset=TestSuiteStep.objects.select_related("request")
                    .prefetch_related("request__assertions", "request__extractors")
                    .order_by("position", "created_at"),
                    to_attr="prefetched_steps",
                )
            )
            .all()
        )
        workspace_id = self.request.query_params.get("workspace")
        if workspace_id:
            qs = qs.filter(workspace_id=workspace_id)
        return qs

    def list(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        latest_run_id_sq = Subquery(
            TestRun.objects.filter(test_suite_id=OuterRef("pk"))
            .order_by(Coalesce("started_at", "created_at").desc(), "-created_at")
            .values("id")[:1]
        )
        suites = list(self.get_queryset().annotate(_latest_run_id=latest_run_id_sq))
        latest_ids = [s._latest_run_id for s in suites if s._latest_run_id is not None]
        latest_runs_map: dict[str, TestRun] = {}
        if latest_ids:
            for run in TestRun.objects.filter(id__in=latest_ids).select_related(
                "test_suite", "environment"
            ):
                latest_runs_map[str(run.test_suite_id)] = run
        serializer = self.get_serializer(
            suites,
            many=True,
            context={**self.get_serializer_context(), "latest_runs_map": latest_runs_map},
        )
        return Response(serializer.data)

    def create(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        workspace = serializer.validated_data.pop("workspace")
        suite = TestSuiteService.create_suite(workspace, serializer.validated_data)
        return Response(self.get_serializer(suite).data, status=status.HTTP_201_CREATED)

    def update(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        partial = kwargs.pop("partial", False)
        instance: TestSuite = self.get_object()
        serializer = self.get_serializer(instance, data=request.data, partial=partial)
        serializer.is_valid(raise_exception=True)
        suite = TestSuiteService.update_suite(instance, serializer.validated_data)
        if hasattr(suite, "prefetched_steps"):
            delattr(suite, "prefetched_steps")
        return Response(self.get_serializer(suite).data)

    def destroy(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        instance: TestSuite = self.get_object()
        TestSuiteService.delete_suite(instance)
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=["post"], url_path="duplicate")
    def duplicate(self, request: Request, pk: str | None = None) -> Response:
        suite: TestSuite = self.get_object()
        cloned = TestSuiteService.duplicate_suite(suite)
        return Response(self.get_serializer(cloned).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["get"], url_path="stats")
    def stats(self, request: Request, pk: str | None = None) -> Response:
        suite: TestSuite = self.get_object()
        try:
            limit = max(1, min(50, int(request.query_params.get("limit", "20"))))
        except ValueError:
            limit = 20
        return Response(TestSuiteService.get_suite_stats(suite, limit=limit))

    @action(detail=True, methods=["post"], url_path="run")
    def run(self, request: Request, pk: str | None = None) -> Response:
        suite: TestSuite = self.get_object()
        serializer = RunTestSuiteInputSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        environment = serializer.validated_data.get("environment")
        run_async = serializer.validated_data.get("run_async", False)

        if environment is not None and environment.workspace_id != suite.workspace_id:
            raise DomainError(
                "Environment does not belong to this workspace.",
                code="cross_workspace_access",
            )

        if not suite.steps.filter(enabled=True).exists():
            raise DomainError(
                "Test suite has no enabled steps to run.",
                code="no_enabled_steps",
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        if run_async:
            task = run_test_suite_async.delay(
                str(suite.id),
                str(environment.id) if environment else None,
            )
            return Response(
                {"status": "queued", "task_id": task.id},
                status=status.HTTP_202_ACCEPTED,
            )

        test_run = TestSuiteRunnerService.run_suite(suite, environment=environment)
        return Response(TestRunDetailSerializer(test_run).data, status=status.HTTP_200_OK)


class TestRunViewSet(
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    mixins.DestroyModelMixin,
    viewsets.GenericViewSet,
):
    """Read, export, and inspect historical TestRun execution reports."""

    def get_queryset(self):
        qs = (
            TestRun.objects.select_related("test_suite", "environment")
            .order_by(Coalesce("started_at", "created_at").desc(), "-created_at")
            .all()
        )
        if self.action in ("retrieve", "export_run"):
            qs = qs.prefetch_related("step_results")
        workspace_id = self.request.query_params.get("workspace")
        if workspace_id:
            qs = qs.filter(test_suite__workspace_id=workspace_id)
        suite_id = self.request.query_params.get("test_suite")
        if suite_id:
            qs = qs.filter(test_suite_id=suite_id)
        return qs

    def get_serializer_class(self):
        if self.action == "retrieve":
            return TestRunDetailSerializer
        return TestRunSummarySerializer

    @action(detail=True, methods=["get"], url_path="export")
    def export_run(self, request: Request, pk: str | None = None) -> HttpResponse:
        test_run: TestRun = self.get_object()
        export_format = (request.query_params.get("export_format") or "json").strip().lower()
        short_id = str(test_run.id)[:8]

        if export_format in ("junit", "xml"):
            xml_payload = TestSuiteService.export_run_junit_xml(test_run)
            resp = HttpResponse(xml_payload, content_type="application/xml; charset=utf-8")
            resp["Content-Disposition"] = f'attachment; filename="test-run-{short_id}.xml"'
            return resp

        if export_format == "json":
            data = TestRunDetailSerializer(test_run).data
            resp = HttpResponse(
                json.dumps(data, indent=2, default=str),
                content_type="application/json; charset=utf-8",
            )
            resp["Content-Disposition"] = f'attachment; filename="test-run-{short_id}.json"'
            return resp

        raise DomainError(
            f"Unsupported export_format '{export_format}'. Use 'json' or 'junit'.",
            code="invalid_export_format",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
