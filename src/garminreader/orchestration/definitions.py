"""Dagster definitions for the active data profile.

Locally: `uv run dagster dev` for the UI (lineage, partitions, backfills,
check results). In the cloud a scheduled container runs the same job once
through `uv run pipeline`, without a long-lived Dagster instance.
"""

import sys
from pathlib import Path

import dagster as dg
from dagster_dbt import DbtCliResource

from garminreader.orchestration import assets, checks

JOB_NAME = "daily_refresh"  # also used by cli.py to look the job up
# dbt-core from this environment: dagster-dbt otherwise prefers a dbt Fusion (dbtf) binary on PATH.
# sys.executable is the venv's python, so its sibling `dbt` is the one uv installed.
DBT_EXECUTABLE = str(Path(sys.executable).parent / "dbt")

# One job for the whole graph. Dagster orders the steps from the asset dependencies (see
# the lineage in assets.py), so there is no explicit step list here.
daily_refresh = dg.define_asset_job(
    JOB_NAME,
    selection=dg.AssetSelection.all(),
    # Partitioned by day: inferred from the raw asset. The unpartitioned assets (dbt models,
    # workout reviews) simply run in full whichever partition is selected.
    description="Ingest, build every dbt model and its tests, and run the checks.",
)

# The latest partition, which is today since the partitions end one day ahead.
# This schedule only fires when a Dagster daemon is running (`uv run dagster dev`). The
# production schedule is GitHub Actions (.github/workflows/refresh.yml) calling cli.py.
schedule = dg.build_schedule_from_partitioned_job(daily_refresh, hour_of_day=6, minute_of_hour=0)

# The code location Dagster loads (pyproject.toml's [tool.dagster] points here).
# Checks are passed separately from the assets they target; the dbt tests need no entry
# because @dbt_assets already exposes them as asset checks.
defs = dg.Definitions(
    assets=[assets.garmin_raw, assets.workout_reviews, assets.dbt_models],
    asset_checks=[checks.raw_is_fresh, checks.garmin_signals_are_fresh],
    jobs=[daily_refresh],
    schedules=[schedule],
    # The key "dbt" must match the `dbt` parameter name of assets.dbt_models.
    resources={"dbt": DbtCliResource(project_dir=assets.dbt_project, dbt_executable=DBT_EXECUTABLE)},
)
