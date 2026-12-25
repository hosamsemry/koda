from django.urls import path

from apps.analytics.views import WorkspaceDashboardView

urlpatterns = [
    path("dashboard/", WorkspaceDashboardView.as_view(), name="analytics-dashboard"),
]
