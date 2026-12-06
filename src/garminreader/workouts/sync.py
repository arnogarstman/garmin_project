"""Send the workouts the page queued to Garmin Connect: `uv run garmin-workouts push`.

ops.workout_exports holds one row per day. The page writes a row with status 'pending' (a day sent
again overwrites its row); push() uploads each pending row as a workout, schedules it on its day,
and records the Garmin ids and 'sent', or 'failed' with the error. A day sent before has its old
workout deleted first, which also removes it from the Garmin calendar, so a day never holds two of
Claude's workouts. Days already past are marked 'expired' without asking Garmin. Without pending
rows nothing talks to Garmin, so the step costs the 30-minute workout checks no Garmin call.
"""

import json
import logging
from datetime import UTC, date, datetime
from typing import Any, Protocol

import duckdb

from garminreader.workouts.steps import workout

logger = logging.getLogger(__name__)

TABLE = "ops.workout_exports"

# The page (snapshot/garmin.js) writes the same columns; keep the two in step.
DDL = f"""
    create schema if not exists ops;
    create table if not exists {TABLE} (
        workout_date date primary key,
        title varchar not null,
        description varchar,
        steps json not null,
        status varchar not null,
        requested_at timestamptz not null,
        garmin_workout_id bigint,
        sent_at timestamptz,
        error varchar
    )
"""


class GarminWorkouts(Protocol):
    """The part of garminconnect.Garmin this module uses."""

    def upload_workout(self, workout_json: dict[str, Any]) -> dict[str, Any]: ...
    def schedule_workout(self, workout_id: int | str, date_str: str) -> dict[str, Any]: ...
    def delete_workout(self, workout_id: int | str) -> Any: ...


def pending(con: duckdb.DuckDBPyConnection) -> list[tuple[date, str, str, str, int | None]]:
    """The queued days: (date, title, description, steps JSON, previous Garmin workout id)."""
    con.execute(DDL)
    rows = con.execute(
        f"select workout_date, title, coalesce(description, ''), steps::varchar, garmin_workout_id "
        f"from {TABLE} where status = 'pending' order by workout_date"
    ).fetchall()
    return [(r[0], r[1], r[2], r[3], r[4]) for r in rows]


def push(con: duckdb.DuckDBPyConnection, api: GarminWorkouts, today: date | None = None) -> dict[str, int]:
    """Send every pending day; returns how many were sent, failed and expired."""
    today = today or date.today()
    counts = {"sent": 0, "failed": 0, "expired": 0}
    for day, title, description, steps, previous in pending(con):
        if day < today:
            _mark(con, day, "expired", error="the day had passed before the refresh ran")
            counts["expired"] += 1
            continue
        try:
            if previous:
                _delete_quietly(api, previous)
            created = api.upload_workout(workout(title, json.loads(steps), description))
            workout_id = int(created["workoutId"])
            api.schedule_workout(workout_id, day.isoformat())
        except Exception as exc:
            logger.exception("Could not send the workout of %s to Garmin", day)
            _mark(con, day, "failed", error=f"{type(exc).__name__}: {exc}"[:500])
            counts["failed"] += 1
            continue
        _mark(con, day, "sent", workout_id=workout_id)
        logger.info("Sent %s (%s) to Garmin as workout %s", title, day, workout_id)
        counts["sent"] += 1
    return counts


def _delete_quietly(api: GarminWorkouts, workout_id: int) -> None:
    """Delete the workout sent before for this day; one already deleted in Garmin Connect is fine."""
    try:
        api.delete_workout(workout_id)
    except Exception:
        logger.warning("Workout %s was already gone from Garmin Connect", workout_id)


def _mark(
    con: duckdb.DuckDBPyConnection, day: date, status: str, workout_id: int | None = None, error: str | None = None
) -> None:
    con.execute(
        f"update {TABLE} set status = ?, garmin_workout_id = coalesce(?, garmin_workout_id), "
        f"sent_at = ?, error = ? where workout_date = ?",
        [status, workout_id, datetime.now(UTC), error, day],
    )
