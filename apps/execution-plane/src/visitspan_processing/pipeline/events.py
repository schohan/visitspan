from typing import Any

from pymongo.database import Database

from visitspan_processing.collections import EVENTS


def events_from_crossings(crossings: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {
            "trackKey": crossing["trackKey"],
            "linkKey": crossing.get("linkKey") or f"track:{crossing['trackKey']}",
            "eventType": "entered" if crossing["direction"] == "entry" else "exited",
            "sourceTimestamp": crossing["sourceTimestamp"],
            "confidence": crossing["confidence"],
            "personId": None,
            "identityStatus": "unknown",
        }
        for crossing in crossings
    ]


def insert_person_events(db: Database, events: list[dict]) -> None:
    if not events:
        return
    db[EVENTS].insert_many(events)
