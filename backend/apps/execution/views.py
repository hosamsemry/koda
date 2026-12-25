from dataclasses import asdict

from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from apps.execution.serializers import (
    ClearHistorySerializer,
    ExecuteRequestSerializer,
    OAuth2TokenRequestSerializer,
    RequestHistoryDetailSerializer,
    RequestHistoryListSerializer,
)
from apps.execution.services.auth import AuthInjectorService
from apps.execution.services.executor import (
    ExecutionRequest,
    KeyValueItem,
    RequestExecutionService,
)
from apps.execution.services.history import HistoryService


class ExecuteRequestView(APIView):
    """Executes an outgoing HTTP request and returns response data + metrics."""

    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "request_execution"

    def post(self, request: Request) -> Response:
        serializer = ExecuteRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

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
            body_raw_content_type=data.get("body_raw_content_type", "text/plain"),
            auth_type=data["auth_type"],
            auth_config=data.get("auth_config", {}),
            timeout_ms=data.get("timeout_ms"),
            follow_redirects=data.get("follow_redirects", True),
            verify_ssl=data.get("verify_ssl", True),
            save_history=data.get("save_history", True),
        )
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
        from apps.collections.services.auth_crypto import resolve_execution_auth_config
        from apps.environments.services.resolver import VariableResolverService

        serializer = OAuth2TokenRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = serializer.validated_data

        api_req = d.get("api_request")
        workspace = d.get("workspace") or (api_req.collection.workspace if api_req else None)
        collection = d.get("collection") or (api_req.collection if api_req else None)
        environment = d.get("environment")

        raw_cfg = {
            "token_url": d["token_url"],
            "client_id": d["client_id"],
            "client_secret": d["client_secret"],
            "scope": d.get("scope", ""),
            "audience": d.get("audience", ""),
        }
        decrypted_cfg = resolve_execution_auth_config(
            raw_cfg,
            api_req.auth_config_encrypted if api_req else "",
        )
        if workspace is not None:
            var_ctx = VariableResolverService.build_context(
                workspace=workspace,
                collection=collection,
                environment=environment,
            )
            decrypted_cfg = VariableResolverService.resolve_dict(decrypted_cfg, var_ctx)

        token_data = AuthInjectorService.fetch_oauth2_client_credentials(
            token_url=str(decrypted_cfg.get("token_url") or ""),
            client_id=str(decrypted_cfg.get("client_id") or ""),
            client_secret=str(decrypted_cfg.get("client_secret") or ""),
            scope=str(decrypted_cfg.get("scope") or ""),
            audience=str(decrypted_cfg.get("audience") or ""),
        )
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

    @action(detail=False, methods=["post"], url_path="clear")
    def clear(self, request: Request) -> Response:
        serializer = ClearHistorySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        workspace = serializer.validated_data["workspace"]
        deleted_count = HistoryService.clear_workspace_history(str(workspace.id))
        return Response({"deleted_count": deleted_count}, status=status.HTTP_200_OK)
