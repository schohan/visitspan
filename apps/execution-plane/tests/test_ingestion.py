from datetime import UTC, datetime

from bson import ObjectId

from visitspan_processing.inference.consolidate import dedupe_events
from visitspan_processing.inference.review_engine import review_findings
from visitspan_processing.ingestion.discover import (
    recording_is_complete,
    source_start_from_nvr_name,
)
from visitspan_processing.ingestion.metadata import needs_normalization


def test_recording_is_complete_only_when_size_is_stable() -> None:
    assert recording_is_complete(0, 0) is False
    assert recording_is_complete(10, 12) is False
    assert recording_is_complete(12, 12) is True


def test_nvr_name_carries_the_source_start() -> None:
    assert source_start_from_nvr_name("ch01_20260301_150045.mp4") == datetime(
        2026, 3, 1, 15, 0, 45, tzinfo=UTC
    )
    assert source_start_from_nvr_name("lobby.mp4") is None


def test_normalization_is_required_for_codec_rotation_or_missing_time() -> None:
    ready = {"codec": "h264", "rotation": 0, "creationTime": datetime(2026, 3, 1, tzinfo=UTC)}
    assert needs_normalization(ready) is False
    assert needs_normalization({**ready, "codec": "mpeg4"}) is True
    assert needs_normalization({**ready, "rotation": 90}) is True
    assert needs_normalization({**ready, "creationTime": None}) is True


def test_duplicate_events_keep_the_higher_confidence() -> None:
    when = datetime(2026, 4, 1, 12, tzinfo=UTC)
    kept = dedupe_events(
        [
            {
                "trackKey": "t1",
                "linkKey": "track:t1",
                "eventType": "entered",
                "sourceTimestamp": when,
                "confidence": 0.4,
            },
            {
                "trackKey": "t1",
                "linkKey": "track:t1",
                "eventType": "entered",
                "sourceTimestamp": when,
                "confidence": 0.9,
            },
        ]
    )
    assert len(kept) == 1
    assert kept[0]["confidence"] == 0.9


def test_review_lists_uncertain_matches_and_missing_events() -> None:
    visit_id = ObjectId()
    event_id = ObjectId()
    findings = review_findings(
        [
            {"_id": visit_id, "status": "needs_review", "exitTimestamp": None},
            {"_id": ObjectId(), "status": "incomplete", "exitTimestamp": None},
        ],
        [{"_id": event_id, "identityStatus": "pending_review"}],
    )
    kinds = [item["kind"] for item in findings]
    assert kinds == ["uncertain_match", "missing_event", "uncertain_match"]
    assert findings[0]["visitId"] == visit_id
    assert findings[2]["eventId"] == event_id
