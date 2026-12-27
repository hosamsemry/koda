import pytest
from rest_framework.test import APIClient

from apps.collections.models import ApiRequest, Collection, Folder, RequestExample
from apps.core.services.crypto import REDACTED_VALUE
from apps.workspaces.models import Workspace


@pytest.mark.django_db
class TestDocsAndOpenApiAPI:
    def setup_method(self):
        self.client = APIClient()
        self.ws = Workspace.objects.create(name="Docs WS")
        self.col = Collection.objects.create(
            workspace=self.ws,
            name="Billing <API>",
            description="Invoices & payouts",
        )
        self.folder = Folder.objects.create(collection=self.col, name="Invoices", position=0)
        self.req = ApiRequest.objects.create(
            collection=self.col,
            folder=self.folder,
            name="Create Invoice",
            description="Creates a new draft invoice",
            method="POST",
            url="https://billing.example.test/v1/invoices",
            query_params=[{"key": "dry_run", "value": "false", "enabled": True}],
            headers=[{"key": "X-Idempotency", "value": "abc", "enabled": True}],
            body_type="json",
            body_raw='{"amount": 2500, "currency": "USD"}',
            auth_type="bearer",
        )

    def test_examples_redaction_and_markdown_html_docs_generation(self):
        ex_resp = self.client.post(
            "/api/v1/docs/examples/",
            {
                "request": str(self.req.id),
                "name": "201 Created",
                "request_method": "POST",
                "request_url": self.req.url,
                "request_headers": {
                    "Authorization": "Bearer secret-live-tok",
                    "Accept": "application/json",
                },
                "response_status": 201,
                "response_body": '{"id": "inv_123", "status": "draft"}',
            },
            format="json",
        )
        assert ex_resp.status_code == 201
        assert ex_resp.json()["request_headers"]["Authorization"] == REDACTED_VALUE

        # Structured JSON doc
        doc_resp = self.client.get(f"/api/v1/docs/collections/{self.col.id}/")
        assert doc_resp.status_code == 200
        doc = doc_resp.json()
        assert doc["total_requests"] == 1
        assert doc["folders"][0]["requests"][0]["examples"][0]["name"] == "201 Created"

        # Markdown export
        md_resp = self.client.get(
            f"/api/v1/docs/collections/{self.col.id}/export/?export_format=markdown"
        )
        assert md_resp.status_code == 200
        md_text = md_resp.content.decode()
        assert "# Billing &lt;API&gt;" in md_text
        assert "<API>" not in md_text
        assert "Create Invoice" in md_text
        assert "inv_123" in md_text

        # Standalone HTML export escapes angle brackets (XSS safe)
        html_resp = self.client.get(
            f"/api/v1/docs/collections/{self.col.id}/export/?export_format=html"
        )
        assert html_resp.status_code == 200
        html_text = html_resp.content.decode()
        assert "Billing &lt;API&gt;" in html_text
        assert "<API>" not in html_text

    def test_openapi_30_export_and_json_yaml_import_roundtrip(self):
        RequestExample.objects.create(
            request=self.req,
            name="Created",
            request_method="POST",
            request_url=self.req.url,
            response_status=201,
            response_body='{"id": "inv_1", "amount": 2500}',
        )

        exported = self.client.get(
            f"/api/v1/docs/collections/{self.col.id}/export/?export_format=openapi"
        )
        assert exported.status_code == 200
        spec = exported.json()
        assert spec["openapi"] == "3.0.3"
        assert "/v1/invoices" in spec["paths"]
        assert "post" in spec["paths"]["/v1/invoices"]
        assert "bearerAuth" in spec["components"]["securitySchemes"]

        # Import exported OpenAPI JSON back into workspace
        imp_json = self.client.post(
            "/api/v1/docs/openapi/import/",
            {"workspace_id": str(self.ws.id), "spec": spec},
            format="json",
        )
        assert imp_json.status_code == 201
        new_col_id = imp_json.json()["id"]
        assert Folder.objects.filter(collection_id=new_col_id, name="Invoices").exists()
        imported_req = ApiRequest.objects.get(collection_id=new_col_id, name="Create Invoice")
        assert imported_req.method == "POST"
        assert imported_req.auth_type == "bearer"
        assert imported_req.examples.count() == 1

        # Import raw YAML OpenAPI spec too
        yaml_spec = """
openapi: 3.0.3
info:
  title: Pet Store YAML
servers:
  - url: https://pets.example.test
paths:
  /pets/{petId}:
    get:
      summary: Get Pet
      tags:
        - Pets
      parameters:
        - name: expand
          in: query
          schema:
            type: string
            example: owner
      responses:
        '200':
          description: Pet found
          content:
            application/json:
              example:
                id: 7
                name: Milo
"""
        imp_yaml = self.client.post(
            "/api/v1/docs/openapi/import/",
            {"workspace_id": str(self.ws.id), "spec": yaml_spec},
            format="json",
        )
        assert imp_yaml.status_code == 201
        yaml_col_id = imp_yaml.json()["id"]
        pet_req = ApiRequest.objects.get(collection_id=yaml_col_id, name="Get Pet")
        assert pet_req.url == "{{base_url}}/pets/{{petId}}"
        assert pet_req.query_params[0] == {"key": "expand", "value": "owner", "enabled": True}
        assert pet_req.examples.count() == 1

    def test_audit_hardening_redaction_path_params_refs_and_form_html(self) -> None:
        # Request with sensitive URL query, sensitive JSON body, path param, and pipe in header
        secret_req = ApiRequest.objects.create(
            collection=self.col,
            folder=self.folder,
            name="Login & Update",
            method="POST",
            url="https://api.example.test/v1/users/{{userId}}?api_key=sk_live_999&mode=full",
            query_params=[{"key": "api_key", "value": "sk_live_999", "enabled": True}],
            headers=[{"key": "X-Pipe", "value": "a|b", "enabled": True}],
            body_type="json",
            body_raw='{"email": "dev@example.test", "password": "super-secret-password"}',
            auth_type="bearer",
        )
        # Form-data request to verify HTML parity
        ApiRequest.objects.create(
            collection=self.col,
            folder=self.folder,
            name="Upload Form",
            method="POST",
            url="https://api.example.test/v1/upload",
            body_type="urlencoded",
            body_form=[
                {"key": "client_secret", "value": "topsecret123", "enabled": True},
                {"key": "grant_type", "value": "client_credentials", "enabled": True},
            ],
        )

        # Create example with sensitive URL query, JSON body, and response Set-Cookie
        ex_resp = self.client.post(
            "/api/v1/docs/examples/",
            {
                "request": str(secret_req.id),
                "name": "200 Login OK",
                "request_method": "POST",
                "request_url": "https://api.example.test/v1/users/42?api_key=sk_live_999",
                "request_headers": {"Authorization": "Bearer secret-jwt"},
                "request_body": (
                    '{"email": "dev@example.test", "password": "super-secret-password"}'
                ),
                "response_status": 200,
                "response_headers": {
                    "Set-Cookie": "session=abc123",
                    "Content-Type": "application/json",
                },
                "response_body": '{"ok": true}',
            },
            format="json",
        )
        assert ex_resp.status_code == 201
        ex_data = ex_resp.json()
        assert "sk_live_999" not in ex_data["request_url"]
        assert "super-secret-password" not in ex_data["request_body"]
        assert ex_data["request_headers"]["Authorization"] == "[REDACTED]"
        assert ex_data["response_headers"]["Set-Cookie"] == "[REDACTED]"

        # Verify Markdown redacts secrets and escapes pipes
        md = self.client.get(
            f"/api/v1/docs/collections/{self.col.id}/export/?export_format=markdown"
        ).content.decode("utf-8")
        assert "sk_live_999" not in md
        assert "super-secret-password" not in md
        assert "topsecret123" not in md
        assert "a\\|b" in md

        # Verify HTML renders form-body fields and redacts secrets
        html_doc = self.client.get(
            f"/api/v1/docs/collections/{self.col.id}/export/?export_format=html"
        ).content.decode("utf-8")
        assert "sk_live_999" not in html_doc
        assert "super-secret-password" not in html_doc
        assert "topsecret123" not in html_doc
        assert "grant_type" in html_doc

        # Verify OpenAPI 3.0 export includes required path param and redacts secrets
        spec = self.client.get(
            f"/api/v1/docs/collections/{self.col.id}/export/?export_format=openapi"
        ).json()
        op = spec["paths"]["/v1/users/{userId}"]["post"]
        assert {
            "name": "userId",
            "in": "path",
            "required": True,
            "schema": {"type": "string"},
        } in op["parameters"]
        query_p = next(p for p in op["parameters"] if p["name"] == "api_key")
        assert query_p["schema"]["example"] == "[REDACTED]"
        body_ex = op["requestBody"]["content"]["application/json"]["example"]
        assert body_ex["password"] == "[REDACTED]"

        # Verify OpenAPI import resolves $ref parameters & $ref responses and normalizes path
        yaml_with_refs = """
openapi: 3.0.3
info:
  title: Ref API
servers:
  - url: https://ref.example.test
components:
  parameters:
    PageParam:
      name: page
      in: query
      schema:
        type: integer
        default: 2
  responses:
    ItemOk:
      description: Resolved Item
      content:
        application/json:
          example:
            status: ready
paths:
  items/{id}:
    get:
      summary: Fetch Item
      parameters:
        - $ref: '#/components/parameters/PageParam'
      responses:
        '200':
          $ref: '#/components/responses/ItemOk'
        '999':
          description: Invalid status
"""
        imp = self.client.post(
            "/api/v1/docs/openapi/import/",
            {"workspace_id": str(self.ws.id), "spec": yaml_with_refs},
            format="json",
        )
        assert imp.status_code == 201
        ref_req = ApiRequest.objects.get(collection_id=imp.json()["id"], name="Fetch Item")
        assert ref_req.url == "{{base_url}}/items/{{id}}"
        assert ref_req.query_params == [{"key": "page", "value": "2", "enabled": True}]
        assert ref_req.examples.count() == 1
        assert ref_req.examples.first().name == "Resolved Item"
