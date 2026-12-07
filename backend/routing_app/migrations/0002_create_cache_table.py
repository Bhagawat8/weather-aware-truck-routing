"""Create shared Django DatabaseCache table automatically during migrations."""
from django.core.management import call_command
from django.db import migrations


def create_routing_cache_table(apps, schema_editor) -> None:
    call_command("createcachetable", "routing_cache", verbosity=0)


class Migration(migrations.Migration):
    dependencies = [
        ("routing_app", "0001_initial"),
    ]

    operations = [
        migrations.RunPython(create_routing_cache_table, migrations.RunPython.noop),
    ]
