from datetime import UTC, datetime

from bson import ObjectId

from visitspan_processing.agents.review import get_job, list_review_visits, propose_correction
from visitspan_processing.collections import EVENTS, PROPOSALS, VISITS
from visitspan_processing.jobs import activate_processing_job


def test_proposal_leaves_visits_and_events_unchanged(db) -> None:
    organization_id = ObjectId()
    location_id = ObjectId()
    job_id = ObjectId()
    visit_id = ObjectId()
    event_id = ObjectId()
    db["processingJobs"].insert_one(
        {
            "_id": job_id,
            "organizationId": organization_id,
            "locationId": location_id,
            "status": "completed",
            "active": True,
        }
    )
    db[VISITS].insert_one(
        {
            "_id": visit_id,
            "organizationId": organization_id,
            "locationId": location_id,
            "processingJobId": job_id,
            "personId": None,
            "status": "needs_review",
            "entryTimestamp": datetime(2026, 4, 1, tzinfo=UTC),
            "exitTimestamp": None,
            "durationSeconds": None,
        }
    )
    db[EVENTS].insert_one(
        {
            "_id": event_id,
            "organizationId": organization_id,
            "processingJobId": job_id,
            "personId": None,
            "eventType": "entered",
        }
    )
    before_visit = db[VISITS].find_one({"_id": visit_id})
    before_event = db[EVENTS].find_one({"_id": event_id})

    try:
        propose_correction(
            db, organization_id=organization_id, visit_id=visit_id, note="look again"
        )
    except RuntimeError as error:
        assert str(error) == "Review agent is disabled"
    else:
        raise AssertionError("disabled agent wrote a proposal")
    assert db[PROPOSALS].count_documents({}) == 0

    db["systemConfig"].insert_one(
        {"key": "enableReviewAgent", "value": True, "scope": "org", "scopeId": str(organization_id)}
    )
    proposal = propose_correction(
        db, organization_id=organization_id, visit_id=visit_id, note="look again"
    )
    assert proposal["status"] == "proposed"
    assert proposal["visitId"] == visit_id
    assert db[VISITS].find_one({"_id": visit_id}) == before_visit
    assert db[EVENTS].find_one({"_id": event_id}) == before_event
    assert [item["_id"] for item in list_review_visits(db, organization_id, location_id)] == [
        visit_id
    ]
    assert get_job(db, organization_id, job_id)["_id"] == job_id
    assert get_job(db, ObjectId(), job_id) is None


def test_activate_switches_the_current_job(db) -> None:
    organization_id = ObjectId()
    video_id = ObjectId()
    first = ObjectId()
    second = ObjectId()
    shared = {
        "organizationId": organization_id,
        "videoFileId": video_id,
        "segmentIndex": 0,
        "status": "completed",
    }
    db["processingJobs"].insert_one(
        {**shared, "_id": first, "active": True, "pipelineVersion": "1"}
    )
    db["processingJobs"].insert_one(
        {**shared, "_id": second, "active": False, "pipelineVersion": "2"}
    )
    activate_processing_job(db, organization_id, second)
    assert db["processingJobs"].find_one({"_id": first})["active"] is False
    assert db["processingJobs"].find_one({"_id": second})["active"] is True
