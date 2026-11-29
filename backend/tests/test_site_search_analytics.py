"""Tests for the site-search analytics ingest (sanitising, dedup signature, merge)."""

import asyncio
from contextlib import contextmanager

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from app.core import site_searches_db as ssdb
from app.routes import site_search_analytics as ssa


def _request():
    return Request(
        {"type": "http", "method": "POST", "path": "/", "headers": [],
         "client": ("127.0.0.1", 1), "query_string": b""}
    )


@pytest.fixture
def captured(monkeypatch):
    calls = {"insert": [], "events": []}

    def fake_insert(**kwargs):
        calls["insert"].append(kwargs)
        return ("inserted", 7, 1)

    monkeypatch.setattr(ssa, "check_scoped_rate_limit", lambda *a, **k: None)
    monkeypatch.setattr(ssa.site_searches_db, "insert_or_bump", fake_insert)
    monkeypatch.setattr(ssa.usage_events, "record", lambda *a, **k: calls["events"].append((a, k)))
    return calls


def _post(payload):
    return asyncio.run(ssa.record_search(_request(), payload, None))


def test_sanitize_condition_whitelists_params_and_drops_mode_irrelevant_ones():
    assert ssa.sanitize_condition({"kind": "nope", "min": 1}) is None
    stab = ssa.sanitize_condition(
        {"kind": "stability", "at": "surface", "depth": 40, "y": 60, "minPct": 90, "evil": "<x>"}
    )
    assert stab == {"kind": "stability", "at": "surface", "minPct": 90}
    rock = ssa.sanitize_condition(
        {"kind": "rock", "mode": "bogus", "codes": ["granite", "andesite", "granite", 5, "<b>"]}
    )
    assert rock == {"kind": "rock", "codes": ["andesite", "b", "granite"]}
    elev = ssa.sanitize_condition({"kind": "elevation", "min": "120", "max": None})
    assert elev == {"kind": "elevation", "min": 120, "max": None}


def test_signature_ignores_condition_and_anchor_order():
    a = [{"kind": "elevation", "min": 1, "max": None}, {"kind": "ocean", "inside": False}]
    pts = [{"x": 1, "z": 2}, {"x": 3, "z": 4}]
    s1 = ssdb.compute_search_signature(a, pts, "area", 20, 500)
    s2 = ssdb.compute_search_signature(list(reversed(a)), list(reversed(pts)), "area", 20, 500)
    assert s1 == s2
    assert s1 != ssdb.compute_search_signature(a, pts, "flat", 20, 500)


def test_record_search_keeps_result_only_for_completed_runs(captured):
    base = {
        "conditions": [{"kind": "tlTravel", "maxMinutes": 10}, {"kind": "unknown"}],
        "anchors": [{"x": 10.4, "z": -3}, {"x": "bad"}],
        "sort": "flat",
        "max_results": 500,
        "preset": "farmstead",
        "preset_modified": True,
        "elapsed_ms": 1234,
        "candidate_count": 3,
        "warnings": ["fineSkipped", "hack"],
        "error_message": "boom",
    }
    assert _post({**base, "outcome": "done"}) == {"status": "inserted", "search_count": 1}
    done = captured["insert"][-1]
    assert done["conditions"] == [{"kind": "tlTravel", "maxMinutes": 10}]
    assert done["anchors"] == [{"x": 10, "z": -3}]
    assert done["max_results"] == 100
    assert done["intent"]["preset"] == "farmstead" and done["intent"]["preset_modified"] is True
    assert done["result"]["candidate_count"] == 3
    assert done["result"]["warnings"] == ["fineSkipped"]
    assert done["error_message"] is None
    assert captured["events"][-1][0][0] == "site_search.searched"

    _post({**base, "outcome": "error"})
    err = captured["insert"][-1]
    assert err["result"] is None
    assert err["error_message"] == "boom"


def test_record_search_rejects_payload_without_known_conditions(captured):
    with pytest.raises(HTTPException) as exc:
        _post({"outcome": "done", "conditions": [{"kind": "unknown"}]})
    assert exc.value.status_code == 400
    with pytest.raises(HTTPException):
        _post({"outcome": "maybe", "conditions": [{"kind": "ocean", "inside": True}]})
    assert captured["insert"] == []


class _Cursor:
    def __init__(self, log, existing):
        self.log = log
        self.existing = existing

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, sql, params):
        self.log.append((" ".join(sql.split()), params))

    def fetchone(self):
        return self.existing


class _Conn:
    def __init__(self, log, existing):
        self.log = log
        self.existing = existing

    def cursor(self):
        return _Cursor(self.log, self.existing)


def test_merge_of_cancelled_run_bumps_counters_without_touching_result(monkeypatch):
    log = []

    @contextmanager
    def get_conn():
        yield _Conn(log, (42, 3))

    monkeypatch.setattr(ssdb.db, "is_available", lambda: True)
    monkeypatch.setattr(ssdb.db, "get_conn", get_conn)

    status, row_id, count = ssdb.insert_or_bump(
        actor_api_key_id=None,
        ip_hash="abc",
        outcome="cancelled",
        search_signature="sig",
        conditions=[{"kind": "ocean", "inside": True}],
        anchors=[],
        sort="area",
        max_results=20,
        min_spacing=500,
        intent={"wait_ms": 900},
        result={"elapsed_ms": 5, "candidate_count": 0},
        error_message=None,
    )
    assert (status, row_id, count) == ("merged", 42, 4)
    sql, params = log[-1]
    assert sql.startswith("UPDATE site_searches SET search_count = search_count + 1")
    assert "elapsed_ms" not in sql and "candidate_count" not in sql
    assert "wait_ms = %s" in sql
    assert params[:4] == (0, 1, 0, "cancelled")
    assert params[-1] == 42
