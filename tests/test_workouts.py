import json
from datetime import date
from typing import Any

import duckdb
import pytest

from garminreader.workouts import steps, sync

INTERVALS = [
    {"type": "warmup", "km": 2},
    {"repeat": 5, "steps": [{"type": "interval", "km": 1, "pace": [4.6, 4.43]}, {"type": "recovery", "sec": 120}]},
    {"type": "cooldown", "km": 2},
]


def test_intervals_become_a_garmin_workout() -> None:
    w = steps.workout("Intervals", INTERVALS, "5 x 1 km")
    assert w["sportType"]["sportTypeKey"] == "running"
    warm, group, cool = w["workoutSegments"][0]["workoutSteps"]
    assert warm["stepType"]["stepTypeKey"] == "warmup" and warm["endConditionValue"] == 2000
    assert group["type"] == "RepeatGroupDTO" and group["numberOfIterations"] == 5
    fast, jog = group["workoutSteps"]
    assert fast["targetType"]["workoutTargetTypeKey"] == "pace.zone"
    # The slower pace is the lower speed.
    assert fast["targetValueOne"] == pytest.approx(steps.mps(4.6), abs=1e-3)
    assert fast["targetValueOne"] < fast["targetValueTwo"]
    assert jog["endCondition"]["conditionTypeKey"] == "time" and jog["endConditionValue"] == 120
    assert [s["stepOrder"] for s in (warm, group, fast, jog, cool)] == [1, 2, 3, 4, 5]
    assert w["estimatedDurationInSecs"] > 30 * 60


def test_pace_order_does_not_matter() -> None:
    a = steps.workout("Easy", [{"type": "run", "km": 8, "pace": [6.0, 6.5]}])
    b = steps.workout("Easy", [{"type": "run", "km": 8, "pace": [6.5, 6.0]}])
    assert a == b


class FakeGarmin:
    def __init__(self, fail: bool = False) -> None:
        self.fail, self.uploaded, self.scheduled, self.deleted = fail, [], [], []  # type: ignore[var-annotated]

    def upload_workout(self, workout_json: dict[str, Any]) -> dict[str, Any]:
        if self.fail:
            raise RuntimeError("Garmin said no")
        self.uploaded.append(workout_json)
        return {"workoutId": 100 + len(self.uploaded)}

    def schedule_workout(self, workout_id: int | str, date_str: str) -> dict[str, Any]:
        self.scheduled.append((workout_id, date_str))
        return {}

    def delete_workout(self, workout_id: int | str) -> None:
        self.deleted.append(workout_id)


def queue(con: duckdb.DuckDBPyConnection, day: str, title: str = "Intervals") -> None:
    """What the page does: one row per day, pending, a day sent again overwriting its row."""
    con.execute(sync.DDL)
    con.execute(
        f"insert into {sync.TABLE} (workout_date, title, description, steps, status, requested_at) "
        "values (?, ?, '', ?, 'pending', now()) on conflict (workout_date) do update set "
        "title = excluded.title, steps = excluded.steps, status = 'pending', requested_at = excluded.requested_at",
        [day, title, json.dumps(INTERVALS)],
    )


def test_push_sends_schedules_and_replaces() -> None:
    con, api = duckdb.connect(), FakeGarmin()
    queue(con, "2026-12-08")
    queue(con, "2026-12-01")  # already past
    assert sync.push(con, api, today=date(2026, 12, 7)) == {"sent": 1, "failed": 0, "expired": 1}
    assert api.scheduled == [(101, "2026-12-08")]
    queue(con, "2026-12-08", "Threshold")  # sent again: the old workout goes
    sync.push(con, api, today=date(2026, 12, 7))
    assert api.deleted == [101] and api.scheduled[-1] == (102, "2026-12-08")
    assert not sync.pending(con)


def test_a_failed_upload_is_recorded() -> None:
    con = duckdb.connect()
    queue(con, "2026-12-08")
    assert sync.push(con, FakeGarmin(fail=True), today=date(2026, 12, 7))["failed"] == 1
    status, error = con.execute(f"select status, error from {sync.TABLE}").fetchone()  # type: ignore[misc]
    assert status == "failed" and "Garmin said no" in error
