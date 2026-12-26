"""Route-level tests for the ``/usage/guide-event``, ``/usage/grouping-event`` and
``/usage/converter-event`` ingest endpoints."""

import asyncio

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from app.routes import usage_ingest as u


def _request():
    return Request(
        {"type": "http", "method": "POST", "path": "/", "headers": [],
         "client": ("127.0.0.1", 1), "query_string": b""}
    )


@pytest.fixture
def recorded(monkeypatch):
    calls = []
    monkeypatch.setattr(u, "check_scoped_rate_limit", lambda *a, **k: None)
    monkeypatch.setattr(u, "resolve_key_id", lambda key: f"id-{key}")
    monkeypatch.setattr(
        u.usage_events, "record", lambda event_type, **kw: calls.append((event_type, kw))
    )
    return calls


def _guide(payload, key=None):
    return asyncio.run(u.record_guide_event(_request(), payload, key))


def _grouping(payload, key=None):
    return asyncio.run(u.record_grouping_event(_request(), payload, key))


def test_guide_shown_records_trigger_and_actor(recorded):
    _guide({"guide_id": "tl_groupings", "action": "shown", "trigger": "auto"}, key="k1")
    event_type, kw = recorded[0]
    assert event_type == "guide.shown"
    assert kw["category"] == "guide"
    assert kw["actor_api_key_id"] == "id-k1"
    assert kw["metadata"] == {"guide_id": "tl_groupings", "trigger": "auto"}


def test_guide_skipped_keeps_valid_step_and_drops_out_of_range_or_bool(recorded):
    _guide({"guide_id": "tl_groupings", "action": "skipped", "step": 2, "total": 5})
    _guide({"guide_id": "tl_groupings", "action": "skipped", "step": 999, "total": True})
    assert recorded[0][1]["metadata"] == {"guide_id": "tl_groupings", "step": 2, "total": 5}
    assert recorded[1][1]["metadata"] == {"guide_id": "tl_groupings"}


@pytest.mark.parametrize(
    "payload",
    [
        {"guide_id": "tl_groupings", "action": "opened"},
        {"guide_id": "Bad Id!", "action": "shown"},
        {"action": "shown"},
    ],
)
def test_guide_rejects_invalid_payloads(recorded, payload):
    with pytest.raises(HTTPException) as exc:
        _guide(payload)
    assert exc.value.status_code == 400
    assert recorded == []


def test_grouping_import_records_mode_and_count(recorded):
    _grouping({"action": "import", "mode": "merge", "count": 3})
    event_type, kw = recorded[0]
    assert event_type == "grouping.import"
    assert kw["category"] == "grouping"
    assert kw["metadata"] == {"count": 3, "mode": "merge"}


def test_grouping_invalid_import_and_unknown_mode_carry_no_extra_metadata(recorded):
    _grouping({"action": "import_invalid", "count": 4})
    _grouping({"action": "export", "mode": "merge", "count": -1})
    assert recorded[0] == ("grouping.import_invalid", recorded[0][1])
    assert recorded[0][1]["metadata"] is None
    assert recorded[1][1]["metadata"] is None


def test_grouping_rejects_unknown_action(recorded):
    with pytest.raises(HTTPException) as exc:
        _grouping({"action": "delete"})
    assert exc.value.status_code == 400
    assert recorded == []


def _converter(payload, key=None):
    return asyncio.run(u.record_converter_event(_request(), payload, key))


def test_converter_convert_sanitizes_items_and_settings(recorded):
    _converter(
        {
            "action": "convert",
            "have": [
                {"id": 42, "name": " Resin "},
                {"id": 42, "name": "Resin dup"},
                {"id": "7", "name": "string id"},
                {"id": 9, "name": ""},
                {"id": 5, "name": "Flax"},
            ],
            "want": {"id": 108, "name": "Gold ingot"},
            "basis": "p25",
            "window": "bogus",
            "gears": 1234,
        },
        key="k1",
    )
    event_type, kw = recorded[0]
    assert event_type == "converter.convert"
    assert kw["category"] == "converter"
    assert kw["actor_api_key_id"] == "id-k1"
    assert kw["metadata"] == {
        "want_id": 108,
        "want_name": "Gold ingot",
        "have": [{"id": 42, "name": "Resin"}, {"id": 5, "name": "Flax"}],
        "lines": 2,
        "basis": "p25",
        "gears": 1234,
    }


def test_converter_swap_carries_no_metadata(recorded):
    _converter({"action": "swap", "want": {"id": 1, "name": "x"}})
    assert recorded == [("converter.swap", recorded[0][1])]
    assert recorded[0][1]["metadata"] is None


@pytest.mark.parametrize(
    "payload",
    [
        {"action": "export"},
        {"action": "convert", "want": {"id": 1, "name": "x"}, "have": []},
        {"action": "convert", "want": {"id": 1, "name": "x"}, "have": [{"id": True, "name": "y"}]},
        {"action": "convert", "have": [{"id": 1, "name": "y"}]},
        {"action": "quick_pick", "want": {"id": -1, "name": "x"}},
    ],
)
def test_converter_rejects_invalid_payloads(recorded, payload):
    with pytest.raises(HTTPException) as exc:
        _converter(payload)
    assert exc.value.status_code == 400
    assert recorded == []


def _item_search(payload, key=None):
    return asyncio.run(u.record_item_search_event(_request(), payload, key))


def test_item_search_search_normalizes_query(recorded):
    _item_search({"action": "search", "q": "  Iron\tINGOT \x00", "results": 3, "filtered": False})
    event_type, kw = recorded[0]
    assert event_type == "item_search.search"
    assert kw["category"] == "item_search"
    assert kw["metadata"] == {"q": "iron ingot", "results": 3, "filtered": False}


def test_item_search_result_click_keeps_context_and_drops_bad_fields(recorded):
    _item_search(
        {
            "action": "result_click",
            "item": {"id": 42, "name": "Iron ingot"},
            "position": 2,
            "q": "Iron",
            "sort": "bogus",
            "filtered": True,
        },
        key="k1",
    )
    _item_search(
        {"action": "recent_click", "item": {"id": 7, "name": "Flax"}, "position": 0, "q": "x"}
    )
    assert recorded[0][1]["actor_api_key_id"] == "id-k1"
    assert recorded[0][1]["metadata"] == {
        "item_id": 42,
        "item_name": "Iron ingot",
        "position": 2,
        "q": "iron",
        "filtered": True,
    }
    assert recorded[1][0] == "item_search.recent_click"
    assert recorded[1][1]["metadata"] == {"item_id": 7, "item_name": "Flax"}


def test_item_search_filter_allow_lists_sort_values(recorded):
    _item_search({"action": "filter", "filter": "sort", "value": "views"})
    _item_search({"action": "filter", "filter": "sort", "value": "price"})
    _item_search({"action": "filter", "filter": "reset", "value": "anything"})
    _item_search({"action": "filter", "filter": "rarity", "value": "rare"})
    assert [kw["metadata"] for _, kw in recorded] == [
        {"filter": "sort", "value": "views"},
        {"filter": "sort"},
        {"filter": "reset"},
        {"filter": "rarity", "value": "rare"},
    ]


@pytest.mark.parametrize(
    "payload",
    [
        {"action": "browse"},
        {"action": "search", "q": "   "},
        {"action": "search"},
        {"action": "filter", "filter": "colour", "value": "red"},
        {"action": "result_click", "item": {"id": "1", "name": "x"}},
        {"action": "recent_click"},
    ],
)
def test_item_search_rejects_invalid_payloads(recorded, payload):
    with pytest.raises(HTTPException) as exc:
        _item_search(payload)
    assert exc.value.status_code == 400
    assert recorded == []


def _market(payload, key=None):
    return asyncio.run(u.record_market_event(_request(), payload, key))


def test_market_control_records_page_control_and_value(recorded):
    _market({"page": "overview", "action": "control", "control": "trends.metric", "value": "sold"})
    _market({"page": "insights", "action": "control", "control": "filter.q", "value": " Iron  INGOT "})
    _market({"page": "insights", "action": "control", "control": "filter.reset", "value": 5})
    assert recorded[0][0] == "market.control"
    assert recorded[0][1]["category"] == "market"
    assert [kw["metadata"] for _, kw in recorded] == [
        {"page": "overview", "control": "trends.metric", "value": "sold"},
        {"page": "insights", "control": "filter.q", "value": "iron ingot"},
        {"page": "insights", "control": "filter.reset"},
    ]


def test_market_item_open_and_export(recorded):
    _market(
        {
            "page": "insights",
            "action": "item_open",
            "source": "highlight",
            "detail": "Most volatile",
            "item": {"id": 42, "name": "Iron ingot"},
            "position": 0,
        }
    )
    _market({"page": "insights", "action": "export", "rows": 12})
    assert recorded[0][1]["metadata"] == {
        "page": "insights",
        "source": "highlight",
        "item_id": 42,
        "item_name": "Iron ingot",
        "detail": "Most volatile",
    }
    assert recorded[1] == ("market.export", recorded[1][1])
    assert recorded[1][1]["metadata"] == {"page": "insights", "rows": 12}


@pytest.mark.parametrize(
    "payload",
    [
        {"page": "listings", "action": "control", "control": "trends.metric"},
        {"page": "overview", "action": "click"},
        # Control ids are scoped to their page.
        {"page": "overview", "action": "control", "control": "filter.q", "value": "x"},
        {"page": "insights", "action": "control", "control": "evil.control"},
        {"page": "insights", "action": "item_open", "source": "chip", "item": {"id": 1, "name": "x"}},
        {"page": "insights", "action": "item_open", "source": "screener"},
    ],
)
def test_market_rejects_invalid_payloads(recorded, payload):
    with pytest.raises(HTTPException) as exc:
        _market(payload)
    assert exc.value.status_code == 400
    assert recorded == []
