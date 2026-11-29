from typing import Any


def review_findings(
    visits: list[dict[str, Any]], events: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    findings: list[dict[str, Any]] = []
    for visit in visits:
        if visit.get("status") == "needs_review":
            findings.append(
                {
                    "kind": "uncertain_match",
                    "reason": "More than one open visit could match this exit",
                    "visitId": visit.get("_id"),
                    "eventId": None,
                }
            )
        if visit.get("status") == "incomplete" or (
            visit.get("status") == "open" and visit.get("exitTimestamp") is None
        ):
            findings.append(
                {
                    "kind": "missing_event",
                    "reason": "Entrance or exit is missing",
                    "visitId": visit.get("_id"),
                    "eventId": None,
                }
            )
    for event in events:
        if event.get("identityStatus") in {"ambiguous", "pending_review"}:
            findings.append(
                {
                    "kind": "uncertain_match",
                    "reason": "Identity is uncertain",
                    "visitId": None,
                    "eventId": event.get("_id"),
                }
            )
    return findings
