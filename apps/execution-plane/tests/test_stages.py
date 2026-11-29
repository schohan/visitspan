from datetime import UTC, datetime, timedelta
from pathlib import Path

import visitspan_processing.worker as worker
from visitspan_processing.pipeline.crossings import detect_crossings
from visitspan_processing.pipeline.frames import js_round, parse_showinfo, source_timestamp
from visitspan_processing.pipeline.tracks import Detection, TrackPath, TrackPoint, associate_tracks
from visitspan_processing.pipeline.visits import correlate_visits


def test_worker_stays_off_the_review_agent() -> None:
    assert "agents" not in Path(worker.__file__).read_text()


def test_reads_presentation_timestamps_instead_of_frame_numbers() -> None:
    line = "n:   4 pts:   9216 pts_time:0.9     duration:   1024 duration_time:0.1"
    sequence, pts, pts_seconds = parse_showinfo(line)[0]
    assert sequence == 4
    assert pts == 9216
    assert pts_seconds == 0.9
    start = datetime(2026, 1, 1, tzinfo=UTC)
    assert source_timestamp(start, pts_seconds).isoformat() == "2026-01-01T00:00:00.900000+00:00"
    assert js_round(0.5) == 1


def test_keeps_one_person_on_one_track_and_ignores_a_line_the_path_misses() -> None:
    start = datetime(2026, 1, 1, tzinfo=UTC)
    tracks = associate_tracks(
        [
            _box(0, 0.1, start),
            _box(0, 0.7, start),
            _box(1, 0.12, start + timedelta(milliseconds=200)),
            _box(1, 0.72, start + timedelta(milliseconds=200)),
        ]
    )
    assert len(tracks) == 2
    assert all(len(track.points) == 2 for track in tracks)

    missed = detect_crossings(
        [
            TrackPath(
                "t1",
                [
                    TrackPoint(0, 0, start, 0.2, 0.1),
                    TrackPoint(1, 1, start + timedelta(seconds=1), 0.8, 0.1),
                ],
            )
        ],
        {"line": {"x1": 0.5, "y1": 0.4, "x2": 0.5, "y2": 0.6}, "entryDirection": "negative"},
    )
    assert missed == []

    crossed = detect_crossings(
        [
            TrackPath(
                "t1",
                [
                    TrackPoint(0, 0, start, 0.2, 0.5),
                    TrackPoint(1, 0.1, start + timedelta(milliseconds=100), 0.5, 0.5),
                    TrackPoint(2, 0.2, start + timedelta(milliseconds=200), 0.8, 0.5),
                    TrackPoint(3, 0.4, start + timedelta(milliseconds=400), 0.85, 0.5),
                    TrackPoint(4, 0.6, start + timedelta(milliseconds=600), 0.2, 0.5),
                ],
            )
        ],
        {"line": {"x1": 0.5, "y1": 0, "x2": 0.5, "y2": 1}, "entryDirection": "negative"},
    )
    assert [crossing["direction"] for crossing in crossed] == ["entry", "exit"]


def test_leaves_duration_empty_when_an_exit_has_no_single_entry() -> None:
    entered = datetime(2026, 1, 1, tzinfo=UTC)
    second = entered + timedelta(minutes=1)
    exited = entered + timedelta(minutes=2)
    ambiguous = correlate_visits(
        [
            _event("a", "entered", entered, "shared"),
            _event("b", "entered", second, "shared"),
            _event("c", "exited", exited, "shared"),
        ],
        3600,
    )
    assert len([visit for visit in ambiguous if visit["status"] == "closed"]) == 0
    assert len([visit for visit in ambiguous if visit["status"] == "needs_review"]) == 2
    incomplete = next(visit for visit in ambiguous if visit["status"] == "incomplete")
    assert incomplete["entryTimestamp"] is None
    assert incomplete["durationSeconds"] is None
    assert incomplete["exitTimestamp"] == exited

    open_visits = correlate_visits([_event("a", "entered", entered)], 3600)
    assert open_visits == [
        {
            "locationId": "loc",
            "personId": None,
            "linkKey": None,
            "entryEventId": "a",
            "exitEventId": None,
            "entryTimestamp": entered,
            "exitTimestamp": None,
            "durationSeconds": None,
            "status": "open",
            "confidence": 0.9,
        }
    ]


def _box(sequence: int, x: float, source: datetime) -> Detection:
    return Detection(
        x=x,
        y=0.4,
        width=0.1,
        height=0.2,
        confidence=0.9,
        sequence=sequence,
        pts_seconds=sequence / 5,
        source_timestamp=source,
    )


def _event(event_id: str, event_type: str, source: datetime, link_key: str | None = None) -> dict:
    return {
        "id": event_id,
        "locationId": "loc",
        "personId": None,
        "linkKey": link_key,
        "eventType": event_type,
        "sourceTimestamp": source,
        "confidence": 0.9,
    }
