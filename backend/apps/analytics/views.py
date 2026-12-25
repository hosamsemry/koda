from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.analytics.services import AnalyticsService
from apps.core.exceptions import DomainError


class WorkspaceDashboardView(APIView):
    """Returns Redis-cached analytics for requests, test suites, and API monitors."""

    def get(self, request: Request) -> Response:
        workspace_id = request.query_params.get("workspace")
        if not workspace_id:
            raise DomainError("Query parameter 'workspace' is required.", code="missing_workspace")
        range_key = (request.query_params.get("range") or "7d").lower()
        bypass_cache = (request.query_params.get("refresh") or "").lower() in {"1", "true", "yes"}
        data = AnalyticsService.get_dashboard(
            workspace_id,
            range_key=range_key,
            bypass_cache=bypass_cache,
        )
        return Response(data)
