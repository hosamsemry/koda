import json
import logging

import pytest
from cryptography.fernet import Fernet

from apps.core.logging import JsonLogFormatter, SecretRedactionFilter
from apps.core.services.crypto import (
    MASKED_PLACEHOLDER,
    REDACTED_VALUE,
    EncryptionError,
    EncryptionService,
    redact_mapping,
    redact_secrets_in_text,
)


def test_encrypt_decrypt_roundtrip():
    key = Fernet.generate_key().decode()
    service = EncryptionService(raw_keys=key)

    ciphertext = service.encrypt("super-secret-api-key")
    assert ciphertext != "super-secret-api-key"
    assert service.decrypt(ciphertext) == "super-secret-api-key"


def test_encrypt_decrypt_empty_string():
    key = Fernet.generate_key().decode()
    service = EncryptionService(raw_keys=key)
    assert service.encrypt("") == ""
    assert service.decrypt("") == ""


def test_encrypt_decrypt_json_roundtrip():
    key = Fernet.generate_key().decode()
    service = EncryptionService(raw_keys=key)
    payload = {"username": "dev", "password": "s3cr3t!"}

    token = service.encrypt_json(payload)
    assert "s3cr3t!" not in token
    assert service.decrypt_json(token) == payload
    assert service.decrypt_json("") == {}


def test_multi_fernet_key_rotation():
    old_key = Fernet.generate_key().decode()
    new_key = Fernet.generate_key().decode()

    old_service = EncryptionService(raw_keys=old_key)
    token_from_old = old_service.encrypt("rotated-secret")

    rotated_service = EncryptionService(raw_keys=f"{new_key},{old_key}")
    assert rotated_service.decrypt(token_from_old) == "rotated-secret"


def test_decrypt_with_wrong_key_raises():
    service_a = EncryptionService(raw_keys=Fernet.generate_key().decode())
    service_b = EncryptionService(raw_keys=Fernet.generate_key().decode())

    ciphertext = service_a.encrypt("secret")
    with pytest.raises(EncryptionError):
        service_b.decrypt(ciphertext)


def test_missing_key_raises_when_not_debug(settings):
    settings.DEBUG = False
    settings.GETMAN_ENCRYPTION_KEY = ""
    service = EncryptionService()
    with pytest.raises(EncryptionError):
        service.encrypt("secret")


def test_mask_and_redaction_helpers():
    assert EncryptionService.mask_secret("abc") == MASKED_PLACEHOLDER
    assert EncryptionService.mask_secret("") == ""

    headers = {
        "Content-Type": "application/json",
        "Authorization": "Bearer live-secret-token",
        "X-API-Key": "my-api-key",
        "nested": {"client_secret": "shh", "public": "ok"},
    }
    redacted = redact_mapping(headers)
    assert redacted["Content-Type"] == "application/json"
    assert redacted["Authorization"] == REDACTED_VALUE
    assert redacted["X-API-Key"] == REDACTED_VALUE
    assert redacted["nested"]["client_secret"] == REDACTED_VALUE
    assert redacted["nested"]["public"] == "ok"

    text = "token=abc12345 and short=abc"
    assert redact_secrets_in_text(text, ["abc", "abc12345"]) == (
        f"token={REDACTED_VALUE} and short={REDACTED_VALUE}"
    )


def test_structured_logging_redacts_tokens_and_extra_secrets():
    record = logging.LogRecord(
        name="apps.test",
        level=logging.INFO,
        pathname=__file__,
        lineno=1,
        msg="Upstream call failed with Bearer eyJhbGciOi.secret.sig",
        args=(),
        exc_info=None,
    )
    record.api_key = "top-secret"
    record.request_id = "req-123"

    SecretRedactionFilter().filter(record)
    formatted = json.loads(JsonLogFormatter().format(record))

    assert "eyJhbGciOi" not in formatted["message"]
    assert REDACTED_VALUE in formatted["message"]
    assert formatted["context"]["api_key"] == REDACTED_VALUE
    assert formatted["context"]["request_id"] == "req-123"
