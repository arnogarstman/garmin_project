"""Run the daily pipeline once, in process: `uv run pipeline [--partition YYYY-MM-DD]`.

This is what the scheduled cloud container executes. It runs the Dagster job
with an ephemeral instance (no daemon, no database): the run's logs go to
stdout, and the exit code tells the scheduler whether it succeeded. Without
--partition, real data runs today's partition (in Europe/Amsterdam).
"""

import argparse
import logging
import sys
from datetime import datetime
from zoneinfo import ZoneInfo

import dagster as dg


def main() -> None:
    parser = argparse.ArgumentParser(prog="pipeline", description=__doc__.splitlines()[0])
    parser.add_argument("--partition", default=None, help="day to ingest (default today in Amsterdam)")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

    # Imported here, not at the top: importing assets parses the dbt project if the manifest
    # is stale, which should not happen for `--help` or before logging is configured.
    from garminreader.orchestration import assets
    from garminreader.orchestration.definitions import JOB_NAME, defs

    partition = args.partition or datetime.now(ZoneInfo(assets.TIMEZONE)).date().isoformat()
    # Ephemeral instance: run history and event logs are kept in memory and dropped on exit,
    # so nothing persists between cloud runs. State that matters (raw.loads, the marts) is
    # in the database, which is why the checks read from there.
    # raise_on_error=False: a failed step should not abort with a traceback; the result's
    # `success` flag decides the exit code below.
    result = defs.resolve_job_def(JOB_NAME).execute_in_process(
        partition_key=partition, instance=dg.DagsterInstance.ephemeral(), raise_on_error=False
    )
    # A failed asset check does not fail the run in Dagster (result.success stays True), so
    # look them up and fail on ERROR ones ourselves. WARN checks are reported in the logs only.
    failed_checks = [
        evaluation.check_name
        for evaluation in result.get_asset_check_evaluations()
        if not evaluation.passed and evaluation.severity == dg.AssetCheckSeverity.ERROR
    ]
    if failed_checks:
        logging.getLogger("pipeline").error("Failed checks: %s", ", ".join(failed_checks))
    sys.exit(0 if result.success and not failed_checks else 1)


if __name__ == "__main__":
    main()
