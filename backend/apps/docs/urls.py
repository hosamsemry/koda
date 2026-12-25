from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.docs.views import (
    CollectionDocsExportView,
    CollectionDocsView,
    OpenApiImportView,
    RequestExampleViewSet,
)

router = DefaultRouter()
router.register("examples", RequestExampleViewSet, basename="request-example")

urlpatterns = [
    path(
        "collections/<uuid:collection_id>/",
        CollectionDocsView.as_view(),
        name="collection-docs",
    ),
    path(
        "collections/<uuid:collection_id>/export/",
        CollectionDocsExportView.as_view(),
        name="collection-docs-export",
    ),
    path("openapi/import/", OpenApiImportView.as_view(), name="openapi-import"),
    path("", include(router.urls)),
]
