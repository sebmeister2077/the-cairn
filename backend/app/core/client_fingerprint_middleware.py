"""ASGI middleware that binds ``X-Client-FP`` to the request context.

Pure ASGI (not ``BaseHTTPMiddleware``) so the ``ContextVar`` set here is
visible to route handlers, dependencies and thread-pool work they spawn.
After the response has been sent, a throttled *sighting* (fingerprint, api
key, ip hash, day) is persisted in a worker thread — it never delays or
fails the request.
"""

from __future__ import annotations

import logging

from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.types import ASGIApp, Receive, Scope, Send

from ..auth import _get_client_ip, _hash_ip
from ..core import client_fingerprint


logger = logging.getLogger("app.client_fingerprint")

_HEADER = client_fingerprint.HEADER_NAME.lower().encode()


class ClientFingerprintMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope.get("method") == "OPTIONS":
            await self.app(scope, receive, send)
            return

        raw = None
        for name, value in scope.get("headers") or ():
            if name == _HEADER:
                raw = value.decode("latin-1")
                break
        fp = client_fingerprint.parse(raw)
        if fp is None:
            await self.app(scope, receive, send)
            return

        token = client_fingerprint.set_current(fp)
        try:
            await self.app(scope, receive, send)
        finally:
            client_fingerprint.reset(token)

        try:
            request = Request(scope)
            due = client_fingerprint.note_sighting(
                fp,
                request.headers.get("X-API-Key"),
                _hash_ip(_get_client_ip(request)),
            )
            if due is not None:
                await run_in_threadpool(client_fingerprint.persist_sighting, *due)
        except Exception as exc:  # pragma: no cover — best-effort
            logger.warning("fingerprint sighting failed: %s", exc)
