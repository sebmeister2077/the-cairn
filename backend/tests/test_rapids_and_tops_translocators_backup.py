"""Unit tests for the map-features.rapids.json and upstream-translocators backups."""

import pytest

from app.tasks import weekly_backup as wb


# ---------------------------------------------------------------------------
# Map-features rapids (mirrors the traders flow)
# ---------------------------------------------------------------------------


def _patch_rapids_r2(
    monkeypatch,
    *,
    live_exists=True,
    target_exists=False,
    schedule="weekly",
    existing_backups=None,
):
    calls = {"copies": []}
    monkeypatch.setattr(
        wb.r2_storage,
        "map_features_rapids_live",
        lambda: ("mf-bucket", "map-features/map-features.rapids.json"),
    )
    monkeypatch.setattr(
        wb.r2_storage,
        "map_features_rapids_backup_scheduled_key",
        lambda y, w: f"backups/map-features-rapids-{y:04d}-W{w:02d}.json",
    )
    monkeypatch.setattr(wb.r2_storage, "object_exists", lambda key: target_exists)
    monkeypatch.setattr(
        wb.r2_storage, "object_exists_in_bucket", lambda bucket, key: live_exists
    )
    monkeypatch.setattr(
        wb,
        "get_backup_schedule",
        lambda: {"map_features_rapids": schedule},
    )
    monkeypatch.setattr(
        wb, "list_map_features_rapids_backups", lambda: list(existing_backups or [])
    )

    def _copy(src_bucket, src_key, dest_key):
        calls["copies"].append((src_bucket, src_key, dest_key))

    monkeypatch.setattr(wb.r2_storage, "copy_object_from_bucket", _copy)
    return calls


def test_rapids_scheduled_skipped_when_disabled(monkeypatch):
    monkeypatch.setattr(wb, "_now_iso_week", lambda: (2026, 17))
    calls = _patch_rapids_r2(monkeypatch, schedule="disabled")
    assert wb.create_scheduled_map_features_rapids_snapshot_if_due() is None
    assert calls["copies"] == []


def test_rapids_scheduled_created_when_due(monkeypatch):
    monkeypatch.setattr(wb, "_now_iso_week", lambda: (2026, 18))
    calls = _patch_rapids_r2(monkeypatch, schedule="weekly", existing_backups=[])
    key = wb.create_scheduled_map_features_rapids_snapshot_if_due()
    assert key == "backups/map-features-rapids-2026-W18.json"
    assert len(calls["copies"]) == 1
    assert calls["copies"][0][2] == key


def test_rapids_scheduled_idempotent_when_target_exists(monkeypatch):
    monkeypatch.setattr(wb, "_now_iso_week", lambda: (2026, 18))
    calls = _patch_rapids_r2(monkeypatch, target_exists=True, existing_backups=[])
    assert wb.create_scheduled_map_features_rapids_snapshot_if_due() is None
    assert calls["copies"] == []


def test_rapids_scheduled_skipped_when_live_missing(monkeypatch):
    monkeypatch.setattr(wb, "_now_iso_week", lambda: (2026, 18))
    calls = _patch_rapids_r2(monkeypatch, live_exists=False, existing_backups=[])
    assert wb.create_scheduled_map_features_rapids_snapshot_if_due() is None
    assert calls["copies"] == []


@pytest.mark.parametrize(
    "key,expected",
    [
        ("backups/map-features-rapids-2026-W18.json", "scheduled"),
        ("backups/map-features-rapids-2026-W18-manual-1700000000.json", "manual"),
        ("backups/map-features-traders-2026-W18.json", None),
        ("backups/map-features-rapids-2026-W18.geojson", None),
    ],
)
def test_classify_mf_rapids(key, expected):
    assert wb._classify_mf_rapids(key) == expected


# ---------------------------------------------------------------------------
# Upstream TOPS translocators (fetch + store, no restore)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "key,expected",
    [
        ("backups/tops-translocators-2026-W18.json", "scheduled"),
        ("backups/tops-translocators-2026-W18-manual-1700000000.json", "manual"),
        ("backups/translocators-2026-W18.geojson", None),
        ("backups/map-features-traders-2026-W18.json", None),
    ],
)
def test_classify_tops_tl(key, expected):
    assert wb._classify_tops_tl(key) == expected


def test_tops_tl_scheduled_skipped_when_disabled(monkeypatch):
    monkeypatch.setattr(wb, "_now_iso_week", lambda: (2026, 17))
    monkeypatch.setattr(wb, "get_backup_schedule", lambda: {"tops_translocators": "disabled"})
    monkeypatch.setattr(wb, "list_tops_translocators_backups", lambda: [])
    uploads = []
    monkeypatch.setattr(wb, "_fetch_tops_translocators_bytes", lambda: b"{}")
    monkeypatch.setattr(
        wb.r2_storage, "upload_bytes", lambda *a, **k: uploads.append(a)
    )
    assert wb.create_scheduled_tops_translocators_snapshot_if_due() is None
    assert uploads == []


def test_tops_tl_scheduled_created_when_due(monkeypatch):
    monkeypatch.setattr(wb, "_now_iso_week", lambda: (2026, 18))
    monkeypatch.setattr(wb, "get_backup_schedule", lambda: {"tops_translocators": "weekly"})
    monkeypatch.setattr(wb, "list_tops_translocators_backups", lambda: [])
    monkeypatch.setattr(
        wb.r2_storage,
        "tops_translocators_backup_scheduled_key",
        lambda y, w: f"backups/tops-translocators-{y:04d}-W{w:02d}.json",
    )
    monkeypatch.setattr(wb.r2_storage, "object_exists", lambda key: False)
    monkeypatch.setattr(
        wb, "_fetch_tops_translocators_bytes",
        lambda: b'{"type":"FeatureCollection","features":[]}',
    )
    uploads = []
    monkeypatch.setattr(
        wb.r2_storage, "upload_bytes",
        lambda key, data, content_type=None: uploads.append((key, data)),
    )
    key = wb.create_scheduled_tops_translocators_snapshot_if_due()
    assert key == "backups/tops-translocators-2026-W18.json"
    assert len(uploads) == 1
    assert uploads[0][0] == key


def _patch_run_now(monkeypatch, *, flag_on, map_data_disabled=False):
    calls = []
    monkeypatch.setattr(wb.ff, "is_feature_enabled", lambda key: flag_on)
    monkeypatch.setattr(wb.settings, "MAP_DATA_DISABLED", map_data_disabled)
    for name in (
        "create_scheduled_snapshot_if_due",
        "cleanup_old_backups",
        "create_scheduled_geojson_snapshots_if_due",
        "create_scheduled_map_features_traders_snapshot_if_due",
        "create_scheduled_elk_walkable_snapshot_if_due",
        "create_scheduled_map_features_rapids_snapshot_if_due",
        "create_scheduled_tops_translocators_snapshot_if_due",
        "create_scheduled_tops_landmarks_snapshot_if_due",
        "cleanup_old_geojson_backups",
        "cleanup_old_map_features_traders_backups",
        "cleanup_old_map_features_rapids_backups",
        "cleanup_old_tops_translocators_backups",
        "cleanup_old_tops_landmarks_backups",
        "create_scheduled_map_features_broken_tls_snapshot_if_due",
        "create_scheduled_map_features_player_claims_snapshot_if_due",
        "create_scheduled_auction_raw_snapshot_if_due",
        "cleanup_old_map_features_broken_tls_backups",
        "cleanup_old_map_features_player_claims_backups",
        "cleanup_old_auction_raw_backups",
    ):
        monkeypatch.setattr(
            wb, name, lambda name=name: calls.append(name) or (
                {"deleted": 0} if name.startswith("cleanup") else None
            ),
        )
    return calls


def test_run_now_category_backups_ignore_weekly_backups_flag(monkeypatch):
    calls = _patch_run_now(monkeypatch, flag_on=False)
    wb.run_now()
    assert "create_scheduled_snapshot_if_due" not in calls
    assert "cleanup_old_backups" not in calls
    for name in (
        "create_scheduled_geojson_snapshots_if_due",
        "create_scheduled_map_features_traders_snapshot_if_due",
        "create_scheduled_elk_walkable_snapshot_if_due",
        "create_scheduled_map_features_rapids_snapshot_if_due",
        "create_scheduled_tops_translocators_snapshot_if_due",
        "create_scheduled_tops_landmarks_snapshot_if_due",
        "cleanup_old_map_features_traders_backups",
        "create_scheduled_map_features_broken_tls_snapshot_if_due",
        "create_scheduled_map_features_player_claims_snapshot_if_due",
        "create_scheduled_auction_raw_snapshot_if_due",
        "cleanup_old_auction_raw_backups",
    ):
        assert name in calls


@pytest.mark.parametrize("map_data_disabled,expected", [(False, True), (True, False)])
def test_run_now_combined_db_respects_kill_switch(monkeypatch, map_data_disabled, expected):
    calls = _patch_run_now(monkeypatch, flag_on=True, map_data_disabled=map_data_disabled)
    wb.run_now()
    assert ("create_scheduled_snapshot_if_due" in calls) is expected
    assert "create_scheduled_map_features_traders_snapshot_if_due" in calls


def test_tops_tl_scheduled_swallows_fetch_failure(monkeypatch):
    monkeypatch.setattr(wb, "_now_iso_week", lambda: (2026, 18))
    monkeypatch.setattr(wb, "get_backup_schedule", lambda: {"tops_translocators": "weekly"})
    monkeypatch.setattr(wb, "list_tops_translocators_backups", lambda: [])
    monkeypatch.setattr(
        wb.r2_storage,
        "tops_translocators_backup_scheduled_key",
        lambda y, w: f"backups/tops-translocators-{y:04d}-W{w:02d}.json",
    )
    monkeypatch.setattr(wb.r2_storage, "object_exists", lambda key: False)

    def _boom():
        raise RuntimeError("upstream down")

    monkeypatch.setattr(wb, "_fetch_tops_translocators_bytes", _boom)
    # Should log + swallow, returning None instead of raising.
    assert wb.create_scheduled_tops_translocators_snapshot_if_due() is None

# ---------------------------------------------------------------------------
# Upstream TOPS landmarks + newest-backup index for the frontend fallback
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "key,expected",
    [
        ("backups/tops-landmarks-2026-W18.json", "scheduled"),
        ("backups/tops-landmarks-2026-W18-manual-1700000000.json", "manual"),
        ("backups/landmarks-2026-W18.geojson", None),
        ("backups/tops-translocators-2026-W18.json", None),
    ],
)
def test_classify_tops_lm(key, expected):
    assert wb._classify_tops_lm(key) == expected


def test_tops_lm_scheduled_follows_tops_translocators_cadence(monkeypatch):
    monkeypatch.setattr(wb, "_now_iso_week", lambda: (2026, 18))
    monkeypatch.setattr(wb, "get_backup_schedule", lambda: {"tops_translocators": "disabled"})
    monkeypatch.setattr(wb, "list_tops_landmarks_backups", lambda: [])
    monkeypatch.setattr(wb, "_fetch_tops_landmarks_bytes", lambda: b"{}")
    uploads = []
    monkeypatch.setattr(wb.r2_storage, "upload_bytes", lambda *a, **k: uploads.append(a))
    assert wb.create_scheduled_tops_landmarks_snapshot_if_due() is None

    monkeypatch.setattr(wb, "get_backup_schedule", lambda: {"tops_translocators": "weekly"})
    monkeypatch.setattr(wb.r2_storage, "object_exists", lambda key: False)
    assert wb.create_scheduled_tops_landmarks_snapshot_if_due() == (
        "backups/tops-landmarks-2026-W18.json"
    )
    assert [u[0] for u in uploads] == ["backups/tops-landmarks-2026-W18.json"]


def test_latest_tops_export_backups_picks_newest_per_kind(monkeypatch):
    from datetime import datetime, timezone

    def ts(day):
        return datetime(2026, 11, day, tzinfo=timezone.utc)

    objects = [
        {"key": "backups/tops-translocators-2026-W46.json", "size": 1, "last_modified": ts(9)},
        {"key": "backups/tops-translocators-2026-W47.json", "size": 1, "last_modified": ts(16)},
        {
            "key": "backups/tops-translocators-2026-W47-manual-1700000000.json",
            "size": 1,
            "last_modified": ts(12),
        },
        {"key": "backups/tops-landmarks-2026-W47-manual-1700000000.json", "size": 1,
         "last_modified": ts(18)},
        # The Cairn's own geojson backups must never be offered as TOPS fallbacks.
        {"key": "backups/translocators-2026-W49.geojson", "size": 1, "last_modified": ts(30)},
        {"key": "backups/landmarks-2026-W49.geojson", "size": 1, "last_modified": ts(30)},
    ]
    monkeypatch.setattr(wb.r2_storage, "list_backup_objects", lambda: objects)
    assert wb.latest_tops_export_backups() == {
        "translocators": {
            "key": "backups/tops-translocators-2026-W47.json",
            "last_modified": ts(16).isoformat(),
        },
        "landmarks": {
            "key": "backups/tops-landmarks-2026-W47-manual-1700000000.json",
            "last_modified": ts(18).isoformat(),
        },
    }


def test_latest_tops_export_backups_none_when_missing(monkeypatch):
    monkeypatch.setattr(wb.r2_storage, "list_backup_objects", lambda: [])
    assert wb.latest_tops_export_backups() == {"translocators": None, "landmarks": None}
