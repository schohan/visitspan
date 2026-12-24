from datetime import UTC, datetime, timedelta

from visitspan_processing import shutdown, worker
from visitspan_processing.collections import HEARTBEATS
from visitspan_processing.heartbeat import EVERY_SECONDS, Heartbeat


def test_a_worker_says_it_is_up_twice_a_minute(db, monkeypatch) -> None:
    now = [1000.0]
    monkeypatch.setattr("visitspan_processing.heartbeat.time.monotonic", lambda: now[0])
    heartbeat = Heartbeat(db)
    heartbeat.beat()
    seen = db[HEARTBEATS].find_one({"_id": "worker"})["seenAt"].replace(tzinfo=UTC)
    assert abs(datetime.now(UTC) - seen) < timedelta(seconds=30)
    db[HEARTBEATS].delete_many({})
    heartbeat.beat()
    assert db[HEARTBEATS].count_documents({}) == 0
    now[0] += EVERY_SECONDS
    heartbeat.beat()
    assert db[HEARTBEATS].count_documents({}) == 1


def _run_until_idle(monkeypatch, once: str) -> None:
    """Run the real loop, and ask it to stop the first time it finds no job."""

    def no_job(*_):
        shutdown.requested.set()

    monkeypatch.setenv("WORKER_ONCE", once)
    worker.get_settings.cache_clear()
    monkeypatch.setattr(worker, "claim_next_job", no_job)
    monkeypatch.setattr(worker, "install_logs", lambda *_: None)
    try:
        worker.main()
    finally:
        shutdown.requested.clear()


def test_only_the_worker_that_serves_everyone_counts_as_up(db, monkeypatch) -> None:
    _run_until_idle(monkeypatch, once="1")
    assert worker.get_db()[HEARTBEATS].count_documents({}) == 0
    _run_until_idle(monkeypatch, once="0")
    assert worker.get_db()[HEARTBEATS].count_documents({}) == 1
