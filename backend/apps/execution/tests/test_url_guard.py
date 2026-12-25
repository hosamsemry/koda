import pytest

from apps.execution.services.url_guard import UrlSafetyError, UrlSafetyService


def test_allows_http_and_https_including_local_ips_by_default():
    assert UrlSafetyService.validate_and_prepare("http://localhost:3000/api") == (
        "http://localhost:3000/api"
    )
    assert UrlSafetyService.validate_and_prepare("http://127.0.0.1:8080/health") == (
        "http://127.0.0.1:8080/health"
    )
    assert UrlSafetyService.validate_and_prepare("http://192.168.1.50/status") == (
        "http://192.168.1.50/status"
    )
    assert UrlSafetyService.validate_and_prepare("https://example.com/v1") == (
        "https://example.com/v1"
    )


@pytest.mark.parametrize(
    "bad_url",
    [
        "",
        "   ",
        "file:///etc/passwd",
        "ftp://example.com/file",
        "gopher://127.0.0.1:6379/_INFO",
        "javascript:alert(1)",
        "http://",
        "not-a-url",
    ],
)
def test_rejects_dangerous_or_malformed_urls(bad_url):
    with pytest.raises(UrlSafetyError):
        UrlSafetyService.validate_and_prepare(bad_url)


@pytest.mark.parametrize(
    "private_url",
    [
        "http://127.0.0.1:8000/",
        "http://localhost:8000/",
        "http://10.0.0.5/internal",
        "http://192.168.1.10/admin",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]:8000/",
        "http://[::ffff:127.0.0.1]:8000/",
        "http://[::ffff:169.254.169.254]/latest/meta-data/",
    ],
)
def test_blocks_private_ips_when_ssrf_guard_enabled(private_url):
    with pytest.raises(UrlSafetyError) as exc_info:
        UrlSafetyService.validate_and_prepare(private_url, block_private_ips=True)
    assert exc_info.value.code == "ssrf_blocked"


def test_rewrites_localhost_for_docker_when_enabled():
    rewritten = UrlSafetyService.validate_and_prepare(
        "http://localhost:4000/users?active=1",
        block_private_ips=False,
        rewrite_localhost_for_docker=True,
    )
    assert rewritten == "http://host.docker.internal:4000/users?active=1"

    rewritten_ip = UrlSafetyService.validate_and_prepare(
        "http://127.0.0.1:9000/ping",
        block_private_ips=False,
        rewrite_localhost_for_docker=True,
    )
    assert rewritten_ip == "http://host.docker.internal:9000/ping"
