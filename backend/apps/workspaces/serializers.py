from rest_framework import serializers

from apps.workspaces.models import Workspace


class WorkspaceSerializer(serializers.ModelSerializer):
    name = serializers.CharField(max_length=120, trim_whitespace=True)

    class Meta:
        model = Workspace
        fields = [
            "id",
            "name",
            "description",
            "history_retention_days",
            "default_timeout_ms",
            "is_default",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]

    def validate_name(self, value: str) -> str:
        if not value.strip():
            raise serializers.ValidationError("Workspace name cannot be blank.")
        return value.strip()
