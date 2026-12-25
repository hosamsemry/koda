from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.testing.views import RequestRulesView, TestRunViewSet, TestSuiteViewSet

router = DefaultRouter()
router.register("suites", TestSuiteViewSet, basename="test-suite")
router.register("runs", TestRunViewSet, basename="test-run")

urlpatterns = [
    path("requests/<uuid:request_id>/rules/", RequestRulesView.as_view(), name="request-rules"),
    path("", include(router.urls)),
]
