"""The pipeline's assets: raw Garmin data (bronze), the dbt models (silver and
gold) and Claude's workout reviews, all in the configured database. See the
package docstring (orchestration/__init__.py) for how they fit together.

Raw is partitioned by day, so a backfill is "materialize these partitions" and
a failed day can be re-run on its own. Each partition fetches its day and the
day before, because Garmin keeps updating recent days after late watch syncs;
the raw store's change detection drops what did not change.

Importing this module also makes sure dbt's manifest is current (see the end of
the file): dagster-dbt reads the dbt graph from it to create one asset per model.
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

# Asset keys are the names in Dagster's graph. These three are the raw tables the Python steps
# write; the dbt sources point at the same keys (meta.dagster.asset_key), which links them.
RAW_KEY = dg.AssetKey(["raw", "garmin"])
LOADS_KEY = dg.AssetKey(["raw", "garmin_loads"])
COACH_KEY = dg.AssetKey(["raw", "coach"])
TIMEZONE = "Europe/Amsterdam"

# One partition per calendar day in Amsterdam, from GARMIN_HISTORY_START. end_offset=1 adds the
# partition of the day that is still running, so "today" exists before it is over.
daily = dg.DailyPartitionsDefinition(start_date=config.history_start(), end_offset=1, timezone=TIMEZONE)


def _raw_specs(description: str, partitions_def: dg.PartitionsDefinition | None = None) -> list[dg.AssetSpec]:
    """One ingest step writes two assets: the records, and the run markers that commit them."""
    common = {"group_name": "ingest", "kinds": {"python", "json"}, "partitions_def": partitions_def}
    return [
        dg.AssetSpec(RAW_KEY, description=description, **common),  # type: ignore[arg-type]
        dg.AssetSpec(LOADS_KEY, description="Run log: one row per successful load.", **common),  # type: ignore[arg-type]
    ]


def _results(metadata: dict[str, Any]) -> Iterator[dg.MaterializeResult[None]]:
    """A multi-asset reports each asset it built: the records with the load's numbers, then the run log."""
    yield dg.MaterializeResult(asset_key=RAW_KEY, metadata=metadata)
    yield dg.MaterializeResult(asset_key=LOADS_KEY)


@dg.multi_asset(
    name="garmin_raw",
    specs=_raw_specs("Raw Garmin Connect responses for one day (and the day before), in raw.payloads.", daily),
    retry_policy=dg.RetryPolicy(max_retries=2, delay=60, backoff=dg.Backoff.EXPONENTIAL),
)
def garmin_raw(context: dg.AssetExecutionContext) -> Iterator[dg.MaterializeResult[None]]:
    """Ingest one day's partition: Garmin's data for that day and the day before into raw.payloads.

    `context.partition_key` is the day being run ("2026-12-03"). The retry policy above retries
    the whole step twice, a minute and then two minutes later, for Garmin's passing hiccups. The
    metadata (load id, records fetched and stored) shows on the asset in the Dagster UI.
    """
    day = date.fromisoformat(context.partition_key)
    # RawStore.load writes raw.payloads and raw.loads in one transaction (storage.py), hence
    # the two assets of this multi-asset.
    result = RawStore().load("garmin", GarminSource().extract(since=day - timedelta(days=1), until=day))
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
    """Ask Claude to review the workouts that have no review yet (see the coach source).

    Not partitioned: it looks at the last week itself. Its `deps` make Dagster run it after the
    marts it reads are built, and the coach dbt source names this asset, so the review models run
    after it: the reason dbt runs in two steps (dbt_models, then dbt_models_2).
    """
    result = RawStore().load("coach", CoachSource().extract())
    return dg.MaterializeResult(metadata={"load_id": result.load_id, "reviewed": result.inserted})


# The dbt project as dagster-dbt sees it: where it lives, where profiles.yml is, and the target
# (`local`, which reads DUCKDB_PATH: a local file or md:garmin, set by configure_dbt_env).
configure_dbt_env()
dbt_project = DbtProject(
    project_dir=config.dbt_project_dir(),
    profiles_dir=config.dbt_project_dir(),
    target="local",
)


def _manifest_is_stale() -> bool:
    """Whether target/manifest.json is missing or older than any model, macro or dbt_project.yml.

    dagster-dbt builds the dbt assets from the manifest when this module is imported, so a model
    added since the last parse would otherwise be missing from the graph.
    """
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
    """Every dbt model, with its tests as asset checks.

    One function stands for all models: dagster-dbt reads them from the manifest and creates an
    asset per model. When a run needs only some of them (as in each of the two dbt steps), the
    context carries that subset and `dbt.cli` turns it into `dbt build --select ...`. `stream()`
    passes each model's result and each test's outcome to Dagster as it finishes. The `dbt`
    argument is the DbtCliResource from definitions.py, handed over by its name.
    """
    yield from dbt.cli(["build"], context=context).stream()
