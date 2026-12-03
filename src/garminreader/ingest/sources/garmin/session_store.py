"""The Garmin session in the database, so scheduled runs keep it alive on their own.

Garmin rotates the refresh token about once a day, and a session whose newest refresh token is
lost stops working. The scheduled refresh therefore saves each rotated session here (one row in
ops.garmin_session) and starts from it the next time, instead of depending on a GitHub secret it
would need a second token to rewrite. Only the session JSON is kept, never a password. The page
reads marts only, so this table never reaches it.

The GARMIN_TOKENS secret stays a way in: the row remembers the secret's refresh token it last saw,
so a secret someone has since replaced (a renewed session) wins over the saved one, without asking
Garmin which of the two still works.
"""

import json
import logging
from datetime import UTC, datetime

import duckdb

from garminreader import db

logger = logging.getLogger(__name__)

TABLE = "ops.garmin_session"

_DDL = f"""
    create schema if not exists ops;
    create table if not exists {TABLE} (
        id integer primary key,
        tokens varchar not null,
        refresh_token varchar,
        secret_refresh_token varchar,
        updated_at timestamptz not null
    )
"""


def refresh_token(tokens: str | None) -> str:
    """The refresh token in a session JSON, or "" for a missing or unreadable one."""
    try:
        value = json.loads(tokens or "{}").get("di_refresh_token")
    except (json.JSONDecodeError, AttributeError):
        return ""
    return value if isinstance(value, str) else ""


def _row(con: duckdb.DuckDBPyConnection) -> tuple[str, str] | None:
    con.execute(_DDL)
    row = con.execute(f"select tokens, coalesce(secret_refresh_token, '') from {TABLE} where id = 1").fetchone()
    return (str(row[0]), str(row[1])) if row else None


def load(con: duckdb.DuckDBPyConnection | None = None, database: str | None = None) -> str | None:
    """The saved session JSON, or None when there is none yet."""
    if con is None:
        with db.connect(database=database) as own:
            return load(own)
    row = _row(con)
    return row[0] if row else None


def save(
    tokens: str, con: duckdb.DuckDBPyConnection | None = None, database: str | None = None, secret: str | None = None
) -> bool:
    """Store the session when its refresh token differs from the saved one; True when written.
    `secret` is the GARMIN_TOKENS value this run saw, remembered to spot a renewed secret later."""
    if con is None:
        with db.connect(database=database) as own:
            return save(tokens, own, secret=secret)
    new = refresh_token(tokens)
    if not new:
        raise ValueError("Not a Garmin session: no refresh token in it")
    row = _row(con)
    seen = refresh_token(secret) if secret is not None else (row[1] if row else "")
    if row and refresh_token(row[0]) == new and row[1] == seen:
        return False
    con.execute(f"insert or replace into {TABLE} values (1, ?, ?, ?, ?)", [tokens, new, seen, datetime.now(UTC)])
    logger.info("Saved the Garmin session to %s", TABLE)
    return True


def choose(secret: str | None, con: duckdb.DuckDBPyConnection | None = None) -> tuple[str, str] | None:
    """The session a run should start from, as (source, tokens): the GARMIN_TOKENS secret when it
    was replaced since the saved session last saw it, else the saved session, else the secret."""
    if con is None:
        with db.connect() as own:
            return choose(secret, own)
    row = _row(con)
    renewed = bool(secret) and refresh_token(secret) not in ("", row[1] if row else "")
    if secret and (row is None or renewed):
        save(secret, con, secret=secret)
        return "GARMIN_TOKENS", secret
    return ("the database", row[0]) if row else None
