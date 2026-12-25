from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.execution.views import ExecuteRequestView, OAuth2TokenView, RequestHistoryViewSet

router = DefaultRouter()
router.register("history", RequestHistoryViewSet, basename="request-history")

urlpatterns = [
    path("send/", ExecuteRequestView.as_view(), name="execute-request"),
    path("oauth2/token/", OAuth2TokenView.as_view(), name="oauth2-token"),
    path("", include(router.urls)),
]
