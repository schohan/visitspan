import signal
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from bson import ObjectId
from pymongo.database import Database

from visitspan_processing import shutdown
from visitspan_processing.collections import CROSSINGS, FILES, JOBS
from visitspan_processing.jobs import (
    MAX_CLAIMS,
    JobLease,
    LeaseLost,
    claim_next_job,
    complete_job,
    fail_abandoned_jobs,
    fail_job,
)
from visitspan_processing.pipeline.direction import DirectionCounts
from visitspan_processing.pipeline.run import run_processing_job
from visitspan_processing.shutdown import WorkerStopped
from visitspan_processing.tools import ToolTimeout, run_tool


@pytest.fixture(autouse=True)
def _running():
    shutdown.requested.clear()
    yield
    shutdown.requested.clear()


def _queued(db: Database, **extra) -> ObjectId:
    job_id = ObjectId()
    db[JOBS].insert_one(
        {
            "_id": job_id,
            "organizationId": ObjectId(),
            "videoFileId": ObjectId(),
            "pipelineVersion": "1",
            "segmentIndex": 0,
            "kind": "direction-count",
            "samplingFps": 8,
            "status": "queued",
            "attempt": 0,
            "createdAt": datetime.now(UTC),
            **extra,
        }
    )
    return job_id


def _expire(db: Database, job_id: ObjectId) -> None:
    past = datetime.now(UTC) - timedelta(seconds=1)
    db[JOBS].update_one({"_id": job_id}, {"$set": {"leaseUntil": past}})


def test_a_running_job_is_claimed_again_only_after_its_lease_ends(db) -> None:
    job_id = _queued(db, stageTimes={"prepare": datetime(2026, 1, 1, tzinfo=UTC)})
    first = claim_next_job(db)
    assert first["_id"] == job_id
    # The times of an earlier try are not this one's.
    assert "stageTimes" not in first
    assert first["worker"]
    assert claim_next_job(db) is None
    _expire(db, job_id)
    second = claim_next_job(db)
    assert second["_id"] == job_id
    assert second["leaseId"] != first["leaseId"]
    assert second["attempt"] == 2


def test_a_job_left_running_before_leases_existed_is_claimed(db) -> None:
    job_id = _queued(db, status="running", attempt=1)
    assert claim_next_job(db)["_id"] == job_id


def test_only_the_lease_holder_can_finish_a_job(db) -> None:
    job_id = _queued(db)
    first = claim_next_job(db)
    _expire(db, job_id)
    second = claim_next_job(db)
    with pytest.raises(LeaseLost):
        complete_job(db, first, "old", "1", {})
    assert fail_job(db, first, "old worker") is False
    assert db[JOBS].find_one({"_id": job_id})["status"] == "running"
    complete_job(db, second, "new", "1", {})
    assert db[JOBS].find_one({"_id": job_id})["detectorName"] == "new"


def test_a_job_that_keeps_crashing_fails(db) -> None:
    job_id = _queued(db)
    for _ in range(MAX_CLAIMS):
        assert claim_next_job(db) is not None
        _expire(db, job_id)
    assert claim_next_job(db) is None
    assert [job["_id"] for job in fail_abandoned_jobs(db)] == [job_id]
    job = db[JOBS].find_one({"_id": job_id})
    assert job["status"] == "failed"
    assert "stopped" in job["error"]


def test_the_lease_is_renewed_while_work_runs(db) -> None:
    _queued(db)
    job = claim_next_job(db)
    _expire(db, job["_id"])
    lease = JobLease(db, job)
    lease.renew()
    lease.check()
    assert claim_next_job(db) is None
    db[JOBS].update_one({"_id": job["_id"]}, {"$set": {"leaseId": "someone-else"}})
    lease.renew()
    with pytest.raises(LeaseLost):
        lease.check()


def _count_job(db: Database, tmp_path: Path) -> dict:
    clip = tmp_path / "clip.mp4"
    clip.write_bytes(b"clip")
    job_id = _queued(db)
    job = db[JOBS].find_one({"_id": job_id})
    db[FILES].insert_one(
        {
            "_id": job["videoFileId"],
            "organizationId": job["organizationId"],
            "cameraId": ObjectId(),
            "checksumSha256": "x",
            "storageKey": str(clip),
            "codec": "h264",
            "normalization": "ready",
            "sourceStart": datetime(2026, 3, 2, tzinfo=UTC),
        }
    )
    return claim_next_job(db)


def test_a_worker_that_lost_its_job_writes_nothing(db, tmp_path, monkeypatch) -> None:
    job = _count_job(db, tmp_path)
    other = {"processingJobId": job["_id"], "trackKey": "theirs", "direction": "entry"}

    def count(*_args, on_sample, on_tracking, on_classified):
        _expire(db, job["_id"])
        claim_next_job(db)
        db[CROSSINGS].insert_one(other)
        on_classified([], {})
        return DirectionCounts(5, 5), 1, 1

    monkeypatch.setattr("visitspan_processing.pipeline.run.count_recording", count)
    with pytest.raises(LeaseLost):
        run_processing_job(db, job["_id"], None, claimed=job)
    stored = db[JOBS].find_one({"_id": job["_id"]})
    assert stored["status"] == "running"
    assert db[CROSSINGS].count_documents({"trackKey": "theirs"}) == 1


def test_shutdown_hands_the_job_back_without_using_an_attempt(db, tmp_path, monkeypatch) -> None:
    job = _count_job(db, tmp_path)

    def count(*_args, on_sample, on_tracking, on_classified):
        signal.raise_signal(signal.SIGTERM)
        on_sample(0, 0.0, [])
        raise AssertionError("the worker should have stopped")

    monkeypatch.setattr("visitspan_processing.pipeline.run.count_recording", count)
    previous = signal.getsignal(signal.SIGTERM)
    shutdown.install()
    try:
        with pytest.raises(WorkerStopped):
            run_processing_job(db, job["_id"], None, claimed=job)
    finally:
        signal.signal(signal.SIGTERM, previous)
        signal.signal(signal.SIGINT, signal.default_int_handler)
    stored = db[JOBS].find_one({"_id": job["_id"]})
    assert stored["status"] == "queued"
    assert stored["claims"] == 0
    assert "leaseId" not in stored


def test_tools_stop_at_their_time_limit_and_at_shutdown() -> None:
    forever = [sys.executable, "-c", "import time; time.sleep(60)"]
    with pytest.raises(ToolTimeout):
        run_tool(forever, timeout=0.3)
    shutdown.requested.set()
    with pytest.raises(WorkerStopped):
        run_tool(forever, timeout=30)
