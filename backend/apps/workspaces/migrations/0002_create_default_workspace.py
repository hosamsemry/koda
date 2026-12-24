from django.db import migrations


def create_default_workspace(apps, schema_editor):
    Workspace = apps.get_model("workspaces", "Workspace")
    if not Workspace.objects.exists():
        Workspace.objects.create(
            name="Default Workspace",
            description="Default local workspace for API requests, collections, and monitors.",
            is_default=True,
        )


def noop_reverse(apps, schema_editor):
    pass


class Migration(migrations.Migration):
    dependencies = [
        ("workspaces", "0001_initial"),
    ]

    operations = [
        migrations.RunPython(create_default_workspace, noop_reverse),
    ]
