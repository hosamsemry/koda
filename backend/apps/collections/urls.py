from rest_framework.routers import DefaultRouter

from apps.collections.views import ApiRequestViewSet, CollectionViewSet, FolderViewSet

router = DefaultRouter()
router.register("folders", FolderViewSet, basename="folder")
router.register("requests", ApiRequestViewSet, basename="api-request")
router.register("", CollectionViewSet, basename="collection")

urlpatterns = router.urls
