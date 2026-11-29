from datetime import datetime
from typing import Any


def dedupe_events(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    best: dict[tuple[str, str, int], dict[str, Any]] = {}
    for event in events:
        stamp = event["sourceTimestamp"]
        second = int(stamp.timestamp()) if isinstance(stamp, datetime) else 0
        key = (str(event.get("linkKey") or event["trackKey"]), str(event["eventType"]), second)
        current = best.get(key)
        if current is None or float(event["confidence"]) > float(current["confidence"]):
            best[key] = event
    return list(best.values())
