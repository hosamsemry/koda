import base64

import httpx
import pytest

from apps.core.exceptions import DomainError
from apps.execution.models import AuthType
from apps.execution.services.auth import AuthInjectorService


def test_no_auth_returns_empty():
    res = AuthInjectorService.build_auth(AuthType.NONE, {})
    assert res.headers == {}
    assert res.query_params == []
    assert res.secrets == []


def test_basic_auth_builds_base64_header_and_tracks_secrets():
    res = AuthInjectorService.build_auth(
        AuthType.BASIC, {"username": "alice", "password": "secret-password"}
    )
    expected = base64.b64encode(b"alice:secret-password").decode("ascii")
    assert res.headers["Authorization"] == f"Basic {expected}"
    assert "secret-password" in res.secrets
    assert expected in res.secrets


def test_bearer_auth_and_oauth2_headers():
    bearer = AuthInjectorService.build_auth(AuthType.BEARER, {"token": "jwt-123"})
    assert bearer.headers["Authorization"] == "Bearer jwt-123"
    assert "jwt-123" in bearer.secrets

    oauth = AuthInjectorService.build_auth(
        AuthType.OAUTH2, {"access_token": "oa-999", "header_prefix": "Token"}
    )
    assert oauth.headers["Authorization"] == "Token oa-999"
    assert "oa-999" in oauth.secrets


def test_api_key_in_header_and_query():
    in_header = AuthInjectorService.build_auth(
        AuthType.API_KEY, {"key": "X-API-Key", "value": "k-secret", "add_to": "header"}
    )
    assert in_header.headers == {"X-API-Key": "k-secret"}
    assert in_header.query_params == []
    assert "k-secret" in in_header.secrets

    in_query = AuthInjectorService.build_auth(
        AuthType.API_KEY, {"key": "api_key", "value": "q-secret", "add_to": "query"}
    )
    assert in_query.headers == {}
    assert in_query.query_params == [("api_key", "q-secret")]
    assert "q-secret" in in_query.secrets


def test_oauth2_client_credentials_fetch():
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        body = request.content.decode()
        assert "grant_type=client_credentials" in body
        assert "client_id=my-client" in body
        assert "client_secret=my-secret" in body
        return httpx.Response(
            200,
            json={"access_token": "tok_abc", "token_type": "Bearer", "expires_in": 3600},
        )

    transport = httpx.MockTransport(handler)
    data = AuthInjectorService.fetch_oauth2_client_credentials(
        token_url="https://auth.example.test/oauth/token",
        client_id="my-client",
        client_secret="my-secret",
        scope="read:items",
        transport=transport,
    )
    assert data["access_token"] == "tok_abc"
    assert data["expires_in"] == 3600


def test_oauth2_client_credentials_handles_error_response():
    transport = httpx.MockTransport(
        lambda req: httpx.Response(401, json={"error": "invalid_client"})
    )
    with pytest.raises(DomainError) as exc_info:
        AuthInjectorService.fetch_oauth2_client_credentials(
            token_url="https://auth.example.test/oauth/token",
            client_id="bad",
            client_secret="bad",
            transport=transport,
        )
    assert exc_info.value.code == "oauth2_token_error"
