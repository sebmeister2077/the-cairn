"""Shared fixtures."""

from datetime import datetime, timedelta, timezone

import pytest

from app.core import contribution_inbox


class FakeInbox:
    """In-memory stand-in for the private R2 contribution inbox."""

    def __init__(self):
        self.objects = {}  # key -> {"body", "metadata", "last_modified"}

    def put(self, key, gz_bytes, metadata=None):
        self.objects[key] = {
            "body": gz_bytes,
            "metadata": {k: v for k, v in (metadata or {}).items() if v},
            "last_modified": datetime.now(timezone.utc),
        }

    def get(self, key):
        obj = self.objects.get(key)
        return {"body": obj["body"], "metadata": dict(obj["metadata"])} if obj else None

    def exists(self, key):
        return key in self.objects

    def list_objects(self, prefix):
        prefix = prefix.rstrip("/") + "/"
        return [
            {"key": k, "size": len(v["body"]), "last_modified": v["last_modified"]}
            for k, v in sorted(self.objects.items())
            if k.startswith(prefix)
        ]

    def delete(self, keys):
        for k in keys:
            self.objects.pop(k, None)

    def age(self, key, seconds):
        self.objects[key]["last_modified"] -= timedelta(seconds=seconds)


@pytest.fixture
def fake_inbox(monkeypatch):
    inbox = FakeInbox()
    for name in ("put", "get", "exists", "list_objects", "delete"):
        monkeypatch.setattr(contribution_inbox, name, getattr(inbox, name))
    return inbox
