from rest_framework import serializers

from apps.collections.models import Collection
from apps.environments.models import Environment, Variable, VariableScope
from apps.environments.services.environments import VariableService
from apps.workspaces.models import Workspace


class VariableInputSerializer(serializers.Serializer):
    id = serializers.UUIDField(required=False, allow_null=True)
    key = serializers.CharField(max_length=160, allow_blank=True, default="")
    value = serializers.CharField(
        allow_blank=True, required=False, default="", trim_whitespace=False
    )
    is_secret = serializers.BooleanField(required=False, default=False)
    enabled = serializers.BooleanField(required=False, default=True)


class EnvironmentSerializer(serializers.ModelSerializer):
    name = serializers.CharField(max_length=120, trim_whitespace=True)
    variables = VariableInputSerializer(many=True, required=False, write_only=True)

    class Meta:
        model = Environment
        fields = [
            "id",
            "workspace",
            "name",
            "description",
            "is_active",
            "variables",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]

    def validate_name(self, value: str) -> str:
        if not value.strip():
            raise serializers.ValidationError("Environment name cannot be blank.")
        return value.strip()

    def to_representation(self, instance: Environment) -> dict:
        data = super().to_representation(instance)
        vars_list = getattr(instance, "prefetched_env_variables", None)
        if vars_list is None:
            vars_list = Variable.objects.filter(
                environment=instance, scope=VariableScope.ENVIRONMENT
            ).order_by("key", "created_at")
        data["variables"] = [VariableService.serialize_variable(v) for v in vars_list]
        return data


class ActivateEnvironmentSerializer(serializers.Serializer):
    workspace_id = serializers.PrimaryKeyRelatedField(
        queryset=Workspace.objects.all(),
        source="workspace",
    )
    environment_id = serializers.UUIDField(required=False, allow_null=True)


class BulkVariablesSerializer(serializers.Serializer):
    workspace_id = serializers.PrimaryKeyRelatedField(
        queryset=Workspace.objects.all(),
        source="workspace",
    )
    scope = serializers.ChoiceField(choices=VariableScope.choices)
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
    variables = VariableInputSerializer(many=True, default=list)
