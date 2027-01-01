from rest_framework import serializers

from apps.collections.models import ApiRequest, Collection
from apps.collections.services.auth_crypto import normalize_auth_config_dict
from apps.core.services.settings_compat import get_compat_setting
from apps.environments.models import Environment
from apps.execution.models import AuthType, BodyType, HttpMethod, RequestHistory
from apps.workspaces.models import Workspace


class KeyValueItemSerializer(serializers.Serializer):
    key = serializers.CharField(allow_blank=True, default="")
    value = serializers.CharField(allow_blank=True, default="")
    enabled = serializers.BooleanField(default=True)


class FormDataItemSerializer(KeyValueItemSerializer):
    field_type = serializers.ChoiceField(
        choices=("text", "file"), required=False, default="text"
    )
    filename = serializers.CharField(
        max_length=255, allow_blank=True, required=False, default=""
    )
    content_type = serializers.CharField(
        max_length=255, allow_blank=True, required=False, default=""
    )
    content_base64 = serializers.CharField(allow_blank=True, required=False, default="")


class BinaryBodySerializer(serializers.Serializer):
    filename = serializers.CharField(
        max_length=255, allow_blank=True, required=False, default=""
    )
    content_type = serializers.CharField(
        max_length=255, allow_blank=True, required=False, default=""
    )
    content_base64 = serializers.CharField(allow_blank=True, required=False, default="")


class InlineAssertionSerializer(serializers.Serializer):
    target = serializers.ChoiceField(
        choices=("status_code", "header", "json_path", "response_time", "body")
    )
    property = serializers.CharField(max_length=255, allow_blank=True, required=False, default="")
    operator = serializers.ChoiceField(
        choices=(
            "eq",
            "neq",
            "gt",
            "lt",
            "gte",
            "lte",
            "contains",
            "not_contains",
            "exists",
            "not_exists",
            "regex",
            "type_is",
        )
    )
    expected_value = serializers.CharField(allow_blank=True, required=False, default="")
    enabled = serializers.BooleanField(required=False, default=True)


class ExecuteRequestSerializer(serializers.Serializer):
    workspace_id = serializers.PrimaryKeyRelatedField(
        queryset=Workspace.objects.all(),
        source="workspace",
    )
    request_id = serializers.PrimaryKeyRelatedField(
        queryset=ApiRequest.objects.select_related("collection").all(),
        source="api_request",
        required=False,
        allow_null=True,
    )
    collection_id = serializers.PrimaryKeyRelatedField(
        queryset=Collection.objects.all(),
        source="collection",
        required=False,
        allow_null=True,
    )
    environment_id = serializers.PrimaryKeyRelatedField(
        queryset=Environment.objects.all(),
        source="environment",
        required=False,
        allow_null=True,
    )
    method = serializers.ChoiceField(choices=HttpMethod.choices, default=HttpMethod.GET)
    url = serializers.CharField(max_length=4096)
    query_params = KeyValueItemSerializer(many=True, required=False, default=list)
    headers = KeyValueItemSerializer(many=True, required=False, default=list)
    body_type = serializers.ChoiceField(choices=BodyType.choices, default=BodyType.NONE)
    body_raw = serializers.CharField(allow_blank=True, required=False, default="")
    body_form = FormDataItemSerializer(many=True, required=False, default=list)
    body_binary = BinaryBodySerializer(required=False, allow_null=True, default=None)
    body_raw_content_type = serializers.CharField(
        max_length=120, allow_blank=True, required=False, default="text/plain"
    )
    auth_type = serializers.ChoiceField(choices=AuthType.choices, default=AuthType.NONE)
    auth_config = serializers.DictField(required=False, default=dict)
    timeout_ms = serializers.IntegerField(min_value=1_000, required=False, allow_null=True)
    follow_redirects = serializers.BooleanField(required=False, default=True)
    verify_ssl = serializers.BooleanField(required=False, default=True)
    save_history = serializers.BooleanField(required=False, default=True)
    assertions = InlineAssertionSerializer(many=True, required=False, default=list)
    # Hosts the user confirmed for stored secrets (see services/secret_hosts.py).
    allow_secret_hosts = serializers.ListField(
        child=serializers.CharField(max_length=300),
        required=False,
        default=list,
        max_length=20,
    )

    def validate_auth_config(self, value: dict) -> dict[str, str]:
        try:
            return normalize_auth_config_dict(value)
        except ValueError as exc:
            raise serializers.ValidationError(str(exc)) from exc

    def validate_timeout_ms(self, value: int | None) -> int | None:
        if value is None:
            return None
        max_timeout = int(
            get_compat_setting(
                "KODA_MAX_REQUEST_TIMEOUT_MS", "GETMAN_MAX_REQUEST_TIMEOUT_MS", 120_000
            )
        )
        if value > max_timeout:
            raise serializers.ValidationError(
                f"Ensure this value is less than or equal to {max_timeout}."
            )
        return value


class OAuth2TokenRequestSerializer(serializers.Serializer):
    allow_secret_hosts = serializers.ListField(
        child=serializers.CharField(max_length=300),
        required=False,
        default=list,
        max_length=20,
    )
    token_url = serializers.CharField(max_length=2048)
    client_id = serializers.CharField(max_length=512)
    client_secret = serializers.CharField(max_length=2048, allow_blank=True, default="")
    scope = serializers.CharField(max_length=512, allow_blank=True, required=False, default="")
    audience = serializers.CharField(max_length=512, allow_blank=True, required=False, default="")
    workspace_id = serializers.PrimaryKeyRelatedField(
        queryset=Workspace.objects.all(),
        required=False,
        allow_null=True,
        source="workspace",
    )
    request_id = serializers.PrimaryKeyRelatedField(
        queryset=ApiRequest.objects.select_related("collection").all(),
        required=False,
        allow_null=True,
        source="api_request",
    )
    collection_id = serializers.PrimaryKeyRelatedField(
        queryset=Collection.objects.all(),
        required=False,
        allow_null=True,
        source="collection",
    )
    environment_id = serializers.PrimaryKeyRelatedField(
        queryset=Environment.objects.all(),
        required=False,
        allow_null=True,
        source="environment",
    )


class RequestHistoryListSerializer(serializers.ModelSerializer):
    class Meta:
        model = RequestHistory
        fields = [
            "id",
            "workspace",
            "method",
            "url",
            "auth_type",
            "body_type",
            "status_code",
            "status_text",
            "response_content_type",
            "response_size_bytes",
            "response_time_ms",
            "is_error",
            "error_message",
            "executed_at",
        ]


class RequestHistoryDetailSerializer(serializers.ModelSerializer):
    class Meta:
        model = RequestHistory
        fields = [
            "id",
            "workspace",
            "method",
            "url",
            "query_params",
            "request_headers",
            "body_type",
            "request_body",
            "auth_type",
            "status_code",
            "status_text",
            "response_headers",
            "response_body",
            "response_body_truncated",
            "response_content_type",
            "response_size_bytes",
            "response_time_ms",
            "is_error",
            "error_message",
            "executed_at",
        ]


class ClearHistorySerializer(serializers.Serializer):
    workspace_id = serializers.PrimaryKeyRelatedField(
        queryset=Workspace.objects.all(),
        source="workspace",
    )
