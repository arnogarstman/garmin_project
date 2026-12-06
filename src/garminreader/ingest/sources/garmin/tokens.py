"""Manage the saved Garmin session for scheduled runs: `uv run garmin-tokens login|pull|push|export`.

Scheduled runs never log in with a password (see config.garmin_password_login): they resume a saved
session. That session lives in the database (session_store, table ops.garmin_session), where each
run saves the session Garmin rotated, so it stays valid without anyone touching it; the
GARMIN_TOKENS secret is the fallback for a database without one. `login` creates a session on your
own machine, asking for an MFA code if Garmin wants one, and saves it to the database too; `pull`
writes the newest working session to the token directory before a run, `push` saves the one the
run left behind, and `export` prints it as JSON for the secret.
"""

import argparse
import logging
import os
import sys

from garminreader import config
from garminreader.ingest.sources.garmin import auth, session_store

logger = logging.getLogger("garmin-tokens")

TOKEN_FILE = auth.TOKEN_DIR / "garmin_tokens.json"


def login() -> None:
    """A fresh password login (with MFA when asked), saved to the token directory and the database."""
    api, status = auth.begin_login(config.require_env("GARMIN_EMAIL"), config.require_env("GARMIN_PASSWORD"))
    if status == "mfa":
        auth.complete_mfa(api, input("Garmin MFA code: ").strip())
    logger.info("Garmin session saved in %s", auth.TOKEN_DIR)
    target = _refresh_database()
    if target is None:
        logger.warning("No MotherDuck database to save it to (MOTHERDUCK_TOKEN unset): %s", _SECRET_HINT)
        return
    try:
        session_store.save(export(), database=target)
    except Exception:
        logger.exception("Could not save the session to %s: %s", target, _SECRET_HINT)
        return
    logger.info("Saved it to %s on %s too: the scheduled refresh picks it up from there", session_store.TABLE, target)


_SECRET_HINT = "paste `uv run garmin-tokens export` into the GARMIN_TOKENS secret instead"


def _refresh_database() -> str | None:
    """The MotherDuck database the scheduled refresh reads: DATABASE when it is one, else md:garmin
    when a MOTHERDUCK_TOKEN is set (a laptop working on a local file), else None."""
    if config.is_motherduck(config.database()):
        return config.database()
    return "md:garmin" if os.getenv("MOTHERDUCK_TOKEN") else None


def export() -> str:
    """The saved session as JSON, after checking that it still works."""
    api = auth.try_resume_session()
    if api is None:
        raise SystemExit(f"No working Garmin session in {auth.TOKEN_DIR}; run `uv run garmin-tokens login` first")
    tokens: str = api.client.dumps()
    return tokens


def pull() -> None:
    """Write the session a run starts from to the token directory (session_store.choose), without
    asking Garmin: the frequent workout checks must not cost a Garmin call each."""
    chosen = session_store.choose(os.getenv("GARMIN_TOKENS") or None)
    if chosen is None:
        raise SystemExit("No Garmin session in the database or GARMIN_TOKENS: run `uv run garmin-tokens login`")
    source, tokens = chosen
    auth.TOKEN_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    TOKEN_FILE.write_text(tokens)
    TOKEN_FILE.chmod(0o600)
    logger.info("Using the Garmin session from %s", source)


def push() -> None:
    """Save the session in the token directory to the database when Garmin rotated it."""
    if not TOKEN_FILE.exists():
        logger.info("No Garmin session in %s to save", auth.TOKEN_DIR)
        return
    if session_store.save(TOKEN_FILE.read_text()):
        logger.info("Saved the rotated Garmin session for the next run")
    else:
        logger.info("Garmin session unchanged")


def main() -> None:
    parser = argparse.ArgumentParser(prog="garmin-tokens", description=__doc__.splitlines()[0])
    parser.add_argument("command", choices=["login", "pull", "push", "export"])
    args = parser.parse_args()
    # Logs go to stderr, so `export` writes nothing but the token JSON to stdout.
    logging.basicConfig(level=logging.INFO, stream=sys.stderr, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    if args.command == "login":
        login()
    elif args.command == "pull":
        pull()
    elif args.command == "push":
        push()
    else:
        sys.stdout.write(export() + "\n")


if __name__ == "__main__":
    main()
