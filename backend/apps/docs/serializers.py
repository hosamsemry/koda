from rest_framework import serializers

from apps.collections.models import RequestExample
from apps.execution.models import HttpMethod
from apps.workspaces.models import Workspace


class RequestExampleSerializer(serializers.ModelSerializer):
    name = serializers.CharField(max_length=160, trim_whitespace=True)
    request_method = serializers.ChoiceField(choices=HttpMethod.choices, default=HttpMethod.GET)
    request_headers = serializers.DictField(required=False, default=dict)
    response_headers = serializers.DictField(required=False, default=dict)
    response_status = serializers.IntegerField(min_value=100, max_value=599, default=200)

    class Meta:
        model = RequestExample
        fields = [
            "id",
            "request",
            "name",
            "request_method",
            "request_url",
            "request_headers",
            "request_body",
            "response_status",
            "response_headers",
            "response_body",
            "created_at",
        ]
        read_only_fields = ["id", "created_at"]

    def validate_name(self, value: str) -> str:
        if not value.strip():
            raise serializers.ValidationError("Example name cannot be blank.")
        return value.strip()


class OpenApiImportSerializer(serializers.Serializer):
    workspace_id = serializers.PrimaryKeyRelatedField(
        queryset=Workspace.objects.all(),
        source="workspace",
    )
    spec = serializers.JSONField()
