import logging

from celery import shared_task

from apps.environments.models import Environment
from apps.testing.models import TestRunTrigger, TestSuite
from apps.testing.services.runner import TestSuiteRunnerService

logger = logging.getLogger(__name__)


@shared_task(name="apps.testing.tasks.run_scheduled_test_suite")
def run_scheduled_test_suite(test_suite_id: str) -> dict[str, str]:
    """Celery Beat task that executes a scheduled TestSuite."""
    try:
        suite = TestSuite.objects.select_related("workspace", "environment").get(id=test_suite_id)
    except TestSuite.DoesNotExist:
        logger.warning("Scheduled test suite %s no longer exists.", test_suite_id)
        return {"status": "missing", "test_suite_id": test_suite_id}

    if not suite.schedule_enabled:
        return {"status": "disabled", "test_suite_id": test_suite_id}

    run = TestSuiteRunnerService.run_suite(suite, trigger=TestRunTrigger.SCHEDULED)
    return {"status": run.status, "test_run_id": str(run.id)}


@shared_task(name="apps.testing.tasks.run_test_suite_async")
def run_test_suite_async(test_suite_id: str, environment_id: str | None = None) -> dict[str, str]:
    """Background Celery worker task for on-demand async test suite execution."""
    try:
        suite = TestSuite.objects.select_related("workspace", "environment").get(id=test_suite_id)
    except TestSuite.DoesNotExist:
        logger.warning("Async test suite %s no longer exists.", test_suite_id)
        return {"status": "missing", "test_suite_id": test_suite_id}
    env: Environment | None = None
    if environment_id:
        env = Environment.objects.filter(
            id=environment_id, workspace_id=suite.workspace_id
        ).first()
        if env is None:
            logger.warning(
                "Requested environment %s for async suite %s no longer exists; aborting run.",
                environment_id,
                test_suite_id,
            )
            return {
                "status": "missing_environment",
                "test_suite_id": test_suite_id,
                "environment_id": environment_id,
            }
    run = TestSuiteRunnerService.run_suite(
        suite,
        environment=env,
        trigger=TestRunTrigger.MANUAL,
    )
    return {"status": run.status, "test_run_id": str(run.id)}
