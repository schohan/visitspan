from datetime import UTC, datetime
from typing import Any

from bson import ObjectId
from pymongo.database import Database

from visitspan_processing.collections import PROPOSALS, VISITS
from visitspan_processing.jobs import find_processing_job
from visitspan_processing.pipeline.visits import list_active_visits

FLAG = "enableReviewAgent"

# Proposal agent. The review pass that lists uncertain matches lives in inference.review_engine
# and does not write proposals or change visits.


def review_agent_enabled(db: Database, organization_id: ObjectId) -> bool:
    organization = db["organizations"].find_one({"_id": organization_id})
    tier = organization.get("plan") if organization else None
    return _resolve_flag(db, FLAG, organization_id, tier) is True


def get_job(db: Database, organization_id: ObjectId, job_id: ObjectId) -> dict[str, Any] | None:
    job = find_processing_job(db, job_id)
    if job is None or job.get("organizationId") != organization_id:
        return None
    return job


def list_review_visits(
    db: Database, organization_id: ObjectId, location_id: ObjectId
) -> list[dict[str, Any]]:
    return [
        visit
        for visit in list_active_visits(db, organization_id, location_id)
        if visit.get("status") == "needs_review"
    ]


def propose_correction(
    db: Database, *, organization_id: ObjectId, visit_id: ObjectId, note: str
) -> dict[str, Any]:
    if not review_agent_enabled(db, organization_id):
        raise RuntimeError("Review agent is disabled")
    visit = db[VISITS].find_one({"_id": visit_id, "organizationId": organization_id})
    if visit is None:
        raise RuntimeError("Visit not found")
    proposal = {
        "_id": ObjectId(),
        "organizationId": organization_id,
        "visitId": visit["_id"],
        "processingJobId": visit["processingJobId"],
        "note": note,
        "status": "proposed",
        "createdAt": datetime.now(UTC),
    }
    db[PROPOSALS].insert_one(proposal)
    return proposal


def _resolve_flag(
    db: Database, key: str, organization_id: ObjectId | None, tier: str | None
) -> Any:
    if organization_id is not None:
        org_flag = db["systemConfig"].find_one(
            {"key": key, "scope": "org", "scopeId": str(organization_id)}
        )
        if org_flag:
            return org_flag["value"]
    if tier:
        tier_flag = db["systemConfig"].find_one({"key": key, "scope": "tier", "scopeId": tier})
        if tier_flag:
            return tier_flag["value"]
    global_flag = db["systemConfig"].find_one({"key": key, "scope": "global", "scopeId": None})
    if global_flag is None:
        return None
    return global_flag.get("value")
