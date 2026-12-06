"""The page's workout steps as a Garmin Connect running workout (the JSON upload_workout takes).

A step from the page is one of:
- {"type": "run" | "warmup" | "cooldown" | "interval", "km": float} or {..., "sec": int}, with an
  optional "pace": [a, b] in min/km (either order) for a pace target;
- {"type": "recovery", "sec": int}, a jog without a target;
- {"repeat": n, "steps": [...]}, a group repeated n times.

Garmin wants pace targets as speeds in m/s, the slower pace as targetValueOne; ids and keys follow
garminconnect.workout (StepType, ConditionType, TargetType).
"""

from typing import Any

from garminconnect.workout import ConditionType, SportType, StepType, TargetType

RUNNING = {"sportTypeId": SportType.RUNNING, "sportTypeKey": "running", "displayOrder": 1}
_STEP_TYPES = {
    "warmup": (StepType.WARMUP, "warmup", 1),
    "cooldown": (StepType.COOLDOWN, "cooldown", 2),
    "interval": (StepType.INTERVAL, "interval", 3),
    "run": (StepType.INTERVAL, "interval", 3),
    "recovery": (StepType.RECOVERY, "recovery", 4),
}
_DISTANCE = {
    "conditionTypeId": ConditionType.DISTANCE,
    "conditionTypeKey": "distance",
    "displayOrder": 3,
    "displayable": True,
}
_TIME = {"conditionTypeId": ConditionType.TIME, "conditionTypeKey": "time", "displayOrder": 2, "displayable": True}
_NO_TARGET = {"workoutTargetTypeId": TargetType.NO_TARGET, "workoutTargetTypeKey": "no.target", "displayOrder": 1}
_PACE = {"workoutTargetTypeId": TargetType.PACE_ZONE, "workoutTargetTypeKey": "pace.zone", "displayOrder": 6}
# A warm-up or cool-down kilometre, and a recovery jog, are assumed at this pace for the duration.
_EASY_MIN_PER_KM = 6.5


def mps(min_per_km: float) -> float:
    """A pace in min/km as a speed in m/s."""
    return 1000 / (min_per_km * 60)


def workout(title: str, steps: list[dict[str, Any]], description: str = "") -> dict[str, Any]:
    """A running workout for Garmin Connect from the page's steps."""
    counter = iter(range(1, 1000))
    converted = [_step(s, counter) for s in steps]
    return {
        "workoutName": title[:80],
        "description": description[:1000],
        "sportType": RUNNING,
        "estimatedDurationInSecs": round(sum(_seconds(s) for s in steps)),
        "workoutSegments": [{"segmentOrder": 1, "sportType": RUNNING, "workoutSteps": converted}],
    }


def _step(step: dict[str, Any], counter: Any) -> dict[str, Any]:
    order = next(counter)
    if "repeat" in step:
        n = int(step["repeat"])
        return {
            "type": "RepeatGroupDTO",
            "stepOrder": order,
            "stepType": {"stepTypeId": StepType.REPEAT, "stepTypeKey": "repeat", "displayOrder": 6},
            "numberOfIterations": n,
            "smartRepeat": False,
            "endCondition": {
                "conditionTypeId": ConditionType.ITERATIONS,
                "conditionTypeKey": "iterations",
                "displayOrder": 7,
                "displayable": False,
            },
            "endConditionValue": float(n),
            "workoutSteps": [_step(s, counter) for s in step["steps"]],
        }
    type_id, key, display = _STEP_TYPES[step["type"]]
    by_distance = step.get("km") is not None
    out: dict[str, Any] = {
        "type": "ExecutableStepDTO",
        "stepOrder": order,
        "stepType": {"stepTypeId": type_id, "stepTypeKey": key, "displayOrder": display},
        "endCondition": _DISTANCE if by_distance else _TIME,
        "endConditionValue": round(float(step["km"]) * 1000) if by_distance else float(step["sec"]),
        "targetType": _NO_TARGET,
    }
    pace = step.get("pace")
    if pace:
        slow, fast = max(pace), min(pace)
        out |= {"targetType": _PACE, "targetValueOne": round(mps(slow), 3), "targetValueTwo": round(mps(fast), 3)}
    return out


def _seconds(step: dict[str, Any]) -> float:
    """The expected duration of a step, for Garmin's estimate."""
    if "repeat" in step:
        return int(step["repeat"]) * sum(_seconds(s) for s in step["steps"])
    if step.get("km") is None:
        return float(step["sec"])
    pace = step.get("pace")
    return float(step["km"]) * 60 * (sum(pace) / 2 if pace else _EASY_MIN_PER_KM)
