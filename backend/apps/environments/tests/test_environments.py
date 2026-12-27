import httpx
import pytest
from rest_framework.test import APIClient

from apps.collections.models import ApiRequest, Collection
from apps.collections.services.auth_crypto import merge_and_encrypt_auth_config
from apps.core.services.crypto import MASKED_PLACEHOLDER, REDACTED_VALUE
from apps.environments.models import Environment, Variable, VariableScope
from apps.environments.services.environments import VariableService
from apps.execution.models import AuthType, BodyType, HttpMethod, RequestHistory
from apps.execution.services.executor import (
    ExecutionRequest,
    KeyValueItem,
    RequestExecutionService,
)
from apps.workspaces.models import Workspace


@pytest.mark.django_db
class TestEnvironmentsAndVariableResolution:
    def setup_method(self):
        self.client = APIClient()
        self.ws = Workspace.objects.create(name="Env Test WS")
        self.col = Collection.objects.create(workspace=self.ws, name="Core API")

    def test_environment_crud_masking_and_secret_preservation(self):
        create = self.client.post(
            "/api/v1/environments/",
            {
                "workspace": str(self.ws.id),
                "name": "Development",
                "is_active": True,
                "variables": [
                    {"key": "base_url", "value": "http://127.0.0.1:8000", "is_secret": False},
                    {"key": "api_secret", "value": "top-secret-999", "is_secret": True},
                ],
            },
            format="json",
        )
        assert create.status_code == 201
        env_data = create.json()
        vars_by_key = {v["key"]: v for v in env_data["variables"]}

        assert vars_by_key["base_url"]["value"] == "http://127.0.0.1:8000"
        assert vars_by_key["api_secret"]["value"] == MASKED_PLACEHOLDER
        assert vars_by_key["api_secret"]["has_value"] is True

        # Ensure DB does not store secret in plaintext
        db_var = Variable.objects.get(id=vars_by_key["api_secret"]["id"])
        assert db_var.value_plain == ""
        assert "top-secret-999" not in db_var.value_encrypted
        assert VariableService.decrypt_value(db_var) == "top-secret-999"

        # Bulk update sending MASKED_PLACEHOLDER preserves existing secret
        bulk = self.client.put(
            "/api/v1/environments/variables/",
            {
                "workspace_id": str(self.ws.id),
                "scope": "environment",
                "environment_id": env_data["id"],
                "variables": [
                    {
                        "id": vars_by_key["api_secret"]["id"],
                        "key": "api_secret",
                        "value": MASKED_PLACEHOLDER,
                        "is_secret": True,
                    }
                ],
            },
            format="json",
        )
        assert bulk.status_code == 200
        db_var.refresh_from_db()
        assert VariableService.decrypt_value(db_var) == "top-secret-999"

        # Duplicate environment copies encrypted secret too
        dup = self.client.post(f"/api/v1/environments/{env_data['id']}/duplicate/")
        assert dup.status_code == 201
        cloned_var = Variable.objects.get(environment_id=dup.json()["id"], key="api_secret")
        assert VariableService.decrypt_value(cloned_var) == "top-secret-999"

    def test_variable_precedence_and_secret_redaction_during_execution(self):
        # Global: host=global.test, shared=from_global
        VariableService.sync_scope_variables(
            workspace=self.ws,
            scope=VariableScope.GLOBAL,
            items=[
                {"key": "host", "value": "global.test", "is_secret": False},
                {"key": "shared", "value": "from_global", "is_secret": False},
            ],
        )
        # Collection overrides shared
        VariableService.sync_scope_variables(
            workspace=self.ws,
            scope=VariableScope.COLLECTION,
            collection=self.col,
            items=[
                {"key": "shared", "value": "from_collection", "is_secret": False},
                {"key": "env_val", "value": "col_default", "is_secret": False},
            ],
        )
        # Environment overrides env_val & defines secret token
        env = Environment.objects.create(workspace=self.ws, name="Staging", is_active=True)
        VariableService.sync_scope_variables(
            workspace=self.ws,
            scope=VariableScope.ENVIRONMENT,
            environment=env,
            items=[
                {"key": "env_val", "value": "staging_val", "is_secret": False},
                {"key": "secret_tok", "value": "env-secret-abc", "is_secret": True},
            ],
        )

        # Saved request with masked bearer placeholder pointing to {{secret_tok}}
        saved_req = ApiRequest.objects.create(
            collection=self.col,
            name="Ping",
            method=HttpMethod.POST,
            url="https://{{host}}/{{shared}}/{{env_val}}",
            auth_type=AuthType.BEARER,
            auth_config_encrypted=merge_and_encrypt_auth_config(
                {"token": "{{secret_tok}}", "prefix": "Bearer"}
            ),
        )

        captured = {}

        def handler(request: httpx.Request) -> httpx.Response:
            captured["url"] = str(request.url)
            captured["headers"] = dict(request.headers)
            captured["body"] = request.content.decode()
            return httpx.Response(200, json={"ok": True})

        result = RequestExecutionService.execute(
            ExecutionRequest(
                workspace=self.ws,
                api_request=saved_req,
                collection=self.col,
                environment=env,
                method=HttpMethod.POST,
                url="https://{{host}}/{{shared}}/{{env_val}}",
                query_params=[KeyValueItem(key="missing", value="{{unknown_var}}")],
                headers=[KeyValueItem(key="X-Env", value="{{env_val}}")],
                body_type=BodyType.JSON,
                body_raw='{"note": "using {{secret_tok}}"}',
                auth_type=AuthType.BEARER,
                auth_config={"token": MASKED_PLACEHOLDER, "prefix": "Bearer"},
                approved_secret_hosts=["global.test"],
            ),
            transport=httpx.MockTransport(handler),
        )

        assert captured["url"].startswith("https://global.test/from_collection/staging_val")
        assert captured["headers"]["authorization"] == "Bearer env-secret-abc"
        assert captured["headers"]["x-env"] == "staging_val"
        assert "env-secret-abc" in captured["body"]
        assert result.resolved_variables_count >= 5
        assert result.unresolved_variables == ["unknown_var"]

        # Saved history must NEVER expose the decrypted secret variable anywhere!
        history = RequestHistory.objects.get(id=result.history_id)
        assert history.api_request_id == saved_req.id
        assert history.environment_id == env.id
        assert "env-secret-abc" not in history.request_body
        assert REDACTED_VALUE in history.request_body
        assert history.request_headers["Authorization"] == REDACTED_VALUE
