from rest_framework.routers import DefaultRouter

from apps.monitoring.views import MonitorAlertViewSet, MonitorViewSet

router = DefaultRouter()
router.register("monitors", MonitorViewSet, basename="monitor")
router.register("alerts", MonitorAlertViewSet, basename="monitor-alert")

urlpatterns = router.urls
