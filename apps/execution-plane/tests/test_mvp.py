from datetime import UTC, datetime, timedelta

import pytest

from visitspan_processing.pipeline.bytetrack import associate_bytetrack
from visitspan_processing.pipeline.segments import merge_segment_tracks
from visitspan_processing.pipeline.tracks import Detection, TrackPath, TrackPoint
from visitspan_processing.pipeline.visits import correlate_visits
from visitspan_processing.providers.registry import detector_for


def test_bytetrack_keeps_a_low_score_continuation() -> None:
    start = datetime(2026, 1, 1, tzinfo=UTC)
    first = Detection(0.1, 0.4, 0.2, 0.2, 0.9, 0, 0, start)
    second = Detection(0.12, 0.4, 0.2, 0.2, 0.2, 1, 0.2, start + timedelta(milliseconds=200))
    tracks = associate_bytetrack([first, second], high_threshold=0.5, iou_threshold=0.3)
    assert len(tracks) == 1
    assert len(tracks[0].points) == 2


def test_segment_merge_keeps_one_track() -> None:
    start = datetime(2026, 1, 1, tzinfo=UTC)
    later = start + timedelta(seconds=1)
    first = TrackPath(
        "t1",
        [TrackPoint(0, 0, start, 0.2, 0.5), TrackPoint(1, 0.2, later, 0.4, 0.5)],
        "visitor-1",
    )
    second = TrackPath(
        "t9",
        [
            TrackPoint(2, 0.4, start + timedelta(milliseconds=1200), 0.42, 0.5),
            TrackPoint(3, 0.6, start + timedelta(seconds=2), 0.8, 0.5),
        ],
        "visitor-1",
    )
    merged = merge_segment_tracks([(0, [first]), (1, [second])], 5)
    assert len(merged) == 1
    assert len(merged[0].points) == 4


def test_anonymous_tracks_do_not_collapse() -> None:
    entered = datetime(2026, 1, 1, tzinfo=UTC)
    exited = entered + timedelta(hours=1)
    visits = correlate_visits(
        [
            {
                "id": "a",
                "locationId": "loc",
                "personId": None,
                "linkKey": "track-a",
                "eventType": "entered",
                "sourceTimestamp": entered,
                "confidence": 0.9,
            },
            {
                "id": "b",
                "locationId": "loc",
                "personId": None,
                "linkKey": "track-b",
                "eventType": "exited",
                "sourceTimestamp": exited,
                "confidence": 0.9,
            },
        ],
        8 * 60 * 60,
    )
    assert all(visit["status"] != "closed" for visit in visits)
    assert all(visit["durationSeconds"] is None for visit in visits)


def test_registry_refuses_an_unlicensed_onnx_model() -> None:
    with pytest.raises(RuntimeError, match="commercially usable"):
        detector_for("rtdetr")
