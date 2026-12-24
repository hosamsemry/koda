from celery import shared_task


@shared_task(name="apps.core.tasks.ping_worker")
def ping_worker(payload: str = "pong") -> dict[str, str]:
    """Diagnostic task to verify Celery worker execution."""
    return {"status": "ok", "reply": payload}
