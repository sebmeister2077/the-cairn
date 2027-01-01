"""Tests for the VsAuctionExport webhook ingest (``_persist_snapshot``).

The mod posts point-in-time snapshots of the game server's auction dictionary,
and vanilla deletes fully-settled auctions — so each snapshot must be MERGED into
the server's stored object rather than replacing it. R2 and the audit table are
replaced with in-memory fakes.
"""

import gzip
import json

import pytest
from fastapi import HTTPException

from app.routes import contribute_auctions as ca


class FakeStore:
    def __init__(self):
        self.objects = {}
        self.meta = {}

    def iter_raw_lines(self, source_id):
        gz = self.objects.get(source_id)
        if not gz:
            return
        yield from gzip.decompress(gz).decode("utf-8").splitlines()

    def put_raw(self, source_id, gz_bytes):
        self.objects[source_id] = gz_bytes

    def get_server_meta(self, source_id):
        return self.meta.get(source_id)

    def put_server_meta(self, source_id, meta):
        self.meta[source_id] = meta

    def records(self, source_id):
        return {r["AuctionId"]: r for r in map(json.loads, self.iter_raw_lines(source_id))}


@pytest.fixture
def store(monkeypatch):
    s = FakeStore()
    monkeypatch.setattr(ca.auction_raw_store, "iter_raw_lines", s.iter_raw_lines)
    monkeypatch.setattr(ca.auction_raw_store, "put_raw", s.put_raw)
    monkeypatch.setattr(ca.auction_raw_store, "get_server_meta", s.get_server_meta)
    monkeypatch.setattr(ca.auction_raw_store, "put_server_meta", s.put_server_meta)
    monkeypatch.setattr(ca.db, "insert_auction_audit", lambda **_: None)
    monkeypatch.setattr(ca.settings, "AUCTION_PRIMARY_SERVER_ID", "tops")
    return s


def _auction(aid, state, observed, **extra):
    return {
        "AuctionId": aid,
        "State": state,
        "Price": 10,
        "PostedTotalHours": 100.0,
        "ExpireTotalHours": 436.0,
        "observedUtc": observed,
        "lastObservedUtc": observed,
        **extra,
    }


def _envelope(*auctions, server_id="tops", server_name=""):
    return ca.SnapshotEnvelope.model_validate(
        {"serverId": server_id, "serverName": server_name, "auctions": list(auctions)}
    )


def test_each_server_is_its_own_dataset(store):
    t = "2026-12-01T00:00:00.0000000Z"
    tops = ca._persist_snapshot(_envelope(_auction(1, "Sold", t), server_name="TOPS"), None)
    other = ca._persist_snapshot(
        _envelope(_auction(1, "Active", t), server_id="other srv", server_name="Other"), None
    )

    assert tops["dataset"] == "primary" and tops["publicPath"] == "auction/"
    assert other["dataset"] == "mod-other-srv"
    assert other["publicPath"] == "auction/servers/other-srv/"
    # Same AuctionId on two servers stays two independent records.
    assert store.records("mod-tops")[1]["State"] == "Sold"
    assert store.records("mod-other-srv")[1]["State"] == "Active"
    assert store.meta["mod-other-srv"]["serverId"] == "other srv"
    assert store.meta["mod-other-srv"]["serverName"] == "Other"


def test_server_name_kept_when_later_snapshot_omits_it(store):
    t = "2026-12-01T00:00:00.0000000Z"
    ca._persist_snapshot(_envelope(_auction(1, "Active", t), server_name="TOPS"), None)
    first_seen = store.meta["mod-tops"]["firstSeenUtc"]

    ca._persist_snapshot(_envelope(_auction(2, "Active", t)), None)

    assert store.meta["mod-tops"]["serverName"] == "TOPS"
    assert store.meta["mod-tops"]["firstSeenUtc"] == first_seen
    assert store.meta["mod-tops"]["storedAuctions"] == 2


def test_missing_server_id_rejected(store):
    with pytest.raises(HTTPException) as exc:
        ca._persist_snapshot(_envelope(_auction(1, "Active", "t"), server_id=""), None)
    assert exc.value.status_code == 400


def test_rebuild_publishes_server_dataset_to_its_own_folder(monkeypatch):
    import struct

    import auction_r2_publish
    from app.core import auction_rebuild as ar

    t = "2026-12-01T00:00:00.0000000Z"
    rec = _auction(7, "Sold", t, Item={"RawHex": struct.pack("<iii", 1, 55, 4).hex(), "Name": "Copper"})
    published = {}

    def fake_publish(files, *, bucket, prefix, log=print, **_):
        published["prefix"] = prefix
        published["files"] = {p.name: json.loads(p.read_text(encoding="utf-8")) for p in files}

    monkeypatch.setattr(ar.settings, "AUCTION_PRIMARY_SERVER_ID", "tops")
    monkeypatch.setattr(ar.auction_raw_store, "list_raw_ids", lambda: ["seed", "mod-tops", "mod-other"])
    monkeypatch.setattr(
        ar.auction_raw_store, "iter_raw_lines", lambda sid: iter([json.dumps(rec)] if sid == "mod-other" else [])
    )
    monkeypatch.setattr(ar.auction_raw_store, "get_registry_bytes", lambda: None)
    monkeypatch.setattr(ar.auction_raw_store, "get_gamedata_bytes", lambda name: None)
    monkeypatch.setattr(
        ar.auction_raw_store, "get_server_meta", lambda sid: {"serverId": "other", "serverName": "Other Server"}
    )
    monkeypatch.setattr(ar.database, "insert_auction_audit", lambda **_: None)
    monkeypatch.setattr(auction_r2_publish, "publish_files_to_bucket", fake_publish)

    result = ar._build_and_publish("mod-other")

    assert result["auctions"] == 1
    assert published["prefix"] == "auction/servers/other"
    assert published["files"]["manifest.json"]["server"] == {"serverId": "other", "serverName": "Other Server"}
    assert [r["auctionId"] for r in published["files"]["listings.json"]] == [7]


def test_primary_dataset_excludes_other_servers(monkeypatch):
    from app.core import auction_rebuild as ar

    monkeypatch.setattr(ar.settings, "AUCTION_PRIMARY_SERVER_ID", "tops")
    monkeypatch.setattr(
        ar.auction_raw_store, "list_raw_ids", lambda: ["seed", "key1", "mod-tops", "mod-other"]
    )
    monkeypatch.setattr(
        ar.database, "get_api_key_by_id", lambda sid: {"auction_contributor": True} if sid == "key1" else None
    )

    assert ar._active_source_ids(set()) == ["seed", "key1", "mod-tops"]
    assert ar._active_source_ids(set(), "mod-other") == ["mod-other"]
    assert ar.public_prefix(ar.dataset_for_source("mod-other")) == "auction/servers/other"
    assert ar.dataset_for_source("key1") == ar.PRIMARY_DATASET


def test_snapshot_merges_into_stored_history(store):
    t1, t2 = "2026-12-01T00:00:00.0000000Z", "2026-12-02T00:00:00.0000000Z"
    ca._persist_snapshot(_envelope(_auction(1, "Active", t1), _auction(2, "Sold", t1)), None)

    # Auction 2 was settled and deleted by vanilla, so the next snapshot omits it.
    result = ca._persist_snapshot(_envelope(_auction(1, "Sold", t2)), None)

    recs = store.records("mod-tops")
    assert result["stored"] == 2
    assert set(recs) == {1, 2}
    assert recs[1]["State"] == "Sold"
    assert recs[1]["observedUtc"] == t1
    assert recs[1]["lastObservedUtc"] == t2
    assert recs[2]["State"] == "Sold"


def test_initial_duration_derived_when_missing(store):
    t = "2026-12-01T00:00:00.0000000Z"
    ca._persist_snapshot(
        _envelope(_auction(1, "Active", t), _auction(2, "Active", t, InitialDurationHours=168.0)),
        None,
    )

    recs = store.records("mod-tops")
    assert recs[1]["InitialDurationHours"] == 336.0
    assert recs[2]["InitialDurationHours"] == 168.0


def test_full_mode_replaces_stored_history(store):
    t1, t2 = "2026-12-01T00:00:00.0000000Z", "2026-12-02T00:00:00.0000000Z"
    ca._persist_snapshot(_envelope(_auction(1, "Sold", t1), _auction(2, "Sold", t1)), None)

    result = ca._persist_snapshot(_envelope(_auction(3, "Active", t2)), None, ca.MODE_FULL)

    assert result["mode"] == "full"
    assert set(store.records("mod-tops")) == {3}


def test_full_mode_empty_snapshot_keeps_history(store):
    t = "2026-12-01T00:00:00.0000000Z"
    ca._persist_snapshot(_envelope(_auction(1, "Sold", t)), None)

    result = ca._persist_snapshot(_envelope(), None, ca.MODE_FULL)

    assert "stored" not in result
    assert set(store.records("mod-tops")) == {1}


def test_invalid_mode_rejected():
    import asyncio

    with pytest.raises(HTTPException) as exc:
        asyncio.run(
            ca.receive_auction_snapshot(
                request=None,
                mode="overwrite",
                x_snapshot_id=None,
                x_timestamp=None,
                x_signature=None,
                authorization=None,
                content_encoding=None,
            )
        )

    assert exc.value.status_code == 400
    assert "invalid mode" in exc.value.detail


def test_unreadable_store_is_retryable_and_not_overwritten(store, monkeypatch):
    t = "2026-12-01T00:00:00.0000000Z"
    ca._persist_snapshot(_envelope(_auction(1, "Sold", t)), None)
    before = store.objects["mod-tops"]

    def boom(_source_id):
        raise RuntimeError("R2 down")
        yield  # pragma: no cover

    monkeypatch.setattr(ca.auction_raw_store, "iter_raw_lines", boom)
    with pytest.raises(HTTPException) as exc:
        ca._persist_snapshot(_envelope(_auction(2, "Active", t)), None)

    assert exc.value.status_code == 503
    assert store.objects["mod-tops"] == before

# --- Non-processing instances: snapshots queued in the inbox ----------------
import hashlib as _hashlib
import hmac as _hmac
import time as _time


def _signed(body: bytes, secret="s3cret"):
    ts = str(int(_time.time()))
    sig = _hmac.new(secret.encode(), ts.encode() + b"." + body, _hashlib.sha256).hexdigest()
    return ts, f"sha256={sig}"


def _snapshot_body(*auctions, server_id="tops"):
    return json.dumps({"serverId": server_id, "auctions": list(auctions)}).encode()


def test_queued_snapshot_checks_hmac_over_the_uncompressed_body(fake_inbox, monkeypatch):
    monkeypatch.setattr(ca.settings, "AUCTION_WEBHOOK_HMAC_SECRET", "s3cret")
    body = _snapshot_body(_auction(1, "Active", "t"))
    ts, sig = _signed(body)

    res = ca._queue_snapshot(gzip.compress(body), "gzip", "append", "snap-1", ts, sig, None)

    assert res["queued"] is True
    (key,) = fake_inbox.objects
    assert key.endswith("-append.json.gz")
    assert fake_inbox.objects[key]["metadata"]["snapshot-id"] == "snap-1"


def test_queued_snapshot_with_bad_signature_is_refused(fake_inbox, monkeypatch):
    monkeypatch.setattr(ca.settings, "AUCTION_WEBHOOK_HMAC_SECRET", "s3cret")
    body = _snapshot_body(_auction(1, "Active", "t"))
    ts, sig = _signed(body, secret="wrong")
    with pytest.raises(HTTPException) as exc:
        ca._queue_snapshot(gzip.compress(body), "gzip", "append", None, ts, sig, None)
    assert exc.value.status_code == 401
    assert not fake_inbox.objects


def test_promote_merges_queued_snapshots_in_arrival_order(store, fake_inbox, monkeypatch):
    monkeypatch.setattr(ca.settings, "AUCTION_WEBHOOK_HMAC_SECRET", "")
    monkeypatch.setattr(ca.settings, "AUCTION_WEBHOOK_BEARER_TOKEN", "")
    monkeypatch.setattr(ca.settings, "AUCTION_WEBHOOK_REQUIRE_AUTH", False)
    t1, t2 = "2026-12-01T00:00:00.0000000Z", "2026-12-02T00:00:00.0000000Z"
    ca._queue_snapshot(_snapshot_body(_auction(1, "Active", t1)), None, "append", None, None, None, None)
    ca._queue_snapshot(_snapshot_body(_auction(1, "Sold", t2), _auction(2, "Active", t2)),
                       None, "append", None, None, None, None)
    fake_inbox.put(f"{ca._inbox_prefix()}/99999999999999999999-bad-append.json.gz", b"garbage")

    assert ca.promote_inbox() == ["primary"]

    recs = store.records("mod-tops")
    assert recs[1]["State"] == "Sold" and set(recs) == {1, 2}
    assert not fake_inbox.objects  # merged ones + the unusable one are gone


def test_promote_stops_at_a_retryable_failure(store, fake_inbox, monkeypatch):
    monkeypatch.setattr(ca.settings, "AUCTION_WEBHOOK_HMAC_SECRET", "")
    monkeypatch.setattr(ca.settings, "AUCTION_WEBHOOK_BEARER_TOKEN", "")
    monkeypatch.setattr(ca.settings, "AUCTION_WEBHOOK_REQUIRE_AUTH", False)
    ca._queue_snapshot(_snapshot_body(_auction(1, "Active", "t")), None, "append", None, None, None, None)

    def busy(*_a, **_k):
        raise HTTPException(status_code=503, detail="busy")

    monkeypatch.setattr(ca, "_persist_snapshot", busy)
    with pytest.raises(RuntimeError):
        ca.promote_inbox()
    assert len(fake_inbox.objects) == 1  # kept for the next drain
