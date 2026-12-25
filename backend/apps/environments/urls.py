from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.environments.views import EnvironmentViewSet, ScopedVariablesView

router = DefaultRouter()
router.register("", EnvironmentViewSet, basename="environment")

urlpatterns = [
    path("variables/", ScopedVariablesView.as_view(), name="scoped-variables"),
    path("", include(router.urls)),
]
