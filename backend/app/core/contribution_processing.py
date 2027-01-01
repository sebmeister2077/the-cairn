"""Which instance processes contributions, and the queue that feeds it.

Every instance ACCEPTS VSProxy / VsAuctionExport uploads. Only the processing
instance parses, merges and publishes them, because those steps need far more
memory than the small hosts have:

* ``PROCESS_CONTRIBUTIONS`` (env, default true) makes an instance *eligible*.
* Among eligible instances a Postgres lease (row ``contribution-processor`` in
  ``instance_leader``) picks the one *active processor*; another eligible
  instance takes over within ``TTL`` seconds if it stops refreshing.
* Work is recorded in the ``contribution_work`` table (see
  ``database.request_contribution_work``) so a rebuild requested on any
  instance — or while the processor was down — is still done later.

Jobs:

* ``map-features``       — rebuild the public map-features files (the rebuild
  first stores any full snapshots waiting in the map-features inbox).
* ``auction:<dataset>``  — rebuild one auction dataset.
* ``auction-inbox``      — store uploads waiting in the auction inbox, then
  request the affected dataset rebuilds.

Rebuild jobs are handed to the existing debounced coalescers in
``auction_rebuild`` / ``map_features_rebuild``; those mark the job handled after
a successful rebuild.
"""

from __future__ import annotations

import asyncio
import logging
import secrets
import time
from typing import Callable, Dict, List, Optional

from ..config import settings
from . import database as db

logger = logging.getLogger("uvicorn.error")

JOB_MAP_FEATURES = "map-features"
JOB_AUCTION_INBOX = "auction-inbox"
_AUCTION_JOB_PREFIX = "auction:"

_LEASE_REFRESH_SECONDS = 15


def auction_job(dataset: str) -> str:
    return _AUCTION_JOB_PREFIX + dataset


class PartialDrainError(RuntimeError):
    """An inbox drain stopped early; ``datasets`` were already stored and still
    need their rebuild."""

    def __init__(self, message: str, datasets: List[str]):
        super().__init__(message)
        self.datasets = list(datasets)


class _State:
    def __init__(self) -> None:
        self.token = ""
        self.instance_label = ""
        self.is_processor = False
        self.started = False
        self.stop_event: Optional[asyncio.Event] = None
        self.tasks: List[asyncio.Task] = []
        # Highest requested_seq already handed to a local coalescer, per job, so
        # the poll does not re-signal (and keep resetting the debounce of) a
        # pending job.
        self.signaled: Dict[str, int] = {}
        self.last_sweep = 0.0


_state = _State()


def is_eligible() -> bool:
    return bool(settings.PROCESS_CONTRIBUTIONS)


def is_processor() -> bool:
    """True when this instance is the active contribution processor."""
    return is_eligible() and _state.is_processor


def current_info() -> dict:
    return {
        "eligible": is_eligible(),
        "is_processor": is_processor(),
        "instance_label": _state.instance_label,
    }


# --------------------------------------------------------------------------- #
# Queue helpers (best-effort: a database error never fails an upload)
# --------------------------------------------------------------------------- #
def enqueue(job: str) -> Optional[int]:
    """Record that ``job`` is due. Returns the new seq, or None on a DB error."""
    try:
        return db.request_contribution_work(job, _state.instance_label)
    except Exception:
        logger.exception("contribution_processing: could not queue %s", job)
        return None


def note_signaled(job: str, seq: Optional[int]) -> None:
    if seq is not None:
        _state.signaled[job] = max(_state.signaled.get(job, 0), seq)


def request(job: str, signal_local: Callable[[], None]) -> None:
    """Queue ``job`` and, on the processor, signal its local coalescer now.
    On the event loop the database write runs in a worker thread so an upload
    never blocks the loop on Postgres."""
    processor = is_processor()
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        loop = None
    if loop is None:
        seq = enqueue(job)
        if processor:
            note_signaled(job, seq)
        return
    fut = loop.run_in_executor(None, enqueue, job)
    if processor:
        fut.add_done_callback(
            lambda f: note_signaled(job, f.result()) if not f.cancelled() else None
        )
        signal_local()


def snapshot_seq(job: str) -> Optional[int]:
    """The seq a run covers, read just before it starts."""
    try:
        return db.get_contribution_work_seq(job)
    except Exception:
        logger.exception("contribution_processing: could not read seq of %s", job)
        return None


def mark_handled(job: str, seq: Optional[int]) -> None:
    if seq is None:
        return
    try:
        db.mark_contribution_work_handled(job, seq)
    except Exception:
        logger.exception("contribution_processing: could not mark %s handled", job)


def mark_failed(job: str, error: str) -> None:
    """Keep ``job`` pending and let the next poll signal it again."""
    _state.signaled.pop(job, None)
    try:
        db.mark_contribution_work_handled(job, 0, error=error)
    except Exception:
        logger.exception("contribution_processing: could not record failure of %s", job)


def pending_jobs() -> List[dict]:
    rows = db.list_pending_contribution_work()
    for r in rows:
        for k in ("requested_at", "handled_at"):
            if hasattr(r.get(k), "isoformat"):
                r[k] = r[k].isoformat()
    return rows


# --------------------------------------------------------------------------- #
# Processor work
# --------------------------------------------------------------------------- #
def _signal_rebuild(job: str) -> None:
    if job == JOB_MAP_FEATURES:
        from . import map_features_rebuild
        map_features_rebuild.signal_local()
    elif job.startswith(_AUCTION_JOB_PREFIX):
        from . import auction_rebuild
        auction_rebuild.signal_local(job[len(_AUCTION_JOB_PREFIX):])


def _drain_auction_inbox() -> List[str]:
    """Store every waiting auction upload. Returns the datasets that changed.
    Raises :class:`PartialDrainError` (carrying the datasets that did change)
    when an upload could not be stored for a retryable reason."""
    from ..routes import contribute_auction_events, contribute_auctions

    datasets: set = set()
    errors: List[str] = []
    for drain in (contribute_auction_events.promote_inbox, contribute_auctions.promote_inbox):
        try:
            datasets.update(drain())
        except PartialDrainError as exc:
            datasets.update(exc.datasets)
            errors.append(str(exc))
        except Exception as exc:  # noqa: BLE001 — the other drain still runs
            errors.append(str(exc))
    if errors:
        raise PartialDrainError("; ".join(errors), sorted(datasets))
    return sorted(datasets)


async def _run_auction_inbox(seq: Optional[int]) -> None:
    from . import auction_rebuild
    try:
        datasets = await asyncio.to_thread(_drain_auction_inbox)
    except Exception as exc:  # noqa: BLE001 — retried on the next poll
        logger.warning("contribution_processing: auction inbox drain failed: %s", exc)
        for dataset in getattr(exc, "datasets", []):
            auction_rebuild.request_rebuild(dataset)
        await asyncio.to_thread(mark_failed, JOB_AUCTION_INBOX, str(exc))
        return
    for dataset in datasets:
        auction_rebuild.request_rebuild(dataset)
    if seq is not None:
        await asyncio.to_thread(mark_handled, JOB_AUCTION_INBOX, seq)


def _inbox_has_objects(prefix: str) -> bool:
    from . import contribution_inbox
    return bool(contribution_inbox.list_objects(prefix))


async def _sweep_inboxes() -> None:
    """Safety net for uploads whose queue row was lost (database down at upload)."""
    from . import contribution_inbox
    try:
        if await asyncio.to_thread(_inbox_has_objects, contribution_inbox.auction_prefix()):
            await _run_auction_inbox(None)
        if await asyncio.to_thread(_inbox_has_objects, contribution_inbox.map_features_prefix()):
            _signal_rebuild(JOB_MAP_FEATURES)
    except Exception:
        logger.exception("contribution_processing: inbox sweep failed")


async def _tick() -> None:
    try:
        rows = await asyncio.to_thread(db.list_pending_contribution_work)
    except Exception:
        logger.exception("contribution_processing: could not read the work queue")
        rows = []
    for row in rows:
        job = row["job"]
        seq = int(row["requested_seq"])
        if job == JOB_AUCTION_INBOX:
            await _run_auction_inbox(seq)
        elif job == JOB_MAP_FEATURES or job.startswith(_AUCTION_JOB_PREFIX):
            if _state.signaled.get(job, 0) >= seq:
                continue
            _state.signaled[job] = seq
            _signal_rebuild(job)
        else:
            logger.warning("contribution_processing: unknown job %r ignored", job)
    if time.monotonic() - _state.last_sweep >= settings.CONTRIBUTION_INBOX_SWEEP_SECONDS:
        _state.last_sweep = time.monotonic()
        await _sweep_inboxes()


# --------------------------------------------------------------------------- #
# Background loops
# --------------------------------------------------------------------------- #
async def _wait(seconds: float) -> bool:
    """Sleep up to ``seconds``; True when stop was requested."""
    assert _state.stop_event is not None
    try:
        await asyncio.wait_for(_state.stop_event.wait(), timeout=seconds)
    except asyncio.TimeoutError:
        pass
    return _state.stop_event.is_set()


async def _refresh_lease() -> None:
    try:
        held = await asyncio.to_thread(
            db.acquire_or_refresh_instance_leader,
            _state.token,
            _state.instance_label,
            db.INSTANCE_LEADER_TTL_SECONDS,
            db.CONTRIBUTION_PROCESSOR_LEASE_ID,
        )
    except Exception:
        logger.exception("contribution_processing: lease refresh failed")
        return
    if held and not _state.is_processor:
        logger.info(
            "contribution_processing: instance %s is now the contribution processor",
            _state.instance_label,
        )
        # Re-signal everything still pending and sweep the inboxes right away.
        _state.signaled.clear()
        _state.last_sweep = 0.0
    elif not held and _state.is_processor:
        logger.warning(
            "contribution_processing: instance %s lost the processor lease",
            _state.instance_label,
        )
    _state.is_processor = held


async def _lease_loop() -> None:
    while True:
        await _refresh_lease()
        if await _wait(_LEASE_REFRESH_SECONDS):
            return


async def _poll_loop() -> None:
    # Give the first lease refresh a moment so the first tick sees it.
    if await _wait(2):
        return
    while True:
        if is_processor():
            try:
                await _tick()
            except Exception:
                logger.exception("contribution_processing: poll tick failed")
        if await _wait(settings.CONTRIBUTION_POLL_SECONDS):
            return


def start() -> None:
    """Start the lease + poll loops (only on eligible instances). Idempotent."""
    if _state.started:
        return
    from .leader_election import _resolve_instance_label

    _state.instance_label = _resolve_instance_label()
    _state.token = secrets.token_hex(16)
    _state.started = True
    if not is_eligible():
        logger.info(
            "contribution_processing: PROCESS_CONTRIBUTIONS off — instance %s only "
            "stores uploads and queues them for the processor",
            _state.instance_label,
        )
        return
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        logger.warning("contribution_processing: start() called outside a running loop")
        _state.started = False
        return
    _state.stop_event = asyncio.Event()
    _state.tasks = [
        loop.create_task(_lease_loop(), name="contribution_processor_lease"),
        loop.create_task(_poll_loop(), name="contribution_processor_poll"),
    ]
    logger.info(
        "contribution_processing: instance %s is eligible to process contributions",
        _state.instance_label,
    )


async def stop() -> None:
    if not _state.started:
        return
    if _state.stop_event is not None:
        _state.stop_event.set()
    for task in _state.tasks:
        try:
            await asyncio.wait_for(task, timeout=5.0)
        except (asyncio.TimeoutError, asyncio.CancelledError, Exception):
            task.cancel()
    if _state.is_processor:
        try:
            await asyncio.to_thread(
                db.release_instance_leader, _state.token, db.CONTRIBUTION_PROCESSOR_LEASE_ID
            )
        except Exception:
            logger.exception("contribution_processing: failed to release the lease")
    _state.is_processor = False
    _state.tasks = []
    _state.stop_event = None
    _state.signaled = {}
    _state.started = False
