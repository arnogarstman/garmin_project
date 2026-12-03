import json
from pathlib import Path

import duckdb
import pytest

from garminreader.ingest.sources.garmin import auth, session_store, tokens


def session(refresh: str) -> str:
    return json.dumps({"di_token": "access", "di_refresh_token": refresh, "di_client_id": "client"})


@pytest.fixture
def con() -> duckdb.DuckDBPyConnection:
    return duckdb.connect()


def test_save_writes_only_a_rotated_session(con: duckdb.DuckDBPyConnection) -> None:
    assert session_store.save(session("r1"), con)
    assert not session_store.save(session("r1"), con)
    assert session_store.save(session("r2"), con)
    assert session_store.refresh_token(session_store.load(con)) == "r2"


def test_save_refuses_what_is_not_a_session(con: duckdb.DuckDBPyConnection) -> None:
    with pytest.raises(ValueError):
        session_store.save("{}", con)


def test_the_saved_session_beats_a_stale_secret(con: duckdb.DuckDBPyConnection) -> None:
    """The secret is seeded once; after the run rotates the session, the database's wins."""
    assert session_store.choose(session("r1"), con) == ("GARMIN_TOKENS", session("r1"))
    session_store.save(session("r2"), con)
    assert session_store.choose(session("r1"), con) == ("the database", session("r2"))


def test_a_renewed_secret_beats_the_saved_session(con: duckdb.DuckDBPyConnection) -> None:
    session_store.choose(session("r1"), con)
    session_store.save(session("r2"), con)
    assert session_store.choose(session("fresh"), con) == ("GARMIN_TOKENS", session("fresh"))
    assert session_store.refresh_token(session_store.load(con)) == "fresh"


def test_nothing_to_start_from(con: duckdb.DuckDBPyConnection) -> None:
    assert session_store.choose(None, con) is None


def test_pull_and_push_round_trip(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    db_file = str(tmp_path / "w.duckdb")
    monkeypatch.setenv("DATABASE", db_file)
    monkeypatch.setattr(tokens, "TOKEN_FILE", tmp_path / "tokens" / "garmin_tokens.json")
    monkeypatch.setattr(auth, "TOKEN_DIR", tmp_path / "tokens")
    monkeypatch.setenv("GARMIN_TOKENS", session("r1"))
    tokens.pull()
    assert session_store.refresh_token(tokens.TOKEN_FILE.read_text()) == "r1"
    tokens.TOKEN_FILE.write_text(session("r2"))  # what Garmin rotated during the run
    tokens.push()
    tokens.pull()
    assert session_store.refresh_token(tokens.TOKEN_FILE.read_text()) == "r2"


def test_pull_without_any_session_fails(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATABASE", str(tmp_path / "w.duckdb"))
    monkeypatch.delenv("GARMIN_TOKENS", raising=False)
    with pytest.raises(SystemExit, match="garmin-tokens login"):
        tokens.pull()
