from django.apps import AppConfig
from django.db.models.signals import post_delete


def _delete_suite_periodic_task(sender, instance, **kwargs) -> None:
    if instance.periodic_task_id:
        from django_celery_beat.models import PeriodicTask

        PeriodicTask.objects.filter(pk=instance.periodic_task_id).delete()


class TestingConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.testing"
    verbose_name = "Automated API Testing"

    def ready(self) -> None:
        from apps.testing.models import TestSuite

        post_delete.connect(
            _delete_suite_periodic_task,
            sender=TestSuite,
            dispatch_uid="getman.testing.delete_suite_periodic_task",
        )
