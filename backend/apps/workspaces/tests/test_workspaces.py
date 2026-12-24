import pytest
from rest_framework.test import APIClient

from apps.workspaces.models import Workspace


@pytest.mark.django_db
class TestWorkspaceAPI:
    def setup_method(self):
        self.client = APIClient()
        self.url = "/api/v1/workspaces/"

    def test_list_auto_provisions_default_workspace(self):
        Workspace.objects.all().delete()
        response = self.client.get(self.url)

        assert response.status_code == 200
        data = response.json()
        assert len(data) == 1
        assert data[0]["name"] == "Default Workspace"
        assert data[0]["is_default"] is True

    def test_create_update_and_switch_default_workspace(self):
        # Ensure initial default exists
        initial = self.client.get(self.url).json()[0]

        create_resp = self.client.post(
            self.url,
            {
                "name": "Payments API",
                "description": "Local microservices testing",
                "history_retention_days": 60,
                "default_timeout_ms": 15000,
                "is_default": True,
            },
            format="json",
        )
        assert create_resp.status_code == 201
        created = create_resp.json()
        assert created["name"] == "Payments API"
        assert created["is_default"] is True
        assert created["history_retention_days"] == 60
        assert created["default_timeout_ms"] == 15000

        # Previous default should no longer be default
        initial_refreshed = self.client.get(f"{self.url}{initial['id']}/").json()
        assert initial_refreshed["is_default"] is False

        # Partial update
        patch_resp = self.client.patch(
            f"{self.url}{created['id']}/",
            {"description": "Updated description", "default_timeout_ms": 20000},
            format="json",
        )
        assert patch_resp.status_code == 200
        assert patch_resp.json()["description"] == "Updated description"
        assert patch_resp.json()["default_timeout_ms"] == 20000

    def test_duplicate_name_case_insensitive_rejected(self):
        self.client.post(self.url, {"name": "Staging Lab"}, format="json")
        dup = self.client.post(self.url, {"name": "staging lab"}, format="json")

        assert dup.status_code == 400
        assert dup.json()["error"]["code"] == "workspace_duplicate_name"

    def test_validation_bounds_enforced(self):
        bad = self.client.post(
            self.url,
            {"name": "Invalid Bounds", "history_retention_days": 0, "default_timeout_ms": 100},
            format="json",
        )
        assert bad.status_code == 400
        assert "error" in bad.json()

    def test_cannot_delete_last_remaining_workspace(self):
        Workspace.objects.all().delete()
        only = self.client.get(self.url).json()[0]

        resp = self.client.delete(f"{self.url}{only['id']}/")
        assert resp.status_code == 400
        assert resp.json()["error"]["code"] == "workspace_last_remaining"

    def test_deleting_default_workspace_promotes_another(self):
        Workspace.objects.all().delete()
        default_ws = self.client.get(self.url).json()[0]
        second_ws = self.client.post(self.url, {"name": "Secondary"}, format="json").json()

        delete_resp = self.client.delete(f"{self.url}{default_ws['id']}/")
        assert delete_resp.status_code == 204

        remaining = self.client.get(self.url).json()
        assert len(remaining) == 1
        assert remaining[0]["id"] == second_ws["id"]
        assert remaining[0]["is_default"] is True
