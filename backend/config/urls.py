from django.conf import settings
from django.urls import include, path, re_path

from apps.core.views import HealthCheckView, serve_spa_asset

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

if getattr(settings, "KODA_FRONTEND_DIST_DIR", ""):
    urlpatterns += [
        path("", serve_spa_asset, {"asset_path": ""}, name="spa-index"),
        re_path(r"^(?!api/)(?P<asset_path>.+)$", serve_spa_asset, name="spa-asset"),
    ]
