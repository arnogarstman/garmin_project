"""`uv run garmin-workouts push`: send the workouts queued from the page to Garmin Connect."""

import argparse
import logging
import sys

from garminreader import db
from garminreader.workouts import sync

logger = logging.getLogger("garmin-workouts")


def main() -> None:
    parser = argparse.ArgumentParser(prog="garmin-workouts", description=__doc__.splitlines()[0])
    parser.add_argument("command", choices=["push"])
    parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    with db.connect() as con:
        if not sync.pending(con):
            logger.info("No workouts waiting to be sent")
            return
        # Garmin only when there is something to send.
        from garminreader.ingest.sources.garmin import auth

        counts = sync.push(con, auth.connect())
    logger.info("Workouts sent: %(sent)d, failed: %(failed)d, expired: %(expired)d", counts)
    sys.exit(1 if counts["failed"] else 0)


if __name__ == "__main__":
    main()
