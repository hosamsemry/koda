import threading
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import asdict

from django.conf import settings
from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from apps.core.exceptions import DomainError
from apps.execution.models import AuthType
from apps.execution.serializers import (
    ClearHistorySerializer,
    ExecuteRequestSerializer,
    OAuth2TokenRequestSerializer,
    RequestHistoryDetailSerializer,
    RequestHistoryListSerializer,
)
from apps.execution.services.auth import AuthInjectorService
from apps.execution.services.executor import (
    BinaryBodyItem,
    ExecutionRequest,
    KeyValueItem,
    RequestExecutionService,
    assert_no_secret_in_url_authority,
    scrub_domain_error,
)
from apps.execution.services.history import HistoryService
from apps.execution.services.secret_hosts import (
    KIND_COLLECTION_AUTH,
    KIND_REQUEST_AUTH,
    KIND_VARIABLE,
    GuardedSecret,
    SecretHostPolicy,
)
from apps.execution.services.url_guard import UrlSafetyService

_execution_slots: threading.BoundedSemaphore | None = None
_execution_slots_lock = threading.Lock()


@contextmanager
def execution_slot() -> Iterator[None]:
    """Bound the number of outgoing requests in flight from the interactive endpoints.

    Each one occupies a server thread until its target answers or the deadline passes.
    Without a bound, a handful of slow targets leaves no thread for the rest of the UI.
    """
    global _execution_slots
    with _execution_slots_lock:
        if _execution_slots is None:
            limit = max(1, int(getattr(settings, "KODA_MAX_CONCURRENT_EXECUTIONS", 6)))
            _execution_slots = threading.BoundedSemaphore(limit)
        slots = _execution_slots
    if not slots.acquire(timeout=2.0):
        raise DomainError(
            "Too many requests are already in flight. Wait for one to finish and retry.",
            code="too_many_concurrent_executions",
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        )
    try:
        yield
    finally:
        slots.release()


class ExecuteRequestView(APIView):
    """Executes an outgoing HTTP request and returns response data + metrics."""

    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "request_execution"

    def post(self, request: Request) -> Response:
        serializer = ExecuteRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        raw_binary = data.get("body_binary")
        body_binary = BinaryBodyItem(**raw_binary) if isinstance(raw_binary, dict) else None

        exec_req = ExecutionRequest(
            workspace=data["workspace"],
            api_request=data.get("api_request"),
            collection=data.get("collection"),
            environment=data.get("environment"),
            method=data["method"],
            url=data["url"],
            query_params=[KeyValueItem(**item) for item in data.get("query_params", [])],
            headers=[KeyValueItem(**item) for item in data.get("headers", [])],
            body_type=data["body_type"],
            body_raw=data.get("body_raw", ""),
            body_form=[KeyValueItem(**item) for item in data.get("body_form", [])],
            body_binary=body_binary,
            body_raw_content_type=data.get("body_raw_content_type", "text/plain"),
            auth_type=data["auth_type"],
            auth_config=data.get("auth_config", {}),
            timeout_ms=data.get("timeout_ms"),
            follow_redirects=data.get("follow_redirects", True),
            verify_ssl=data.get("verify_ssl", True),
            save_history=data.get("save_history", True),
            approved_secret_hosts=list(data.get("allow_secret_hosts") or []),
        )
        with execution_slot():
            result = RequestExecutionService.execute(exec_req)
        raw_assertions = data.get("assertions") or []
        if raw_assertions:
            from apps.testing.services.assertions import (
                AssertionEvaluatorService,
                AssertionSpec,
            )

            specs = [AssertionSpec(**a) for a in raw_assertions]
            result.assertion_results = AssertionEvaluatorService.evaluate_all(
                specs,
                status_code=result.status_code,
                response_headers=result.response_headers,
                response_body=result.response_body,
                response_time_ms=result.response_time_ms,
                is_error=result.is_error,
                error_message=result.error_message,
            )
        return Response(asdict(result), status=status.HTTP_200_OK)


class OAuth2TokenView(APIView):
    """Fetches an OAuth 2.0 access token via Client Credentials grant."""

    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "request_execution"

    def post(self, request: Request) -> Response:
        from apps.collections.services.auth_crypto import resolve_execution_auth_config_tracked
        from apps.environments.services.resolver import VariableResolverService

        serializer = OAuth2TokenRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = serializer.validated_data

        api_req = d.get("api_request")
        collection = d.get("collection") or (api_req.collection if api_req else None)
        environment = d.get("environment")
        workspace = (
            d.get("workspace")
            or (api_req.collection.workspace if api_req else None)
            or (collection.workspace if collection else None)
            or (environment.workspace if environment else None)
        )
        if workspace is not None:
            for linked, label in (
                (api_req.collection if api_req else None, "Saved request"),
                (collection, "Collection"),
                (environment, "Environment"),
            ):
                if linked is not None and linked.workspace_id != workspace.id:
                    raise DomainError(
                        f"{label} does not belong to this workspace.",
                        code="cross_workspace_access",
                    )

        raw_cfg = {
            "token_url": d["token_url"],
            "client_id": d["client_id"],
            "client_secret": d["client_secret"],
            "scope": d.get("scope", ""),
            "audience": d.get("audience", ""),
        }
        decrypted_cfg, used_stored_secret = resolve_execution_auth_config_tracked(
            raw_cfg,
            api_req.auth_config_encrypted if api_req else "",
        )
        guarded: list[GuardedSecret] = []
        if used_stored_secret and api_req is not None:
            guarded.append(
                GuardedSecret(
                    kind=KIND_REQUEST_AUTH,
                    name=api_req.name,
                    obj=api_req,
                    field="auth_allowed_hosts",
                )
            )
        elif (
            not used_stored_secret
            and (api_req is None or api_req.auth_type == AuthType.NONE)
            and collection is not None
            and collection.default_auth_type == AuthType.OAUTH2
            and collection.default_auth_config_encrypted
        ):
            decrypted_cfg, used_collection_secret = resolve_execution_auth_config_tracked(
                raw_cfg,
                collection.default_auth_config_encrypted,
            )
            if used_collection_secret:
                guarded.append(
                    GuardedSecret(
                        kind=KIND_COLLECTION_AUTH,
                        name=collection.name,
                        obj=collection,
                        field="default_auth_allowed_hosts",
                    )
                )

        all_secrets: list[str] = []
        if workspace is not None:
            var_ctx = VariableResolverService.build_context(
                workspace_id=str(workspace.id),
                collection_id=str(collection.id) if collection else None,
                environment_id=str(environment.id) if environment else None,
            )
            assert_no_secret_in_url_authority(
                str(decrypted_cfg.get("token_url") or ""),
                var_ctx.secret_keys,
                var_ctx=var_ctx,
            )
            decrypted_cfg = VariableResolverService.resolve_dict(decrypted_cfg, var_ctx)
            all_secrets.extend(var_ctx.secret_values)
            guarded.extend(
                GuardedSecret(kind=KIND_VARIABLE, name=key, obj=var, field="allowed_hosts")
                for key, var in var_ctx.used_secret_variables.items()
            )

        resolved_client_secret = str(decrypted_cfg.get("client_secret") or "")
        if resolved_client_secret:
            all_secrets.append(resolved_client_secret)

        token_url = str(decrypted_cfg.get("token_url") or "")
        try:
            # Validate URL safety before recording any host approvals (MED-02)
            safe_token_url = UrlSafetyService.validate_and_prepare(token_url)
            SecretHostPolicy.enforce(guarded, safe_token_url, d.get("allow_secret_hosts") or [])
        except DomainError as exc:
            raise scrub_domain_error(exc, all_secrets) from exc

        with execution_slot():
            try:
                token_data = AuthInjectorService.fetch_oauth2_client_credentials(
                    token_url=safe_token_url,
                    client_id=str(decrypted_cfg.get("client_id") or ""),
                    client_secret=resolved_client_secret,
                    scope=str(decrypted_cfg.get("scope") or ""),
                    audience=str(decrypted_cfg.get("audience") or ""),
                    extra_secrets=all_secrets,
                )
            except DomainError as exc:
                raise scrub_domain_error(exc, all_secrets) from exc
        return Response(token_data, status=status.HTTP_200_OK)


class RequestHistoryViewSet(
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    mixins.DestroyModelMixin,
    viewsets.GenericViewSet,
):
    """Read, filter, inspect, and prune workspace request execution history."""

    def get_queryset(self):
        return HistoryService.filter_history(self.request.query_params)

    def get_serializer_class(self):
        if self.action == "retrieve":
            return RequestHistoryDetailSerializer
        return RequestHistoryListSerializer

    def perform_destroy(self, instance) -> None:
        workspace_id = str(instance.workspace_id)
        instance.delete()
        from apps.analytics.services import AnalyticsService

        AnalyticsService.invalidate_workspace_cache(workspace_id)

    @action(detail=False, methods=["post"], url_path="clear")
    def clear(self, request: Request) -> Response:
        serializer = ClearHistorySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        workspace = serializer.validated_data["workspace"]
        deleted_count = HistoryService.clear_workspace_history(str(workspace.id))
        return Response({"deleted_count": deleted_count}, status=status.HTTP_200_OK)
