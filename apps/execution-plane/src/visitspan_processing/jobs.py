import logging
import os
import socket
import threading
from datetime import UTC, datetime, timedelta
from typing import Any

from bson import ObjectId
from pymongo import ReturnDocument
from pymongo.database import Database
from pymongo.errors import PyMongoError

from visitspan_processing import shutdown
from visitspan_processing.collections import JOBS
from visitspan_processing.logs import job_fields

logger = logging.getLogger("visitspan_processing")

# A worker that stops renewing loses its job after this long.
LEASE_SECONDS = 120
# How often one job may be started before it counts as failed.
MAX_CLAIMS = 3


def _kind_query(job: dict[str, Any]) -> Any:
    kind = job.get("kind") or "video"
    if kind == "video":
        return {"$in": [kind, None]}
    return kind


def find_processing_job(db: Database, job_id: ObjectId) -> dict[str, Any] | None:
    return db[JOBS].find_one({"_id": job_id})


def _claim(db: Database, query: dict[str, Any]) -> dict[str, Any] | None:
    now = datetime.now(UTC)
    return db[JOBS].find_one_and_update(
        query,
        {
            "$set": {
                "status": "running",
                "startedAt": now,
                "error": None,
                "leaseId": str(ObjectId()),
                "leaseUntil": now + timedelta(seconds=LEASE_SECONDS),
                "worker": f"{socket.gethostname()}:{os.getpid()}",
            },
            "$unset": {"diagnosticsStage": "", "stageTimes": ""},
            "$inc": {"attempt": 1, "claims": 1},
        },
        sort=[("createdAt", 1)],
        return_document=ReturnDocument.AFTER,
    )


def _abandoned(now: datetime) -> dict[str, Any]:
    # A missing lease is a job left running by a version without leases.
    return {"status": "running", "$or": [{"leaseUntil": {"$lt": now}}, {"leaseUntil": None}]}


def claim_next_job(db: Database, extra: dict[str, Any] | None = None) -> dict[str, Any] | None:
    """Take the oldest waiting job, or one whose worker disappeared."""
    ready = {"$or": [{"status": "queued"}, _abandoned(datetime.now(UTC))]}
    tries_left = {"claims": {"$not": {"$gte": MAX_CLAIMS}}}
    return _claim(db, {"$and": [ready, tries_left, extra or {}]})


def claim_job(db: Database, job_id: ObjectId) -> dict[str, Any] | None:
    return _claim(db, {"_id": job_id, "status": {"$in": ["queued", "failed"]}})


def fail_abandoned_jobs(db: Database) -> list[dict[str, Any]]:
    """Fail jobs whose worker disappeared on every allowed try."""
    failed = []
    while True:
        job = db[JOBS].find_one_and_update(
            {**_abandoned(datetime.now(UTC)), "claims": {"$gte": MAX_CLAIMS}},
            _failure(f"Processing stopped unexpectedly {MAX_CLAIMS} times"),
            return_document=ReturnDocument.AFTER,
        )
        if job is None:
            return failed
        failed.append(job)


class LeaseLost(Exception):
    """Another worker holds this job now, so this one must not write results."""


class JobLease:
    """Keeps a claimed job while its work runs, renewing from a background thread."""

    def __init__(self, db: Database, job: dict[str, Any]):
        self._db = db
        self._job = job
        self._done = threading.Event()
        self._lost = threading.Event()
        self._thread = threading.Thread(target=self._keep, daemon=True)

    def __enter__(self) -> "JobLease":
        self._thread.start()
        return self

    def __exit__(self, *_: object) -> None:
        self._done.set()
        self._thread.join(timeout=5)

    def _keep(self) -> None:
        while not self._done.wait(LEASE_SECONDS / 4):
            try:
                self.renew()
            except PyMongoError:
                logger.warning("could not renew lease", extra=job_fields(self._job))

    def renew(self) -> None:
        until = datetime.now(UTC) + timedelta(seconds=LEASE_SECONDS)
        kept = self._db[JOBS].update_one(_held(self._job), {"$set": {"leaseUntil": until}})
        if not kept.matched_count:
            self._lost.set()

    def check(self) -> None:
        """Cheap. Call often during long work."""
        shutdown.check()
        if self._lost.is_set():
            raise LeaseLost(str(self._job["_id"]))

    def still_held(self) -> bool:
        self.renew()
        return not self._lost.is_set()

    def confirm(self) -> None:
        """Ask the database. Call right before writing or deleting results."""
        self.renew()
        self.check()


def _held(job: dict[str, Any]) -> dict[str, Any]:
    return {"_id": job["_id"], "status": "running", "leaseId": job["leaseId"]}


def _failure(error: str) -> dict[str, Any]:
    return {
        "$set": {
            "status": "failed",
            "active": False,
            "error": error,
            "completedAt": datetime.now(UTC),
        },
        "$unset": {"leaseId": "", "leaseUntil": ""},
    }


def complete_job(
    db: Database,
    job: dict[str, Any],
    detector_name: str,
    detector_version: str,
    result: dict[str, int],
) -> None:
    active_count = db[JOBS].count_documents(
        {
            "videoFileId": job["videoFileId"],
            "segmentIndex": job["segmentIndex"],
            "kind": _kind_query(job),
            "active": True,
            "_id": {"$ne": job["_id"]},
        }
    )
    completed = db[JOBS].update_one(
        _held(job),
        {
            "$set": {
                "status": "completed",
                "active": active_count == 0,
                "error": None,
                "detectorName": detector_name,
                "detectorVersion": detector_version,
                "result": result,
                "completedAt": datetime.now(UTC),
            },
            "$unset": {"leaseId": "", "leaseUntil": ""},
        },
    )
    if not completed.matched_count:
        raise LeaseLost(str(job["_id"]))


def fail_job(db: Database, job: dict[str, Any], error: str) -> bool:
    return bool(db[JOBS].update_one(_held(job), _failure(error)).matched_count)


def hand_back_job(db: Database, job: dict[str, Any]) -> bool:
    """Return an unfinished job to the queue. A restart does not use up a try."""
    returned = db[JOBS].update_one(
        _held(job),
        {
            "$set": {"status": "queued", "startedAt": None},
            "$inc": {"claims": -1},
            "$unset": {
                "leaseId": "",
                "leaseUntil": "",
                "diagnosticsStage": "",
                "stageTimes": "",
            },
        },
    )
    return bool(returned.matched_count)


def release_next_stage(db: Database, job: dict[str, Any]) -> None:
    kind = job.get("kind") or "video"
    base = {
        "organizationId": job["organizationId"],
        "videoFileId": job["videoFileId"],
        "pipelineVersion": job["pipelineVersion"],
    }
    if kind == "normalize":
        db[JOBS].update_many(
            {**base, "kind": "extract", "status": "blocked"}, {"$set": {"status": "queued"}}
        )
        return
    if kind == "extract":
        db[JOBS].update_one(
            {**base, "kind": "video", "segmentIndex": job["segmentIndex"], "status": "blocked"},
            {"$set": {"status": "queued"}},
        )
        return
    if kind == "video":
        pending = db[JOBS].count_documents(
            {**base, "segmentIndex": {"$gte": 0}, "status": {"$ne": "completed"}}
        )
        if pending == 0:
            db[JOBS].update_one(
                {**base, "kind": "consolidate", "status": "blocked"},
                {"$set": {"status": "queued"}},
            )
        return
    if kind == "consolidate":
        db[JOBS].update_one(
            {**base, "kind": "correlate", "status": "blocked"}, {"$set": {"status": "queued"}}
        )
        return
    if kind == "correlate":
        db[JOBS].update_one(
            {**base, "kind": "review", "status": "blocked"}, {"$set": {"status": "queued"}}
        )


def activate_processing_job(db: Database, organization_id: ObjectId, job_id: ObjectId) -> None:
    job = db[JOBS].find_one({"_id": job_id, "organizationId": organization_id})
    if job is None:
        raise RuntimeError("Processing job not found")
    if job["status"] != "completed":
        raise RuntimeError("Only a completed job can be activated")
    db[JOBS].update_many(
        {
            "organizationId": organization_id,
            "videoFileId": job["videoFileId"],
            "segmentIndex": job["segmentIndex"],
            "kind": _kind_query(job),
            "_id": {"$ne": job_id},
        },
        {"$set": {"active": False}},
    )
    db[JOBS].update_one({"_id": job_id}, {"$set": {"active": True}})
