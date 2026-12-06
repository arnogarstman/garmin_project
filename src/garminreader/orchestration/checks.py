"""Health checks beyond the dbt tests (which Dagster already runs as asset
checks): is ingest keeping up, and is the watch still syncing to Garmin?
Both read stored state, so they mean the same in a local Dagster UI and in a
one-off cloud run without a long-lived Dagster instance."""

from datetime import UTC, datetime, timedelta

import dagster as dg

from garminreader import db
from garminreader.ingest.storage import RawStore
from garminreader.orchestration.assets import RAW_KEY

MAX_INGEST_AGE = timedelta(hours=26)  # a daily run, plus slack for a slow one


# Checks default to severity ERROR: the CLI (cli.py) exits non-zero when one fails, which
# fails the scheduled GitHub Actions run. WARN checks show in the UI and logs only.


# Catches a pipeline that "succeeds" without loading anything, e.g. a schedule that stopped
# firing. It reads raw.loads, so it passes or fails the same way in any Dagster instance.
@dg.asset_check(asset=RAW_KEY, description=f"The last successful ingest is less than {MAX_INGEST_AGE} old.")
def raw_is_fresh() -> dg.AssetCheckResult:
    last = RawStore().last_loaded_at("garmin")  # latest loaded_at in raw.loads, or None
    age = datetime.now(UTC) - last if last else None
    return dg.AssetCheckResult(
        passed=age is not None and age < MAX_INGEST_AGE,
        metadata={"last_loaded_at": last.isoformat() if last else "never", "age_hours": _hours(age)},
    )


# Catches the opposite case: ingest runs fine but Garmin has nothing new, because the watch
# has not synced. The staleness rules per signal live in the dbt model, not here; this
# check only surfaces them. Attached to the dbt asset, so it runs after that model builds.
@dg.asset_check(
    asset=dg.AssetKey(["marts", "rpt_garmin_freshness"]),
    description="No freshness signal is stale: the watch uploads, sleep and daily summaries keep arriving.",
)
def garmin_signals_are_fresh() -> dg.AssetCheckResult:
    with db.connect(read_only=True) as con:
        stale = [
            row[0] for row in con.execute("select signal from marts.rpt_garmin_freshness where is_stale").fetchall()
        ]
    return dg.AssetCheckResult(
        passed=not stale,
        severity=dg.AssetCheckSeverity.WARN,  # usually the watch not synced yet, not a pipeline fault
        metadata={"stale_signals": ", ".join(stale) or "none"},
    )


def _hours(age: timedelta | None) -> float:
    """Age in hours for the check metadata; -1.0 when there has never been a load."""
    return round(age.total_seconds() / 3600, 1) if age else -1.0
