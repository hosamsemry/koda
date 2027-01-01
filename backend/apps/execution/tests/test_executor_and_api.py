from datetime import timedelta
from unittest.mock import patch

import httpx
import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core.exceptions import DomainError
from apps.core.services.crypto import REDACTED_VALUE
from apps.execution.models import AuthType, BodyType, HttpMethod, RequestHistory
from apps.execution.services.executor import (
    BinaryBodyItem,
    ExecutionRequest,
    KeyValueItem,
    RequestExecutionService,
)
from apps.execution.tasks import prune_expired_history_task
from apps.workspaces.models import Workspace


@pytest.mark.django_db
class TestRequestExecutionService:
    def setup_method(self):
        self.workspace = Workspace.objects.create(
            name="Exec Test Workspace",
            history_retention_days=7,
            default_timeout_ms=10_000,
        )

    @pytest.mark.parametrize("method", HttpMethod.values)
    def test_supports_all_http_methods(self, method):
        captured = {}

        def handler(request: httpx.Request) -> httpx.Response:
            captured["method"] = request.method
            return httpx.Response(200, json={"ok": True, "method": request.method})

        result = RequestExecutionService.execute(
            ExecutionRequest(
                workspace=self.workspace,
                method=method,
                url="https://api.example.test/items",
            ),
            transport=httpx.MockTransport(handler),
        )
        assert captured["method"] == method
        assert result.status_code == 200
        assert result.is_json is True
        assert result.is_error is False
        assert result.history_id is not None

    def test_json_body_and_query_params_and_secret_redaction_in_history(self):
        captured = {}

        def handler(request: httpx.Request) -> httpx.Response:
            captured["url"] = str(request.url)
            captured["headers"] = dict(request.headers)
            captured["body"] = request.content.decode()
            return httpx.Response(
                201,
                headers={"X-Trace": "t-1", "Content-Type": "application/json"},
                json={"created": True},
            )

        result = RequestExecutionService.execute(
            ExecutionRequest(
                workspace=self.workspace,
                method=HttpMethod.POST,
                url="https://api.example.test/orders?page=1",
                query_params=[
                    KeyValueItem(key="limit", value="20", enabled=True),
                    KeyValueItem(key="ignored", value="x", enabled=False),
                ],
                headers=[KeyValueItem(key="X-Custom", value="yes", enabled=True)],
                body_type=BodyType.JSON,
                body_raw='{"item": "book"}',
                auth_type=AuthType.BEARER,
                auth_config={"token": "ultra-secret-jwt-999"},
            ),
            transport=httpx.MockTransport(handler),
        )

        assert "page=1" in captured["url"]
        assert "limit=20" in captured["url"]
        assert "ignored" not in captured["url"]
        assert captured["headers"]["authorization"] == "Bearer ultra-secret-jwt-999"
        assert captured["headers"]["content-type"] == "application/json"
        assert result.status_code == 201

        history = RequestHistory.objects.get(id=result.history_id)
        assert history.request_headers["Authorization"] == REDACTED_VALUE
        assert "ultra-secret-jwt-999" not in str(history.request_headers)
        assert history.response_headers["x-trace"] == "t-1"

    def test_urlencoded_form_data_and_raw_bodies(self):
        seen_types = []

        def handler(request: httpx.Request) -> httpx.Response:
            seen_types.append(request.headers.get("content-type", ""))
            return httpx.Response(200, text="ok")

        transport = httpx.MockTransport(handler)

        RequestExecutionService.execute(
            ExecutionRequest(
                workspace=self.workspace,
                method=HttpMethod.POST,
                url="https://api.example.test/form",
                body_type=BodyType.URLENCODED,
                body_form=[KeyValueItem(key="a", value="1")],
            ),
            transport=transport,
        )
        RequestExecutionService.execute(
            ExecutionRequest(
                workspace=self.workspace,
                method=HttpMethod.POST,
                url="https://api.example.test/multipart",
                body_type=BodyType.FORM_DATA,
                body_form=[KeyValueItem(key="field", value="val")],
            ),
            transport=transport,
        )
        RequestExecutionService.execute(
            ExecutionRequest(
                workspace=self.workspace,
                method=HttpMethod.PUT,
                url="https://api.example.test/raw",
                body_type=BodyType.RAW,
                body_raw="<ping/>",
                body_raw_content_type="application/xml",
            ),
            transport=transport,
        )

        assert "application/x-www-form-urlencoded" in seen_types[0]
        assert "multipart/form-data" in seen_types[1]
        assert "application/xml" in seen_types[2]

    def test_enforces_max_response_size_streaming_cap(self, settings):
        settings.GETMAN_MAX_RESPONSE_SIZE_BYTES = 16
        transport = httpx.MockTransport(lambda req: httpx.Response(200, text="A" * 100))

        result = RequestExecutionService.execute(
            ExecutionRequest(
                workspace=self.workspace,
                method=HttpMethod.GET,
                url="https://api.example.test/huge",
            ),
            transport=transport,
        )
        assert result.response_body_truncated is True
        assert result.response_size_bytes == 16
        assert len(result.response_body) == 16

    def test_records_timeout_error_gracefully_in_history(self):
        def timeout_handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ReadTimeout("timed out")

        result = RequestExecutionService.execute(
            ExecutionRequest(
                workspace=self.workspace,
                method=HttpMethod.GET,
                url="https://api.example.test/slow",
                timeout_ms=2000,
            ),
            transport=httpx.MockTransport(timeout_handler),
        )
        assert result.is_error is True
        assert result.status_code is None
        assert "timed out" in result.error_message.lower()
        assert RequestHistory.objects.filter(id=result.history_id, is_error=True).exists()

    def test_redacts_sensitive_fields_in_json_urlencoded_and_form_data_history(self):
        transport = httpx.MockTransport(lambda req: httpx.Response(200, text="ok"))

        r_json = RequestExecutionService.execute(
            ExecutionRequest(
                workspace=self.workspace,
                method=HttpMethod.POST,
                url="https://api.example.test/login",
                body_type=BodyType.JSON,
                body_raw='{"username": "dev", "password": "my-login-secret"}',
            ),
            transport=transport,
        )
        r_url = RequestExecutionService.execute(
            ExecutionRequest(
                workspace=self.workspace,
                method=HttpMethod.POST,
                url="https://api.example.test/token",
                body_type=BodyType.URLENCODED,
                body_form=[
                    KeyValueItem(key="client_id", value="app-1"),
                    KeyValueItem(key="client_secret", value="top-secret-xyz"),
                ],
            ),
            transport=transport,
        )
        r_form = RequestExecutionService.execute(
            ExecutionRequest(
                workspace=self.workspace,
                method=HttpMethod.POST,
                url="https://api.example.test/upload",
                body_type=BodyType.FORM_DATA,
                body_form=[
                    KeyValueItem(key="note", value="hello"),
                    KeyValueItem(key="api_key", value="form-secret-key"),
                ],
            ),
            transport=transport,
        )

        h_json = RequestHistory.objects.get(id=r_json.history_id)
        h_url = RequestHistory.objects.get(id=r_url.history_id)
        h_form = RequestHistory.objects.get(id=r_form.history_id)

        assert "my-login-secret" not in h_json.request_body
        assert REDACTED_VALUE in h_json.request_body
        assert "top-secret-xyz" not in h_url.request_body
        assert "app-1" in h_url.request_body
        assert "form-secret-key" not in h_form.request_body
        assert REDACTED_VALUE in h_form.request_body

    def test_deduplicates_case_variant_headers_and_handles_empty_form_data(self):
        captured = {}

        def handler(request: httpx.Request) -> httpx.Response:
            captured["x-custom"] = request.headers.get_list("x-custom")
            return httpx.Response(200, text="ok")

        RequestExecutionService.execute(
            ExecutionRequest(
                workspace=self.workspace,
                method=HttpMethod.POST,
                url="https://api.example.test/headers",
                headers=[
                    KeyValueItem(key="x-custom", value="first"),
                    KeyValueItem(key="X-Custom", value="second"),
                ],
                body_type=BodyType.FORM_DATA,
                body_form=[],
            ),
            transport=httpx.MockTransport(handler),
        )
        assert captured["x-custom"] == ["second"]


@pytest.mark.django_db
class TestExecutionAndHistoryAPI:
    def setup_method(self):
        self.client = APIClient()
        self.workspace = Workspace.objects.create(
            name="API Exec Workspace",
            history_retention_days=5,
        )

    def test_send_endpoint_and_history_filtering_and_clear(self):
        mock_transport = httpx.MockTransport(
            lambda req: httpx.Response(
                200 if "ok" in str(req.url) else 404,
                json={"path": req.url.path},
            )
        )

        original_execute = RequestExecutionService.execute

        def patched_execute(req, *, transport=None):
            return original_execute(req, transport=mock_transport)

        with patch.object(RequestExecutionService, "execute", side_effect=patched_execute):
            r1 = self.client.post(
                "/api/v1/execution/send/",
                {
                    "workspace_id": str(self.workspace.id),
                    "method": "GET",
                    "url": "https://api.example.test/ok",
                },
                format="json",
            )
            r2 = self.client.post(
                "/api/v1/execution/send/",
                {
                    "workspace_id": str(self.workspace.id),
                    "method": "DELETE",
                    "url": "https://api.example.test/missing",
                },
                format="json",
            )

        assert r1.status_code == 200
        assert r1.json()["status_code"] == 200
        assert r2.status_code == 200
        assert r2.json()["status_code"] == 404

        # Filter by method
        by_method = self.client.get(
            f"/api/v1/execution/history/?workspace={self.workspace.id}&method=DELETE"
        )
        assert by_method.status_code == 200
        assert by_method.json()["count"] == 1
        assert by_method.json()["results"][0]["method"] == "DELETE"

        # Filter by status_class
        by_4xx = self.client.get(
            f"/api/v1/execution/history/?workspace={self.workspace.id}&status_class=4xx"
        )
        assert by_4xx.json()["count"] == 1

        # Filter by URL search
        by_search = self.client.get(
            f"/api/v1/execution/history/?workspace={self.workspace.id}&search=/ok"
        )
        assert by_search.json()["count"] == 1

        # Detail retrieve
        history_id = by_search.json()["results"][0]["id"]
        detail = self.client.get(f"/api/v1/execution/history/{history_id}/")
        assert detail.status_code == 200
        assert (
            '"path": "/ok"' in detail.json()["response_body"]
            or "/ok" in detail.json()["response_body"]
        )

        # Clear workspace history
        cleared = self.client.post(
            "/api/v1/execution/history/clear/",
            {"workspace_id": str(self.workspace.id)},
            format="json",
        )
        assert cleared.status_code == 200
        assert cleared.json()["deleted_count"] == 2

    def test_retention_celery_task_prunes_old_records(self):
        old_item = RequestHistory.objects.create(
            workspace=self.workspace,
            method=HttpMethod.GET,
            url="https://api.example.test/old",
            status_code=200,
        )
        RequestHistory.objects.filter(id=old_item.id).update(
            executed_at=timezone.now() - timedelta(days=10)
        )
        fresh_item = RequestHistory.objects.create(
            workspace=self.workspace,
            method=HttpMethod.GET,
            url="https://api.example.test/fresh",
            status_code=200,
        )

        summary = prune_expired_history_task.delay().get(timeout=5)
        assert summary["deleted_records"] == 1
        assert not RequestHistory.objects.filter(id=old_item.id).exists()
        assert RequestHistory.objects.filter(id=fresh_item.id).exists()

    def test_non_ascii_request_header_returns_400_instead_of_500(self):
        resp = self.client.post(
            "/api/v1/execution/send/",
            {
                "workspace_id": str(self.workspace.id),
                "method": "GET",
                "url": "https://api.example.test/hello",
                "headers": [{"key": "X-Custom", "value": "héllo-secret", "enabled": True}],
                "save_history": False,
            },
            format="json",
        )
        assert resp.status_code == 400
        body = resp.json()
        assert body["error"]["code"] == "invalid_header"
        assert "héllo-secret" not in body["error"]["message"]

    def test_duplicate_set_cookie_headers_preserved_individually(self):
        cookie1 = "sid=abc; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/"
        cookie2 = "csrf=xyz; Path=/"

        def handler(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                headers=[
                    ("Content-Type", "application/json"),
                    ("Set-Cookie", cookie1),
                    ("Set-Cookie", cookie2),
                ],
                text='{"ok": true}',
            )

        result = RequestExecutionService.execute(
            ExecutionRequest(
                workspace=self.workspace,
                method=HttpMethod.GET,
                url="https://api.example.test/cookies",
                save_history=False,
            ),
            transport=httpx.MockTransport(handler),
        )
        set_cookie_rows = [
            h["value"]
            for h in result.response_headers_list
            if h["key"].lower() == "set-cookie"
        ]
        assert set_cookie_rows == [cookie1, cookie2]
        assert result.response_headers["set-cookie"] == f"{cookie1}\n{cookie2}"

    def test_zstd_decompression_and_unsupported_content_encoding_error(self):
        from compression import zstd

        class _ChunkStream(httpx.SyncByteStream):
            def __init__(self, payload: bytes) -> None:
                self._payload = payload

            def __iter__(self):
                yield self._payload

        compressed = zstd.compress(b'{"compressed":"zstd-ok"}')

        def zstd_handler(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                headers={"Content-Type": "application/json", "Content-Encoding": "zstd"},
                stream=_ChunkStream(compressed),
            )

        zstd_res = RequestExecutionService.execute(
            ExecutionRequest(
                workspace=self.workspace,
                method=HttpMethod.GET,
                url="https://api.example.test/zstd",
                save_history=False,
            ),
            transport=httpx.MockTransport(zstd_handler),
        )
        assert not zstd_res.is_error
        assert zstd_res.response_body == '{"compressed":"zstd-ok"}'

        def br_handler(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                headers={"Content-Type": "application/json", "Content-Encoding": "br"},
                stream=_ChunkStream(b"\x8b\x01\x80\x00"),
            )

        br_res = RequestExecutionService.execute(
            ExecutionRequest(
                workspace=self.workspace,
                method=HttpMethod.GET,
                url="https://api.example.test/br",
                save_history=False,
            ),
            transport=httpx.MockTransport(br_handler),
        )
        assert br_res.is_error
        assert "Unsupported Content-Encoding: br" in br_res.error_message

    def test_binary_file_body_and_multipart_file_upload(self, settings):
        import base64
        import json

        payload_bytes = b"\x89PNG\r\n\x1a\nhello-binary"
        payload_b64 = base64.b64encode(payload_bytes).decode("ascii")
        seen_requests: list[tuple[str, bytes]] = []

        def handler(request: httpx.Request) -> httpx.Response:
            seen_requests.append((request.headers.get("content-type", ""), request.content))
            return httpx.Response(200, json={"received": len(request.content)})

        transport = httpx.MockTransport(handler)

        # 1. Binary body sets Content-Type from attachment and sends raw bytes
        bin_res = RequestExecutionService.execute(
            ExecutionRequest(
                workspace=self.workspace,
                method=HttpMethod.POST,
                url="https://api.example.test/upload-binary",
                body_type=BodyType.BINARY,
                body_binary=BinaryBodyItem(
                    filename="../secret/photo.png",
                    content_type="image/png",
                    content_base64=payload_b64,
                ),
            ),
            transport=transport,
        )
        assert not bin_res.is_error
        assert bin_res.status_code == 200
        assert seen_requests[0][0] == "image/png"
        assert seen_requests[0][1] == payload_bytes

        # History records compact metadata only (sanitized filename, no raw bytes/base64)
        bin_hist = RequestHistory.objects.get(id=bin_res.history_id)
        meta = json.loads(bin_hist.request_body)
        assert meta["filename"] == "photo.png"
        assert meta["content_type"] == "image/png"
        assert meta["size_bytes"] == len(payload_bytes)
        assert payload_b64 not in bin_hist.request_body

        # 2. Multipart form-data with both text and file fields
        form_res = RequestExecutionService.execute(
            ExecutionRequest(
                workspace=self.workspace,
                method=HttpMethod.POST,
                url="https://api.example.test/upload-form",
                body_type=BodyType.FORM_DATA,
                body_form=[
                    KeyValueItem(key="title", value="Avatar"),
                    KeyValueItem(
                        key="file",
                        field_type="file",
                        filename="avatar.png",
                        content_type="image/png",
                        content_base64=payload_b64,
                    ),
                ],
            ),
            transport=transport,
        )
        assert not form_res.is_error
        assert "multipart/form-data" in seen_requests[1][0]
        assert b'name="title"' in seen_requests[1][1]
        assert b"Avatar" in seen_requests[1][1]
        assert b'filename="avatar.png"' in seen_requests[1][1]
        assert payload_bytes in seen_requests[1][1]

        form_hist = RequestHistory.objects.get(id=form_res.history_id)
        form_snapshot = json.loads(form_hist.request_body)
        assert form_snapshot[0] == {"key": "title", "value": "Avatar"}
        assert form_snapshot[1]["type"] == "file"
        assert form_snapshot[1]["filename"] == "avatar.png"
        assert form_snapshot[1]["size_bytes"] == len(payload_bytes)

        # 3. Invalid base64 is rejected cleanly
        with pytest.raises(DomainError) as exc_info:
            RequestExecutionService.execute(
                ExecutionRequest(
                    workspace=self.workspace,
                    method=HttpMethod.POST,
                    url="https://api.example.test/bad-b64",
                    body_type=BodyType.BINARY,
                    body_binary=BinaryBodyItem(
                        filename="bad.bin",
                        content_type="application/octet-stream",
                        content_base64="not-valid-base64!!!",
                    ),
                ),
                transport=transport,
            )
        assert exc_info.value.code == "invalid_file_body"

        # 4. Oversized file is rejected cleanly
        settings.KODA_MAX_REQUEST_FILE_SIZE_BYTES = 8
        with pytest.raises(DomainError) as size_exc:
            RequestExecutionService.execute(
                ExecutionRequest(
                    workspace=self.workspace,
                    method=HttpMethod.POST,
                    url="https://api.example.test/too-large",
                    body_type=BodyType.BINARY,
                    body_binary=BinaryBodyItem(
                        filename="big.bin",
                        content_type="application/octet-stream",
                        content_base64=payload_b64,
                    ),
                ),
                transport=transport,
            )
        assert size_exc.value.code == "file_too_large"

    def test_send_endpoint_accepts_binary_and_form_file_payloads(self):
        import base64

        client = APIClient()
        file_b64 = base64.b64encode(b"pdf-bytes").decode("ascii")
        captured: list[ExecutionRequest] = []

        def fake_execute(exec_req: ExecutionRequest):
            captured.append(exec_req)
            from apps.execution.services.executor import ExecutionResponse

            return ExecutionResponse(
                history_id=None,
                method=exec_req.method,
                url=exec_req.url,
                final_url=exec_req.url,
                status_code=201,
                status_text="Created",
                response_headers={},
                response_headers_list=[],
                response_body='{"ok": true}',
                response_body_truncated=False,
                response_content_type="application/json",
                is_json=True,
                response_size_bytes=12,
                response_headers_size_bytes=0,
                response_time_ms=5,
                redirect_count=0,
                is_error=False,
                error_message="",
            )

        with patch.object(RequestExecutionService, "execute", side_effect=fake_execute):
            res = client.post(
                "/api/v1/execution/send/",
                data={
                    "workspace_id": str(self.workspace.id),
                    "method": "POST",
                    "url": "https://api.example.test/files",
                    "body_type": "binary",
                    "body_binary": {
                        "filename": "report.pdf",
                        "content_type": "application/pdf",
                        "content_base64": file_b64,
                    },
                },
                format="json",
            )
            assert res.status_code == 200
            assert captured[0].body_type == BodyType.BINARY
            assert captured[0].body_binary is not None
            assert captured[0].body_binary.filename == "report.pdf"
            assert captured[0].body_binary.content_base64 == file_b64
