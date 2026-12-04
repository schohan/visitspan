from datetime import UTC, datetime

from visitspan_processing.pipeline.direction import (
    DirectionCounts,
    count_directions,
    direction_decisions,
    door_passages,
)
from visitspan_processing.pipeline.tracks import Detection, TrackPath, TrackPoint, associate_tracks

NOW = datetime(2026, 3, 1, tzinfo=UTC)


def track(key, heights, *, start=2.0, centers=None, x=None, width=None):
    if centers is None:
        centers = [0.82] * len(heights)
    if x is None:
        x = [0.5] * len(heights)
    return TrackPath(
        key,
        [
            TrackPoint(index, start + index / 8, NOW, point_x, center, height, width=width)
            for index, (height, center, point_x) in enumerate(zip(heights, centers, x, strict=True))
        ],
    )


def test_counts_exits_from_the_opening_frame_and_ignores_uncertain_tracks():
    approaching = [0.10, 0.12, 0.15, 0.16, 0.20, 0.21]
    receding = approaching[::-1]
    paths = [
        track("arrival", approaching, start=0),
        track("departure", receding, start=4),
        track("stationary", [0.21] * 6, start=0),
        track("turnaround", [0.1, 0.12, 0.2, 0.2, 0.12, 0.1]),
        track("short", approaching[:3]),
        track("cutoff-arrival", approaching, start=9.1),
        track("opening-departure", receding, start=0),
    ]
    assert count_directions(paths, last_sample=10) == DirectionCounts(1, 2)
    decisions = direction_decisions(paths, last_sample=10)
    assert [
        (passage.track_key, passage.point.pts_seconds)
        for passage in door_passages(paths, decisions)
        if passage.direction == "exit"
    ] == [("opening-departure", 0.0), ("departure", 4.0)]


def test_counts_motion_at_bottom_edge_when_cropping_shrinks_the_box():
    heights = [0.56, 0.48, 0.38, 0.28, 0.18, 0.1]
    centers = [1 - height / 2 for height in heights]
    paths = [
        track("arrival", heights, centers=centers),
        track("departure", heights[::-1], centers=centers[::-1]),
    ]
    assert count_directions(paths, last_sample=10) == DirectionCounts(1, 1)


def test_keeps_a_separate_exit_for_each_of_five_overlapping_departures():
    heights = [0.35, 0.32, 0.28, 0.25, 0.21, 0.18]
    departures = [(0, 0.18), (0, 0.34), (0, 0.50), (1, 0.66), (2, 0.82)]
    detections = [
        Detection(x, 0.82 - height / 2, 0.13, height, 1, sequence, sequence / 8, NOW)
        for start, x in departures
        for sequence, height in enumerate(heights, start=start)
    ]
    tracks = associate_tracks(detections, iou_threshold=0.25, max_missed=8, predict_motion=True)
    decisions = direction_decisions(tracks, last_sample=2)
    passages = door_passages(tracks, decisions)

    assert count_directions(tracks, last_sample=2) == DirectionCounts(left=5)
    assert {passage.track_key for passage in passages} == {track.track_key for track in tracks}
    assert [(passage.direction, passage.point.pts_seconds) for passage in passages] == [
        ("exit", start / 8) for start, _ in departures
    ]


def test_tracking_preserves_height_and_expires_through_empty_frames():
    detections = [
        Detection(0.2, 0.2, 0.2, height, 1, sequence, sequence / 8, NOW)
        for sequence, height in [(0, 0.20), (2, 0.21), (12, 0.20)]
    ]
    paths = associate_tracks(detections, max_missed=8)
    assert [[point.height for point in path.points] for path in paths] == [[0.2, 0.21], [0.2]]


def test_passes_through_either_lower_side_and_ignores_walks_away_from_the_door():
    for xs in ([0.45, 0.39, 0.31, 0.25, 0.16, 0.05], [0.55, 0.61, 0.69, 0.75, 0.84, 0.95]):
        arrival = track("arrival", [0.18] * 6, centers=[0.72] * 6, x=xs, width=0.1)
        departure = track("departure", [0.18] * 6, centers=[0.72] * 6, x=xs[::-1], width=0.1)
        high_side = track("high", [0.18] * 6, centers=[0.3] * 6, x=xs, width=0.1)
        far_growth = track("far", [0.08, 0.09, 0.12, 0.14, 0.17, 0.19], centers=[0.3] * 6)
        paths = [arrival, departure, high_side, far_growth]
        decisions = direction_decisions(paths, last_sample=10)
        assert decisions["arrival"] == "Entered"
        assert decisions["departure"] == "Left"
        assert decisions["high"] == decisions["far"] == "No sustained passage at the door"
        assert [(row.direction, row.point.sequence) for row in door_passages(paths, decisions)] == [
            ("exit", 0),
            ("entry", 5),
        ]


def test_motion_prediction_keeps_a_moving_person_on_one_track_after_two_missing_samples():
    detections = [
        Detection(x, 0.2, 0.20, 0.2, 1, index, index / 8, NOW)
        for index, x in [(0, 0.12), (1, 0.20), (4, 0.42)]
    ]
    paths = associate_tracks(detections, iou_threshold=0.25, predict_motion=True)
    assert len(paths) == 1
    assert [point.sequence for point in paths[0].points] == [0, 1, 4]
