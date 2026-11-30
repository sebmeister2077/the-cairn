"""Tests for browser-fingerprint handling: parsing, request context,
usage_events stamping, sighting throttling, identity merging and the
invite-claim integration."""

import asyncio
from contextlib import contextmanager

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from app.core import client_fingerprint as cf
from app.core import identity_merge as im
from app.core import usage_events
from app.core.client_fingerprint_middleware import ClientFingerprintMiddleware
from app.routes import invite


FP = "a" * 64
FP_HW = "b" * 64
WIRE = f"v1.{FP}.{FP_HW}"


# --- parsing -----------------------------------------------------------------

def test_parse_hmacs_both_parts_and_rejects_malformed():
    parsed = cf.parse(WIRE)
    assert parsed is not None
    assert parsed.fp_hash not in (FP, FP_HW) and parsed.fp_hw_hash not in (FP, FP_HW)
    assert parsed.fp_hash != parsed.fp_hw_hash
    # Case-insensitive, deterministic.
    assert cf.parse(WIRE.upper().replace("V1", "v1")) == parsed
    for bad in (None, "", "v1.abc.def", f"v2.{FP}.{FP_HW}", f"v1.{FP}", f"v1.{'z' * 64}.{FP_HW}"):
        assert cf.parse(bad) is None


# --- middleware + usage_events ------------------------------------------------

class _Cursor:
    def __init__(self, calls):
        self.calls = calls

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, sql, params=None):
        self.calls.append((sql, params))


class _Conn:
    def __init__(self, calls):
        self.calls = calls

    def cursor(self, *a, **k):
        return _Cursor(self.calls)


@pytest.fixture
def fake_db(monkeypatch):
    calls = []

    @contextmanager
    def get_conn():
        yield _Conn(calls)

    monkeypatch.setattr(usage_events.db, "is_available", lambda: True)
    monkeypatch.setattr(usage_events.db, "get_conn", get_conn)
    return calls


def _run_through_middleware(headers, endpoint):
    async def app(scope, receive, send):
        endpoint()
        await send({"type": "http.response.start", "status": 204, "headers": []})
        await send({"type": "http.response.body", "body": b""})

    async def receive():
        return {"type": "http.request", "body": b""}

    async def send(_msg):
        return None

    scope = {
        "type": "http", "method": "GET", "path": "/api/x", "query_string": b"",
        "headers": [(k.lower().encode(), v.encode()) for k, v in headers.items()],
        "client": ("127.0.0.1", 1),
    }
    asyncio.run(ClientFingerprintMiddleware(app)(scope, receive, send))


def test_middleware_binds_fp_for_usage_events(fake_db, monkeypatch):
    persisted = []
    monkeypatch.setattr(cf, "persist_sighting", lambda key, hits: persisted.append((key, hits)))
    monkeypatch.setattr(cf, "_state", {})

    _run_through_middleware(
        {"X-Client-FP": WIRE, "X-API-Key": "k1"},
        lambda: usage_events.record("page.view", ip_hash="ip"),
    )

    sql, params = fake_db[-1]
    expected = cf.parse(WIRE)
    assert "fp_hash" in sql
    assert params[-2:] == (expected.fp_hash, expected.fp_hw_hash)
    assert cf.current() is None  # context reset after the request
    assert len(persisted) == 1 and persisted[0][0][2] == "k1" and persisted[0][1] == 1


def test_without_header_events_have_no_fp(fake_db, monkeypatch):
    monkeypatch.setattr(cf, "persist_sighting", lambda *a: pytest.fail("no sighting expected"))
    _run_through_middleware({}, lambda: usage_events.record("page.view"))
    assert fake_db[-1][1][-2:] == (None, None)


def test_sighting_throttle_accumulates_hits(monkeypatch):
    monkeypatch.setattr(cf, "_state", {})
    clock = [1000.0]
    monkeypatch.setattr(cf.time, "monotonic", lambda: clock[0])
    fp = cf.parse(WIRE)

    assert cf.note_sighting(fp, "k", "ip")[1] == 1  # first sighting persists
    assert cf.note_sighting(fp, "k", "ip") is None
    assert cf.note_sighting(fp, "k", "ip") is None
    clock[0] += cf._FLUSH_EVERY_SECONDS
    key, hits = cf.note_sighting(fp, "k", "ip")
    assert hits == 3
    # A different key on the same browser is a separate tuple.
    assert cf.note_sighting(fp, "other", "ip")[1] == 1


# --- identity merging -----------------------------------------------------------

def test_merge_links_keys_through_fingerprint_and_hw_ip_but_not_ip_alone():
    links = [
        ("key1", "fpA", "hw1", "ip1"),  # key1 & key2 share fpA -> same person
        ("key2", "fpA", "hw1", "ip2"),
        ("key3", "fpB", "hw1", "ip3"),  # fpB/fpC share hw1+ip3 -> same browser
        ("key4", "fpC", "hw1", "ip3"),
        ("key5", "fpD", "hw2", "ip9"),  # shares only ip9 with key6 -> distinct
        ("key6", "fpE", "hw3", "ip9"),
    ]
    uf = im.build_links(links)
    activity = [("d1", k, f, i) for k, f, _, i in links]
    # Anonymous IP-only rows: ip9 is already covered by identified users,
    # ip-anon is a separate visitor.
    activity += [("d1", None, None, "ip9"), ("d1", None, None, "ip-anon")]

    counts = im.count_identities(activity, uf)["d1"]
    assert counts["keys"] == 6
    assert counts["fingerprints"] == 5
    assert counts["ips"] == 5
    # {key1,key2} + {key3,key4} + key5 + key6 + anonymous ip-anon
    assert counts["merged"] == 5

    clusters = im.multi_key_clusters(uf)
    assert [c["api_key_ids"] for c in clusters] == [["key1", "key2"], ["key3", "key4"]]


def test_merge_activity_row_with_key_and_fp_is_itself_a_link():
    uf = im.build_links([])
    counts = im.count_identities(
        [("d", "key1", "fpA", None), ("d", "key2", "fpA", None), ("d", None, "fpA", None)], uf
    )["d"]
    assert counts["merged"] == 1


# --- invite claim ---------------------------------------------------------------

def _claim_request():
    return Request(
        {"type": "http", "method": "POST", "path": "/", "query_string": b"",
         "headers": [(b"user-agent", b"Mozilla/5.0 Firefox/130.0")],
         "client": ("127.0.0.1", 1)}
    )


@pytest.fixture
def claim_env(monkeypatch):
    events, sightings = [], []
    monkeypatch.setattr(invite.db, "is_available", lambda: True)
    monkeypatch.setattr(invite.db, "get_invite_link", lambda t: {"revoked": False, "name": "Public", "permissions": "read"})
    monkeypatch.setattr(invite.db, "claim_invite_link", lambda t: True)
    monkeypatch.setattr(invite.db, "create_api_key", lambda *a, **k: {"id": "new-id"})
    monkeypatch.setattr(invite.settings, "IS_PRODUCTION", False)
    monkeypatch.setattr(invite.usage_events, "record", lambda *a, **k: events.append((a, k)))
    monkeypatch.setattr(cf, "persist_sighting", lambda key, hits: sightings.append(key))
    monkeypatch.setattr(cf, "_state", {})
    return events, sightings


def _claim_with_fp(fp):
    token = cf.set_current(fp)
    try:
        return asyncio.run(invite.claim_invite("tok", _claim_request()))
    finally:
        cf.reset(token)


def test_claim_links_new_key_to_fingerprint(claim_env, monkeypatch):
    events, sightings = claim_env
    monkeypatch.setattr(cf, "is_banned", lambda h: False)
    res = _claim_with_fp(cf.parse(WIRE))
    assert events[0][0] == ("auth.key_claimed",)
    assert events[0][1]["actor_api_key_id"] == "new-id"
    assert sightings and sightings[0][2] == res.key


def test_claim_refused_for_banned_fingerprint(claim_env, monkeypatch):
    monkeypatch.setattr(cf, "is_banned", lambda h: True)
    with pytest.raises(HTTPException) as exc:
        _claim_with_fp(cf.parse(WIRE))
    assert exc.value.status_code == 403
