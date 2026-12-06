"""The pipeline's assets: raw Garmin data (bronze), the dbt models (silver and
gold) and Claude's workout reviews, all in the configured database.

Raw is partitioned by day, so a backfill is "materialize these partitions" and
a failed day can be re-run on its own. Each partition fetches its day and the
day before, because Garmin keeps updating recent days after late watch syncs;
the raw store's change detection drops what did not change.

Lineage, as Dagster sees it:

    raw/garmin + raw/garmin_loads    (garmin_raw, partitioned by day)
        -> dbt staging/garmin -> dbt marts
        -> raw/coach                 (workout_reviews, reads the marts)
        -> dbt staging/coach -> marts.fct_workout_reviews

The dbt models are one asset per model inside a single `@dbt_assets` op. dbt
`sources:` map to the raw asset keys here through `meta.dagster.asset_key`
(see transform/models/staging/*/_*__sources.yml). That mapping is what wires
the edges above, so Dagster splits the dbt op into two runs: everything
upstream of `workout_reviews` first, then the coach models after it.
"""

from collections.abc import Iterator
from datetime import date, timedelta
from typing import Any

import dagster as dg
from dagster_dbt import DbtCliResource, DbtProject, dbt_assets
from dbt.cli.main import dbtRunner

from garminreader import config
from garminreader.ingest.sources.coach.source import CoachSource
from garminreader.ingest.sources.garmin.source import GarminSource
from garminreader.ingest.storage import RawStore
from garminreader.transform import configure_dbt_env

# Asset keys for the raw layer. Physically all three live in raw.payloads / raw.loads;
# the keys are logical views of those tables per source, and must match the
# `meta.dagster.asset_key` values in the dbt source definitions.
RAW_KEY = dg.AssetKey(["raw", "garmin"])  # raw.payloads where source = 'garmin'
LOADS_KEY = dg.AssetKey(["raw", "garmin_loads"])  # raw.loads, the run log
COACH_KEY = dg.AssetKey(["raw", "coach"])  # raw.payloads where source = 'coach'
# The day boundary for partitions and for "today" in the CLI: a run at 00:30 local time
# belongs to the new day, not to yesterday in UTC.
TIMEZONE = "Europe/Amsterdam"

# One partition per calendar day since GARMIN_HISTORY_START. By default Dagster's last
# partition is yesterday (a day is only "complete" once it is over); end_offset=1 adds
# today, so the daily run and the intraday refreshes can load the day in progress.
daily = dg.DailyPartitionsDefinition(start_date=config.history_start(), end_offset=1, timezone=TIMEZONE)


def _raw_specs(description: str, partitions_def: dg.PartitionsDefinition | None = None) -> list[dg.AssetSpec]:
    """One ingest step writes two assets: the records, and the run markers that commit them.

    RawStore.load writes both in one transaction, so they are declared as one multi-asset
    (one op, two outputs) rather than two assets that could materialize independently.
    raw.loads is its own asset because dbt's source freshness reads it.
    """
    # `kinds` only drives the icons in the Dagster UI.
    common = {"group_name": "ingest", "kinds": {"python", "json"}, "partitions_def": partitions_def}
    return [
        dg.AssetSpec(RAW_KEY, description=description, **common),  # type: ignore[arg-type]
        dg.AssetSpec(LOADS_KEY, description="Run log: one row per successful load.", **common),  # type: ignore[arg-type]
    ]


def _results(metadata: dict[str, Any]) -> Iterator[dg.MaterializeResult[None]]:
    """Report both outputs of the multi-asset; the load's stats go on the records asset.

    The data is already written by RawStore, so there is no IO manager involved: these
    results only tell Dagster the assets were materialized, with metadata for the UI.
    """
    yield dg.MaterializeResult(asset_key=RAW_KEY, metadata=metadata)
    yield dg.MaterializeResult(asset_key=LOADS_KEY)


@dg.multi_asset(
    name="garmin_raw",
    specs=_raw_specs("Raw Garmin Connect responses for one day (and the day before), in raw.payloads.", daily),
    # Garmin Connect rate limits and has transient 5xx errors: retry after 1, then 2 minutes.
    # Safe because a load is one transaction and unchanged records are skipped on rewrite.
    retry_policy=dg.RetryPolicy(max_retries=2, delay=60, backoff=dg.Backoff.EXPONENTIAL),
)
def garmin_raw(context: dg.AssetExecutionContext) -> Iterator[dg.MaterializeResult[None]]:
    day = date.fromisoformat(context.partition_key)
    # Fetch [day - 1, day]: late watch syncs revise yesterday (sleep, HRV, daily summary).
    # RawStore.load writes raw.payloads and raw.loads in one transaction (storage.py), hence
    # the two assets of this multi-asset.
    result = RawStore().load("garmin", GarminSource().extract(since=day - timedelta(days=1), until=day))
    # fetched = records returned by the API; stored = new or changed records actually written.
    yield from _results({"load_id": result.load_id, "fetched": result.fetched, "stored": result.inserted})


@dg.asset(
    key=COACH_KEY,
    group_name="coach",
    kinds={"python", "json"},
    # The marts the reviews read. dbt models the reviews in turn, so Dagster runs dbt in two
    # steps with this one in between.
    deps=[dg.AssetKey(["marts", name]) for name in ("fct_activities", "fct_daily_health", "fct_race_predictions")],
    description="Claude's review of each new workout, in raw.payloads (source coach).",
)
def workout_reviews() -> dg.MaterializeResult[None]:
    # Not partitioned: CoachSource picks its own window (workouts of the last 7 days that
    # have no review yet, at most 5 per run), so any run catches up on what is missing.
    result = RawStore().load("coach", CoachSource().extract())
    return dg.MaterializeResult(metadata={"load_id": result.load_id, "reviewed": result.inserted})


# Everything below runs at import time, because `@dbt_assets` needs a manifest.json to build
# the asset definitions from: Dagster reads the dbt graph (models, tests, sources and their
# meta) out of it when the code location loads.

# Sets DUCKDB_PATH and the dbt dirs in the environment, which profiles.yml reads, so dbt
# points at the same database (local file or MotherDuck) as the ingest code.
configure_dbt_env()
dbt_project = DbtProject(
    project_dir=config.dbt_project_dir(),
    profiles_dir=config.dbt_project_dir(),
    target="local",
)


def _manifest_is_stale() -> bool:
    """True when target/manifest.json is missing or older than any model, macro or the project file."""
    if not dbt_project.manifest_path.exists():
        return True
    built = dbt_project.manifest_path.stat().st_mtime
    sources = [*config.dbt_project_dir().glob("models/**/*"), *config.dbt_project_dir().glob("macros/**/*")]
    return any(f.stat().st_mtime > built for f in [*sources, config.dbt_project_dir() / "dbt_project.yml"])


if _manifest_is_stale():
    # dbt-core in process, not dagster-dbt's preparer: that one prefers a dbt Fusion (dbtf)
    # binary on PATH.
    parsed = dbtRunner().invoke(["parse", "--quiet", "--target", dbt_project.target or "local"])
    if not parsed.success:
        raise RuntimeError(f"dbt parse failed: {parsed.exception}")


@dbt_assets(manifest=dbt_project.manifest_path, project=dbt_project)
def dbt_models(context: dg.AssetExecutionContext, dbt: DbtCliResource):  # type: ignore[no-untyped-def]
    """Every dbt model, with its tests as asset checks."""
    # Passing `context` makes dagster-dbt add a `--select` for just the models this step
    # should run, which is how the two dbt steps around workout_reviews each build only
    # their half. `stream()` turns dbt's events into materializations and check results
    # as they happen. The `dbt` resource is configured in definitions.py.
    yield from dbt.cli(["build"], context=context).stream()
