from django.apps import AppConfig
from django.db.models.signals import post_delete


def _delete_monitor_periodic_task(sender, instance, **kwargs) -> None:
    if instance.periodic_task_id:
        from django_celery_beat.models import PeriodicTask

        PeriodicTask.objects.filter(pk=instance.periodic_task_id).delete()


class MonitoringConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.monitoring"
    verbose_name = "API Monitoring"

    def ready(self) -> None:
        from apps.monitoring.models import Monitor

        post_delete.connect(
            _delete_monitor_periodic_task,
            sender=Monitor,
            dispatch_uid="getman.monitoring.delete_monitor_periodic_task",
        )
