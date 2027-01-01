from rest_framework import serializers

from apps.collections.models import ApiRequest, Collection, Folder
from apps.collections.services.auth_crypto import (
    mask_auth_config,
    normalize_auth_config_dict,
)
from apps.core.services.settings_compat import get_compat_setting
from apps.execution.models import AuthType, BodyType, HttpMethod
from apps.execution.serializers import KeyValueItemSerializer
from apps.workspaces.models import Workspace


class CollectionSerializer(serializers.ModelSerializer):
    name = serializers.CharField(max_length=160, trim_whitespace=True)
    default_auth_config = serializers.DictField(required=False)

    class Meta:
        model = Collection
        fields = [
            "id",
            "workspace",
            "name",
            "description",
            "default_auth_type",
            "default_auth_config",
            "position",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]

    def validate_name(self, value: str) -> str:
        if not value.strip():
            raise serializers.ValidationError("Collection name cannot be blank.")
        return value.strip()

    def validate_default_auth_config(self, value: dict) -> dict[str, str]:
        try:
            return normalize_auth_config_dict(value)
        except ValueError as exc:
            raise serializers.ValidationError(str(exc)) from exc

    def to_representation(self, instance: Collection) -> dict:
        data = super().to_representation(instance)
        data["default_auth_config"] = mask_auth_config(instance.default_auth_config_encrypted)
        return data


class FolderSerializer(serializers.ModelSerializer):
    name = serializers.CharField(max_length=160, trim_whitespace=True)

    class Meta:
        model = Folder
        fields = [
            "id",
            "collection",
            "parent",
            "name",
            "description",
            "position",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]

    def validate_name(self, value: str) -> str:
        if not value.strip():
            raise serializers.ValidationError("Folder name cannot be blank.")
        return value.strip()


class SavedFormDataItemSerializer(KeyValueItemSerializer):
    field_type = serializers.ChoiceField(
        choices=("text", "file"), required=False, default="text"
    )


class ApiRequestSerializer(serializers.ModelSerializer):
    name = serializers.CharField(max_length=200, trim_whitespace=True)
    method = serializers.ChoiceField(choices=HttpMethod.choices, default=HttpMethod.GET)
    query_params = KeyValueItemSerializer(many=True, required=False, default=list)
    headers = KeyValueItemSerializer(many=True, required=False, default=list)
    body_type = serializers.ChoiceField(choices=BodyType.choices, default=BodyType.NONE)
    body_form = SavedFormDataItemSerializer(many=True, required=False, default=list)
    auth_type = serializers.ChoiceField(choices=AuthType.choices, default=AuthType.NONE)
    auth_config = serializers.DictField(required=False)
    timeout_ms = serializers.IntegerField(min_value=1_000, required=False, allow_null=True)

    class Meta:
        model = ApiRequest
        fields = [
            "id",
            "collection",
            "folder",
            "name",
            "description",
            "method",
            "url",
            "query_params",
            "headers",
            "body_type",
            "body_raw",
            "body_form",
            "body_raw_content_type",
            "auth_type",
            "auth_config",
            "timeout_ms",
            "follow_redirects",
            "verify_ssl",
            "position",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]

    def validate_name(self, value: str) -> str:
        if not value.strip():
            raise serializers.ValidationError("Request name cannot be blank.")
        return value.strip()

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

    def to_representation(self, instance: ApiRequest) -> dict:
        from apps.testing.serializers import AssertionSerializer, VariableExtractorSerializer

        data = super().to_representation(instance)
        data["auth_config"] = mask_auth_config(instance.auth_config_encrypted)
        data["assertions"] = AssertionSerializer(instance.assertions.all(), many=True).data
        data["extractors"] = VariableExtractorSerializer(instance.extractors.all(), many=True).data
        return data


class FolderOrderItemSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    parent_id = serializers.UUIDField(required=False, allow_null=True)
    position = serializers.IntegerField(min_value=0)


class RequestOrderItemSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    folder_id = serializers.UUIDField(required=False, allow_null=True)
    position = serializers.IntegerField(min_value=0)


class ReorderCollectionSerializer(serializers.Serializer):
    folders = FolderOrderItemSerializer(many=True, required=False, default=list)
    requests = RequestOrderItemSerializer(many=True, required=False, default=list)


class ImportCollectionSerializer(serializers.Serializer):
    workspace_id = serializers.PrimaryKeyRelatedField(
        queryset=Workspace.objects.all(),
        source="workspace",
    )
    payload = serializers.DictField()
