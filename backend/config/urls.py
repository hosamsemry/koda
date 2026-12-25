from django.urls import include, path

from apps.core.views import HealthCheckView

urlpatterns = [
    path("api/v1/health/", HealthCheckView.as_view(), name="health-check"),
    path("api/v1/workspaces/", include("apps.workspaces.urls")),
    path("api/v1/execution/", include("apps.execution.urls")),
    path("api/v1/collections/", include("apps.collections.urls")),
    path("api/v1/environments/", include("apps.environments.urls")),
    path("api/v1/testing/", include("apps.testing.urls")),
    path("api/v1/monitoring/", include("apps.monitoring.urls")),
    path("api/v1/analytics/", include("apps.analytics.urls")),
    path("api/v1/docs/", include("apps.docs.urls")),
]
