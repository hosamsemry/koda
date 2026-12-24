import pytest
from rest_framework.test import APIClient

from apps.core.tasks import ping_worker


@pytest.mark.django_db
def test_health_endpoint_ok():
    client = APIClient()
    response = client.get("/api/v1/health/")

    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert data["service"] == "getman-api"
    assert data["checks"]["database"]["status"] == "ok"
    assert data["checks"]["cache"]["status"] == "ok"


def test_celery_ping_worker_eager():
    result = ping_worker.delay("hello-getman")
    assert result.get(timeout=5) == {"status": "ok", "reply": "hello-getman"}
