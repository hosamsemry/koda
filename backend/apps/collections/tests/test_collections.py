import pytest
from rest_framework.test import APIClient

from apps.collections.models import ApiRequest, Collection, Folder
from apps.core.services.crypto import MASKED_PLACEHOLDER
from apps.workspaces.models import Workspace


@pytest.mark.django_db
class TestCollectionsAndRequestsAPI:
    def setup_method(self):
        self.client = APIClient()
        self.ws = Workspace.objects.create(name="Collections WS")

    def test_collection_folder_request_tree_duplicate_and_reorder(self):
        col = self.client.post(
            "/api/v1/collections/",
            {"workspace": str(self.ws.id), "name": "Orders API", "description": "Core orders"},
            format="json",
        )
        assert col.status_code == 201
        col_id = col.json()["id"]

        parent_folder = self.client.post(
            "/api/v1/collections/folders/",
            {"collection": col_id, "name": "v1"},
            format="json",
        )
        assert parent_folder.status_code == 201
        parent_id = parent_folder.json()["id"]

        child_folder = self.client.post(
            "/api/v1/collections/folders/",
            {"collection": col_id, "parent": parent_id, "name": "Payments"},
            format="json",
        )
        assert child_folder.status_code == 201
        child_id = child_folder.json()["id"]

        # Circular parent move must be rejected
        cycle = self.client.patch(
            f"/api/v1/collections/folders/{parent_id}/",
            {"parent": child_id},
            format="json",
        )
        assert cycle.status_code == 400
        assert cycle.json()["error"]["code"] == "circular_folder_parent"

        # Save request with bearer secret — must be encrypted at rest & masked in response
        req_resp = self.client.post(
            "/api/v1/collections/requests/",
            {
                "collection": col_id,
                "folder": child_id,
                "name": "Create Payment",
                "method": "POST",
                "url": "{{base_url}}/payments",
                "auth_type": "bearer",
                "auth_config": {"token": "live-secret-token", "prefix": "Bearer"},
                "body_type": "json",
                "body_raw": '{"amount": 100}',
            },
            format="json",
        )
        assert req_resp.status_code == 201
        req_data = req_resp.json()
        assert req_data["auth_config"]["token"] == MASKED_PLACEHOLDER
        db_req = ApiRequest.objects.get(id=req_data["id"])
        assert "live-secret-token" not in db_req.auth_config_encrypted

        # Updating with masked placeholder preserves existing secret
        patch_resp = self.client.patch(
            f"/api/v1/collections/requests/{req_data['id']}/",
            {
                "name": "Create Payment v2",
                "auth_config": {"token": MASKED_PLACEHOLDER, "prefix": "Bearer"},
            },
            format="json",
        )
        assert patch_resp.status_code == 200
        assert patch_resp.json()["auth_config"]["token"] == MASKED_PLACEHOLDER

        # Duplicate request
        dup = self.client.post(f"/api/v1/collections/requests/{req_data['id']}/duplicate/")
        assert dup.status_code == 201
        dup_id = dup.json()["id"]
        assert dup.json()["name"].endswith("(copy)")
        assert dup.json()["auth_config"]["token"] == MASKED_PLACEHOLDER

        # Reorder & move duplicated request to collection root
        reorder = self.client.post(
            f"/api/v1/collections/{col_id}/reorder/",
            {
                "folders": [{"id": parent_id, "parent_id": None, "position": 0}],
                "requests": [
                    {"id": dup_id, "folder_id": None, "position": 0},
                    {"id": req_data["id"], "folder_id": child_id, "position": 0},
                ],
            },
            format="json",
        )
        assert reorder.status_code == 200

        # Fetch tree
        tree_resp = self.client.get(f"/api/v1/collections/tree/?workspace={self.ws.id}")
        assert tree_resp.status_code == 200
        tree = tree_resp.json()
        assert len(tree) == 1
        assert len(tree[0]["requests"]) == 1
        assert tree[0]["requests"][0]["id"] == dup_id
        assert tree[0]["folders"][0]["subfolders"][0]["requests"][0]["id"] == req_data["id"]

    def test_native_and_postman_v21_export_and_import_roundtrip(self):
        col = Collection.objects.create(workspace=self.ws, name="Shop API", description="Store")
        fld = Folder.objects.create(collection=col, name="Products", position=0)
        ApiRequest.objects.create(
            collection=col,
            folder=fld,
            name="List Products",
            method="GET",
            url="https://api.shop.test/products",
            query_params=[{"key": "limit", "value": "10", "enabled": True}],
            headers=[{"key": "Accept", "value": "application/json", "enabled": True}],
            auth_type="bearer",
            auth_config_encrypted="",
            position=0,
        )

        # Native export -> import (and legacy getman_version import compatibility)
        native = self.client.get(f"/api/v1/collections/{col.id}/export/?export_format=native")
        assert native.status_code == 200
        assert native.json()["koda_version"] == "1.0"

        reimported_native = self.client.post(
            "/api/v1/collections/import/",
            {"workspace_id": str(self.ws.id), "payload": native.json()},
            format="json",
        )
        assert reimported_native.status_code == 201

        legacy_payload = {"getman_version": "1.0", "collection": native.json()["collection"]}
        reimported_legacy = self.client.post(
            "/api/v1/collections/import/",
            {"workspace_id": str(self.ws.id), "payload": legacy_payload},
            format="json",
        )
        assert reimported_legacy.status_code == 201

        # Postman v2.1 export -> import
        postman = self.client.get(f"/api/v1/collections/{col.id}/export/?export_format=postman")
        assert postman.status_code == 200
        pm_data = postman.json()
        assert pm_data["info"]["schema"].endswith("v2.1.0/collection.json")
        assert pm_data["item"][0]["name"] == "Products"

        reimported_pm = self.client.post(
            "/api/v1/collections/import/",
            {"workspace_id": str(self.ws.id), "payload": pm_data},
            format="json",
        )
        assert reimported_pm.status_code == 201
        imported_id = reimported_pm.json()["id"]
        assert Folder.objects.filter(collection_id=imported_id, name="Products").exists()
        imported_req = ApiRequest.objects.get(collection_id=imported_id, name="List Products")
        assert imported_req.method == "GET"
        assert imported_req.query_params[0]["key"] == "limit"

    def test_cross_workspace_move_rejected_and_postman_structured_url_and_var_export(self):
        other_ws = Workspace.objects.create(name="Other WS")
        col_a = Collection.objects.create(workspace=self.ws, name="Col A")
        col_b = Collection.objects.create(workspace=other_ws, name="Col B")
        req = self.client.post(
            "/api/v1/collections/requests/",
            {
                "collection": str(col_a.id),
                "name": "Templated Auth",
                "method": "GET",
                "url": "{{base_url}}/me",
                "auth_type": "bearer",
                "auth_config": {"token": "{{api_token}}", "prefix": "Bearer"},
            },
            format="json",
        ).json()

        # Moving request to collection in another workspace must be rejected
        move_resp = self.client.patch(
            f"/api/v1/collections/requests/{req['id']}/",
            {"collection": str(col_b.id)},
            format="json",
        )
        assert move_resp.status_code == 400
        assert move_resp.json()["error"]["code"] == "cross_workspace_access"

        # Exporting preserves pure {{api_token}} template while stripping literal secrets
        exported = self.client.get(
            f"/api/v1/collections/{col_a.id}/export/?export_format=native"
        ).json()
        assert exported["collection"]["requests"][0]["auth_config"]["token"] == "{{api_token}}"

        # Importing Postman v2.1 without url.raw reconstructs URL & deduplicates variables
        pm_no_raw = {
            "info": {"name": "Structured URL API", "schema": "v2.1"},
            "variable": [
                {"key": "env", "value": "dev"},
                {"key": "env", "value": "prod"},
            ],
            "item": [
                {
                    "name": "Get Status",
                    "request": {
                        "method": "GET",
                        "url": {
                            "protocol": "https",
                            "host": ["api", "example", "test"],
                            "port": "8443",
                            "path": ["v2", "status"],
                        },
                    },
                }
            ],
        }
        imp = self.client.post(
            "/api/v1/collections/import/",
            {"workspace_id": str(self.ws.id), "payload": pm_no_raw},
            format="json",
        )
        assert imp.status_code == 201
        imported_col_id = imp.json()["id"]
        imported_req = ApiRequest.objects.get(collection_id=imported_col_id, name="Get Status")
        assert imported_req.url == "https://api.example.test:8443/v2/status"
        col_vars = list(
            Collection.objects.get(id=imported_col_id).variables.values_list("key", "value_plain")
        )
        assert col_vars == [("env", "prod")]
