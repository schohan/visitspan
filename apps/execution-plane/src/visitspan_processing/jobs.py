from datetime import UTC, datetime
from typing import Any

from bson import ObjectId
from pymongo import ReturnDocument
from pymongo.database import Database

from visitspan_processing.collections import JOBS


def _kind_query(job: dict[str, Any]) -> Any:
    kind = job.get("kind") or "video"
    if kind == "video":
        return {"$in": [kind, None]}
    return kind


def find_processing_job(db: Database, job_id: ObjectId) -> dict[str, Any] | None:
    return db[JOBS].find_one({"_id": job_id})


def claim_next_job(db: Database, extra: dict[str, Any] | None = None) -> dict[str, Any] | None:
    now = datetime.now(UTC)
    query: dict[str, Any] = {"status": "queued"}
    if extra:
        query.update(extra)
    return db[JOBS].find_one_and_update(
        query,
        {
            "$set": {"status": "running", "startedAt": now, "error": None},
            "$unset": {"diagnosticsStage": ""},
            "$inc": {"attempt": 1},
        },
        sort=[("createdAt", 1)],
        return_document=ReturnDocument.AFTER,
    )


def mark_job_running(db: Database, job_id: ObjectId) -> None:
    db[JOBS].update_one(
        {"_id": job_id, "status": {"$in": ["queued", "failed"]}},
        {
            "$set": {"status": "running", "startedAt": datetime.now(UTC), "error": None},
            "$inc": {"attempt": 1},
        },
    )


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
    db[JOBS].update_one(
        {"_id": job["_id"]},
        {
            "$set": {
                "status": "completed",
                "active": active_count == 0,
                "error": None,
                "detectorName": detector_name,
                "detectorVersion": detector_version,
                "result": result,
                "completedAt": datetime.now(UTC),
            }
        },
    )


def fail_job(db: Database, job_id: ObjectId, error: str) -> None:
    db[JOBS].update_one(
        {"_id": job_id},
        {
            "$set": {
                "status": "failed",
                "active": False,
                "error": error,
                "completedAt": datetime.now(UTC),
            }
        },
    )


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
