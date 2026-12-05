"""Cleared-game-version setting: admin version-gate route + signed license payload (mocked DB)."""

import asyncio

import pytest
from fastapi import HTTPException

from app.routes import admin_program
from app.routes import licenses
from app.routes.admin_program import VersionGateBody


def run(coro):
    return asyncio.run(coro)


@pytest.fixture
def store(monkeypatch):
    data: dict = {}
    calls: list = []

    def _set(values, *, updated_by=None):
        calls.append(dict(values))
        for k, v in values.items():
            v = (v or "").strip() or None
            if v is None:
                data.pop(k, None)
            else:
                data[k] = v
        return dict(data)

    monkeypatch.setattr(admin_program.db, "get_program_settings", lambda: dict(data))
    monkeypatch.setattr(admin_program.db, "set_program_settings", _set)
    monkeypatch.setattr(admin_program.db, "list_current_program_builds", lambda: [])
    monkeypatch.setattr(admin_program.accounts_db, "audit_log", lambda *a, **k: None)
    return data, calls


def test_set_cleared_game_version_is_returned(store):
    out = run(
        admin_program.set_version_gate(
            VersionGateBody(cleared_game_version="1.23.0-rc.1"), request=None, admin_key="k"
        )
    )
    assert out["cleared_game_version"] == "1.23.0-rc.1"


@pytest.mark.parametrize("bad", ["latest", "1", "1.22.7 beta", "v1.22.7"])
def test_invalid_cleared_game_version_rejected(store, bad):
    with pytest.raises(HTTPException) as exc:
        run(
            admin_program.set_version_gate(
                VersionGateBody(cleared_game_version=bad), request=None, admin_key="k"
            )
        )
    assert exc.value.status_code == 400
    assert store[1] == []


def test_omitted_fields_are_left_untouched(store):
    data, calls = store
    data["min_supported_version"] = "1.5.0"
    run(
        admin_program.set_version_gate(
            VersionGateBody(cleared_game_version="1.22.7"), request=None, admin_key="k"
        )
    )
    assert calls == [{"cleared_game_version": "1.22.7"}]
    assert data["min_supported_version"] == "1.5.0"


def test_license_payload_carries_clearance(monkeypatch):
    monkeypatch.setattr(
        licenses.db,
        "get_program_settings",
        lambda: {"cleared_game_version": "1.22.7", "uncleared_version_message": "Wait for us."},
    )
    payload: dict = {}
    licenses._add_version_policy(payload, None)
    assert payload["cleared_game_version"] == "1.22.7"
    assert payload["uncleared_version_message"] == "Wait for us."


def test_license_payload_omits_clearance_when_unset(monkeypatch):
    monkeypatch.setattr(
        licenses.db, "get_program_settings", lambda: {"uncleared_version_message": "orphan"}
    )
    payload: dict = {}
    licenses._add_version_policy(payload, None)
    assert "cleared_game_version" not in payload
    assert "uncleared_version_message" not in payload


def test_license_payload_omits_clearance_when_check_disabled(monkeypatch):
    monkeypatch.setattr(
        licenses.db,
        "get_program_settings",
        lambda: {"cleared_game_version": "1.22.7", "game_version_check_enabled": "false"},
    )
    payload: dict = {}
    licenses._add_version_policy(payload, None)
    assert "cleared_game_version" not in payload


def test_toggle_round_trips_and_keeps_cleared_version(store):
    data, _ = store
    data["cleared_game_version"] = "1.22.7"
    out = run(
        admin_program.set_version_gate(
            VersionGateBody(game_version_check_enabled=False), request=None, admin_key="k"
        )
    )
    assert out["game_version_check_enabled"] is False
    assert out["cleared_game_version"] == "1.22.7"
    out = run(
        admin_program.set_version_gate(
            VersionGateBody(game_version_check_enabled=True), request=None, admin_key="k"
        )
    )
    assert out["game_version_check_enabled"] is True
