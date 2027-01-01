"""Unit tests for the broken-translocators, player-claims and auction-raw backups."""

from datetime import datetime, timedelta, timezone

import pytest

from app.tasks import weekly_backup as wb


NEW_CATEGORIES = ("map_features_broken_tls", "map_features_player_claims", "auction_raw")
OLD_CATEGORIES = (
    "traders",
    "map_features_traders",
    "elk_walkable",
    "map_features_rapids",
    "tops_translocators",
)


def _ago(days):
    return datetime.now(timezone.utc) - timedelta(days=days)


@pytest.fixture
def default_schedule(monkeypatch):
    """No stored schedule → every category uses its default cadence."""
    monkeypatch.setattr(wb.db, "get_app_setting", lambda key: None)


# ---------------------------------------------------------------------------
# Schedule defaults
# ---------------------------------------------------------------------------


def test_new_categories_default_monthly_old_stay_weekly(default_schedule):
    schedule = wb.get_backup_schedule()
    for cat in NEW_CATEGORIES:
        assert schedule[cat] == "monthly"
    for cat in OLD_CATEGORIES:
        assert schedule[cat] == "weekly"


def test_normalise_keeps_valid_values_and_defaults_invalid():
    out = wb._normalise_backup_schedule(
        {"auction_raw": "weekly", "map_features_player_claims": "bogus", "traders": "bogus"}
    )
    assert out["auction_raw"] == "weekly"
    assert out["map_features_player_claims"] == "monthly"
    assert out["traders"] == "weekly"


@pytest.mark.parametrize(
    "category,days_ago,expected",
    [
        ("map_features_broken_tls", 10, False),
        ("map_features_broken_tls", 31, True),
        ("auction_raw", 20, False),
        ("traders", 10, True),
    ],
)
def test_interval_due_uses_per_category_default(default_schedule, category, days_ago, expected):
    assert wb._interval_due(category, _ago(days_ago)) is expected


def test_set_backup_schedule_accepts_new_categories(monkeypatch, default_schedule):
    saved = {}
    monkeypatch.setattr(
        wb.db, "set_app_setting", lambda key, value, updated_by_key="": saved.update(value)
    )
    out = wb.set_backup_schedule({"auction_raw": "disabled", "map_features_broken_tls": "weekly"})
    assert out["auction_raw"] == "disabled"
    assert out["map_features_broken_tls"] == "weekly"
    assert out["map_features_player_claims"] == "monthly"
    assert saved == out


# ---------------------------------------------------------------------------
# Broken translocators / player claims (published map-features JSON)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "key,tls,claims",
    [
        ("backups/map-features-translocators-2026-W18.json", "scheduled", None),
        ("backups/map-features-translocators-2026-W18-manual-1700000000.json", "manual", None),
        ("backups/map-features-playerclaims-2026-W18.json", None, "scheduled"),
        ("backups/map-features-playerclaims-2026-W18-manual-1700000000.json", None, "manual"),
        ("backups/translocators-2026-W18.geojson", None, None),
        ("backups/tops-translocators-2026-W18.json", None, None),
    ],
)
def test_classify_new_map_features(key, tls, claims):
    assert wb._classify_mf_broken_tls(key) == tls
    assert wb._classify_mf_player_claims(key) == claims


def test_new_map_features_not_confused_with_tops_or_geojson():
    assert wb._classify_tops_tl("backups/map-features-translocators-2026-W18.json") is None
    assert wb._classify_geojson("backups/map-features-translocators-2026-W18.json") is None


def _patch_public_json(monkeypatch, *, existing=None, live_exists=True):
    calls = {"copies": []}
    monkeypatch.setattr(wb.settings, "MAP_FEATURES_PUBLIC_BUCKET", "mf-bucket")
    monkeypatch.setattr(wb.settings, "MAP_FEATURES_PREFIX", "map-features")
    monkeypatch.setattr(wb, "_now_iso_week", lambda: (2026, 18))
    monkeypatch.setattr(wb.r2_storage, "list_backup_objects", lambda: list(existing or []))
    monkeypatch.setattr(wb.r2_storage, "object_exists", lambda key: False)
    monkeypatch.setattr(
        wb.r2_storage, "object_exists_in_bucket", lambda bucket, key: live_exists
    )
    monkeypatch.setattr(
        wb.r2_storage,
        "copy_object_from_bucket",
        lambda b, k, dest: calls["copies"].append((b, k, dest)),
    )
    return calls


def test_broken_tls_scheduled_copies_published_file(monkeypatch, default_schedule):
    calls = _patch_public_json(monkeypatch)
    key = wb.create_scheduled_map_features_broken_tls_snapshot_if_due()
    assert key == "backups/map-features-translocators-2026-W18.json"
    assert calls["copies"] == [
        ("mf-bucket", "map-features/map-features.translocators.json", key)
    ]


def test_player_claims_scheduled_not_due_within_month(monkeypatch, default_schedule):
    existing = [
        {
            "key": "backups/map-features-playerclaims-2026-W16.json",
            "size": 1,
            "last_modified": _ago(14),
        }
    ]
    calls = _patch_public_json(monkeypatch, existing=existing)
    assert wb.create_scheduled_map_features_player_claims_snapshot_if_due() is None
    assert calls["copies"] == []


def test_player_claims_scheduled_skipped_when_live_missing(monkeypatch, default_schedule):
    calls = _patch_public_json(monkeypatch, live_exists=False)
    assert wb.create_scheduled_map_features_player_claims_snapshot_if_due() is None
    assert calls["copies"] == []


def test_player_claims_manual_key(monkeypatch):
    calls = _patch_public_json(monkeypatch)
    key = wb.create_manual_map_features_player_claims_snapshot()
    assert wb._RE_MF_PLAYER_CLAIMS_MANUAL.match(key)
    assert calls["copies"] == [("mf-bucket", "map-features/map-features.playerclaims.json", key)]


# ---------------------------------------------------------------------------
# Auction raw data (private bucket, folder snapshots)
# ---------------------------------------------------------------------------


class _FakeR2:
    def __init__(self):
        self.objects = {}  # (bucket, key) -> (size, last_modified)
        self.copies = []
        self.deleted = []
        self.fail_on = None

    def put(self, bucket, key, size=1, last_modified=None):
        self.objects[(bucket, key)] = (size, last_modified or _ago(0))

    def list_objects_in_bucket(self, bucket, prefix):
        return [
            {"key": k, "size": s, "last_modified": lm}
            for (b, k), (s, lm) in sorted(self.objects.items())
            if b == bucket and k.startswith(prefix)
        ]

    def copy_object_within_bucket(self, bucket, src, dest):
        if self.fail_on and dest.endswith(self.fail_on):
            raise RuntimeError("copy failed")
        size, _ = self.objects[(bucket, src)]
        self.copies.append((bucket, src, dest))
        self.put(bucket, dest, size)

    def delete_keys_in_bucket(self, bucket, keys):
        for k in keys:
            self.deleted.append((bucket, k))
            self.objects.pop((bucket, k), None)


@pytest.fixture
def fake_r2(monkeypatch):
    fake = _FakeR2()
    monkeypatch.setattr(wb.settings, "R2_PRIVATE_BUCKET_NAME", "priv")
    monkeypatch.setattr(wb.settings, "R2_BUCKET_NAME", "pub")
    monkeypatch.setattr(wb.settings, "AUCTION_RAW_PREFIX", "auction/raw")
    monkeypatch.setattr(wb, "_now_iso_week", lambda: (2026, 18))
    for name in ("list_objects_in_bucket", "copy_object_within_bucket", "delete_keys_in_bucket"):
        monkeypatch.setattr(wb.r2_storage, name, getattr(fake, name))
    for key in (
        "auction/raw/seed.jsonl.gz",
        "auction/raw/abc123.jsonl.gz",
        "auction/raw/mod-srv1.jsonl.gz",
        "auction/servers/mod-srv1.json",
        "auction/registry.json.gz",
        "auction/gamedata/item-sources.json.gz",
        "auction/inbox/mod-srv1/1700000000.jsonl.gz",
        "auction/raw/inbox/pending.jsonl.gz",
    ):
        fake.put("priv", key)
    return fake


def test_auction_raw_copies_sources_inside_private_bucket(fake_r2, default_schedule):
    folder = wb.create_scheduled_auction_raw_snapshot_if_due()
    assert folder == "backups/auction-raw-2026-W18/"
    assert {b for b, _, _ in fake_r2.copies} == {"priv"}
    assert sorted(dest for _, _, dest in fake_r2.copies) == [
        "backups/auction-raw-2026-W18/raw/abc123.jsonl.gz",
        "backups/auction-raw-2026-W18/raw/mod-srv1.jsonl.gz",
        "backups/auction-raw-2026-W18/raw/seed.jsonl.gz",
        "backups/auction-raw-2026-W18/servers/mod-srv1.json",
    ]
    assert not any(b == "pub" for b, _ in fake_r2.objects)


def test_auction_raw_skipped_when_private_bucket_is_public(
    monkeypatch, fake_r2, default_schedule
):
    monkeypatch.setattr(wb.settings, "R2_PRIVATE_BUCKET_NAME", "pub")
    assert wb.create_scheduled_auction_raw_snapshot_if_due() is None
    assert wb.list_auction_raw_backups() == []
    with pytest.raises(RuntimeError):
        wb.create_manual_auction_raw_snapshot()
    assert fake_r2.copies == []


def test_auction_raw_not_due_within_month(fake_r2, default_schedule):
    fake_r2.put("priv", "backups/auction-raw-2026-W16/raw/seed.jsonl.gz", last_modified=_ago(14))
    assert wb.create_scheduled_auction_raw_snapshot_if_due() is None
    assert fake_r2.copies == []


def test_auction_raw_due_after_month(fake_r2, default_schedule):
    fake_r2.put("priv", "backups/auction-raw-2026-W13/raw/seed.jsonl.gz", last_modified=_ago(31))
    assert wb.create_scheduled_auction_raw_snapshot_if_due() == "backups/auction-raw-2026-W18/"


def test_auction_raw_partial_copy_is_removed(fake_r2, default_schedule):
    fake_r2.fail_on = "servers/mod-srv1.json"
    assert wb.create_scheduled_auction_raw_snapshot_if_due() is None
    assert not any(k.startswith("backups/") for _, k in fake_r2.objects)


def test_auction_raw_manual_and_list(fake_r2):
    folder = wb.create_manual_auction_raw_snapshot()
    assert wb._RE_AUCTION_RAW_FOLDER.match(folder)
    assert "-manual-" in folder and folder.endswith("/")
    backups = wb.list_auction_raw_backups()
    assert len(backups) == 1
    assert backups[0]["key"] == folder
    assert backups[0]["kind"] == "manual"
    assert backups[0]["file_count"] == 4
    assert "keys" not in backups[0]


def test_auction_raw_cleanup_trims_whole_folders(monkeypatch, fake_r2):
    monkeypatch.setattr(wb.settings, "BACKUP_KEEP_SCHEDULED", 2)
    monkeypatch.setattr(wb.settings, "BACKUP_KEEP_MANUAL", 1)
    for i, week in enumerate((10, 11, 12)):
        for name in ("raw/seed.jsonl.gz", "servers/mod-srv1.json"):
            fake_r2.put(
                "priv", f"backups/auction-raw-2026-W{week}/{name}", last_modified=_ago(40 - i)
            )
    for i, ts in enumerate((1700000000, 1700000100)):
        fake_r2.put(
            "priv",
            f"backups/auction-raw-2026-W12-manual-{ts}/raw/seed.jsonl.gz",
            last_modified=_ago(20 - i),
        )
    assert wb.cleanup_old_auction_raw_backups() == {"deleted": 2}
    assert sorted(k for _, k in fake_r2.deleted) == [
        "backups/auction-raw-2026-W10/raw/seed.jsonl.gz",
        "backups/auction-raw-2026-W10/servers/mod-srv1.json",
        "backups/auction-raw-2026-W12-manual-1700000000/raw/seed.jsonl.gz",
    ]
    assert {b for b, _ in fake_r2.deleted} == {"priv"}
