import math
from datetime import UTC, datetime
from typing import Any

from bson import ObjectId
from pymongo.database import Database

from visitspan_processing.collections import JOBS, VISITS


def correlate_visits(events: list[dict[str, Any]], max_open_seconds: float) -> list[dict[str, Any]]:
    """Visit Correlation. Match an entrance to an exit. Do not invent a missing time."""
    by_location: dict[str, list[dict[str, Any]]] = {}
    for event in events:
        by_location.setdefault(event["locationId"], []).append(event)
    drafts: list[dict[str, Any]] = []
    for location_id, location_events in by_location.items():
        drafts.extend(_correlate_location(location_id, location_events, max_open_seconds))
    return drafts


def insert_visits(db: Database, visits: list[dict]) -> None:
    if not visits:
        return
    db[VISITS].insert_many(visits)


def list_active_visits(
    db: Database, organization_id: ObjectId, location_id: ObjectId
) -> list[dict[str, Any]]:
    jobs = list(
        db[JOBS].find(
            {
                "organizationId": organization_id,
                "locationId": location_id,
                "active": True,
                "status": "completed",
            }
        )
    )
    job_ids = [job["_id"] for job in jobs]
    if not job_ids:
        return []
    return list(
        db[VISITS]
        .find(
            {
                "organizationId": organization_id,
                "locationId": location_id,
                "processingJobId": {"$in": job_ids},
            }
        )
        .sort("entryTimestamp", 1)
    )


def _correlate_location(
    location_id: str, events: list[dict[str, Any]], max_open_seconds: float
) -> list[dict[str, Any]]:
    ordered = sorted(events, key=_event_order)
    open_visits: list[dict[str, Any]] = []
    done: list[dict[str, Any]] = []
    for event in ordered:
        if event["eventType"] == "entered":
            open_visits.append(
                {
                    "locationId": location_id,
                    "personId": event["personId"],
                    "linkKey": event.get("linkKey"),
                    "entryEventId": event["id"],
                    "exitEventId": None,
                    "entryTimestamp": event["sourceTimestamp"],
                    "exitTimestamp": None,
                    "durationSeconds": None,
                    "status": "open",
                    "confidence": event["confidence"],
                }
            )
            continue
        candidates = [
            visit
            for visit in open_visits
            if visit["status"] == "open"
            and visit["entryTimestamp"] is not None
            and _person_compatible(visit, event)
            and 0
            <= _gap_seconds(event["sourceTimestamp"], visit["entryTimestamp"])
            <= max_open_seconds
        ]
        if len(candidates) == 1:
            visit = candidates[0]
            visit["exitEventId"] = event["id"]
            visit["exitTimestamp"] = event["sourceTimestamp"]
            visit["durationSeconds"] = _gap_seconds(
                event["sourceTimestamp"], visit["entryTimestamp"]
            )
            visit["status"] = "closed"
            visit["confidence"] = min(
                visit["confidence"] if visit["confidence"] is not None else event["confidence"],
                event["confidence"],
            )
            if visit["personId"] is None:
                visit["personId"] = event["personId"]
            open_visits.pop(open_visits.index(visit))
            done.append(visit)
            continue
        if len(candidates) > 1:
            for visit in candidates:
                visit["status"] = "needs_review"
        done.append(
            {
                "locationId": location_id,
                "personId": event["personId"],
                "linkKey": event.get("linkKey"),
                "entryEventId": None,
                "exitEventId": event["id"],
                "entryTimestamp": None,
                "exitTimestamp": event["sourceTimestamp"],
                "durationSeconds": None,
                "status": "incomplete",
                "confidence": event["confidence"],
            }
        )
    return [*done, *open_visits]


def epoch_ms(value: datetime) -> int:
    utc = value.astimezone(UTC) if value.tzinfo else value.replace(tzinfo=UTC)
    return math.floor(utc.timestamp() * 1000 + 0.5)


def _event_order(event: dict[str, Any]) -> tuple[int, int]:
    kind = 0 if event["eventType"] == "entered" else 1
    return (epoch_ms(event["sourceTimestamp"]), kind)


def _gap_seconds(later: datetime, earlier: datetime) -> float:
    return (epoch_ms(later) - epoch_ms(earlier)) / 1000


def _person_compatible(visit: dict[str, Any], event: dict[str, Any]) -> bool:
    visit_person = visit.get("personId")
    event_person = event.get("personId")
    if visit_person and event_person:
        return visit_person == event_person
    visit_link = visit.get("linkKey")
    event_link = event.get("linkKey")
    if visit_link and event_link:
        return visit_link == event_link
    return False
