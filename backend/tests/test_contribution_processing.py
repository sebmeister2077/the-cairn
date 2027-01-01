"""Contribution processing split: VSProxy auction-events inbox + processor poll."""

import asyncio
import gzip
import json
import time

import pytest

from app.core import contribution_processing as cp
from app.routes import contribute_auction_events as cae


def _rec(aid, state="Active"):
    return {"AuctionId": aid, "State": state, "Price": 5}


def _jsonl_gz(*recs):
    return gzip.compress("\n".join(json.dumps(r) for r in recs).encode(), mtime=0)


@pytest.fixture
def events(fake_inbox, monkeypatch):
    stored = {}
    rows = {"k1": {"id": "k1", "key": "secret-k1", "name": "alice", "revoked": False}}
    monkeypatch.setattr(cae.database, "get_api_key_by_id", lambda kid: rows.get(kid))
    monkeypatch.setattr(cae.database, "update_auction_source_stats", lambda *a, **k: None)
    monkeypatch.setattr(cae.database, "insert_auction_audit", lambda **_: None)
    monkeypatch.setattr(cae, "_may_contribute", lambda key, row: True)
    monkeypatch.setattr(cae.auction_raw_store, "put_raw", lambda sid, gz: stored.__setitem__(sid, gz))
    return stored, rows, fake_inbox


def _stored_ids(gz):
    return [json.loads(line)["AuctionId"] for line in gzip.decompress(gz).decode().splitlines()]


def test_queued_contribution_is_stored_unchanged(events):
    _stored, rows, inbox = events
    body = _jsonl_gz(_rec(1))
    res = cae._queue_contribution(rows["k1"], body, "gzip", "tops.vintagestory.at", '{"v":1}')
    assert res["queued"] is True
    (obj,) = inbox.objects.values()
    assert obj["body"] == body
    assert cae._unb64(obj["metadata"]["upstream-host"]) == "tops.vintagestory.at"


def test_promote_keeps_only_the_newest_upload_per_key(events):
    stored, rows, inbox = events
    cae._queue_contribution(rows["k1"], _jsonl_gz(_rec(1)), "gzip", None, None)
    cae._queue_contribution(rows["k1"], _jsonl_gz(_rec(1), _rec(2), {"AuctionId": "x"}), "gzip", None, None)

    assert cae.promote_inbox() == ["primary"]

    assert _stored_ids(stored["k1"]) == [1, 2]  # newest file, implausible record filtered
    assert not inbox.objects


def test_promote_drops_uploads_of_revoked_keys(events):
    stored, rows, inbox = events
    cae._queue_contribution(rows["k1"], _jsonl_gz(_rec(1)), "gzip", None, None)
    rows["k1"]["revoked"] = True

    assert cae.promote_inbox() == []
    assert not stored and not inbox.objects


# --- processor poll -------------------------------------------------------
@pytest.fixture
def poll(monkeypatch):
    monkeypatch.setattr(cp, "_state", cp._State())
    cp._state.last_sweep = time.monotonic()  # skip the inbox sweep
    rows = []
    signals = []
    monkeypatch.setattr(cp.db, "list_pending_contribution_work", lambda: list(rows))
    monkeypatch.setattr(cp.db, "mark_contribution_work_handled", lambda *a, **k: None)
    monkeypatch.setattr(cp, "_signal_rebuild", signals.append)
    return rows, signals


def test_pending_rebuild_is_signalled_once_per_request(poll):
    rows, signals = poll
    rows.append({"job": cp.JOB_MAP_FEATURES, "requested_seq": 3})

    asyncio.run(cp._tick())
    asyncio.run(cp._tick())
    assert signals == [cp.JOB_MAP_FEATURES]  # no debounce reset on every poll

    rows[0] = {"job": cp.JOB_MAP_FEATURES, "requested_seq": 4}
    asyncio.run(cp._tick())
    assert signals == [cp.JOB_MAP_FEATURES] * 2


def test_failed_rebuild_is_signalled_again(poll):
    rows, signals = poll
    rows.append({"job": cp.auction_job("primary"), "requested_seq": 1})
    asyncio.run(cp._tick())
    cp.mark_failed(cp.auction_job("primary"), "boom")
    asyncio.run(cp._tick())
    assert signals == [cp.auction_job("primary")] * 2


def test_partial_inbox_drain_still_rebuilds_what_was_stored(poll, monkeypatch):
    from app.core import auction_rebuild

    def drain():
        raise cp.PartialDrainError("mod snapshot busy", ["primary"])

    requested = []
    monkeypatch.setattr(cp, "_drain_auction_inbox", drain)
    monkeypatch.setattr(auction_rebuild, "request_rebuild", requested.append)

    asyncio.run(cp._run_auction_inbox(1))

    assert requested == ["primary"]


def test_non_processor_never_signals_locally(monkeypatch):
    monkeypatch.setattr(cp, "_state", cp._State())
    monkeypatch.setattr(cp.settings, "PROCESS_CONTRIBUTIONS", False)
    cp._state.is_processor = True  # even with a stale lease flag
    assert cp.is_processor() is False
