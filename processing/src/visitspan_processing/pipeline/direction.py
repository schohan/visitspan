from dataclasses import dataclass
from statistics import median

from visitspan_processing.pipeline.tracks import TrackPath, TrackPoint

MIN_OBSERVATIONS = 6
MIN_GROWTH = 1.35
EDGE_GRACE_SECONDS = 0.6


@dataclass(frozen=True)
class DirectionCounts:
    entered: int = 0
    left: int = 0


@dataclass(frozen=True)
class DoorPassage:
    track_key: str
    direction: str
    point: TrackPoint


def count_directions(
    tracks: list[TrackPath], *, first_sample: float, last_sample: float
) -> DirectionCounts:
    decisions = direction_decisions(tracks, first_sample=first_sample, last_sample=last_sample)
    return summarize_directions(decisions)


def summarize_directions(decisions: dict[str, str]) -> DirectionCounts:
    return DirectionCounts(
        sum(value == "Entered" for value in decisions.values()),
        sum(value == "Left" for value in decisions.values()),
    )


def direction_decisions(
    tracks: list[TrackPath], *, first_sample: float, last_sample: float
) -> dict[str, str]:
    return {track.track_key: _track_direction(track, first_sample, last_sample) for track in tracks}


def door_passages(tracks: list[TrackPath], decisions: dict[str, str]) -> list[DoorPassage]:
    passages = []
    for track in tracks:
        decision = decisions[track.track_key]
        if decision == "Entered":
            passages.append(DoorPassage(track.track_key, "entry", track.points[-1]))
        elif decision == "Left":
            passages.append(DoorPassage(track.track_key, "exit", track.points[0]))
    return sorted(passages, key=lambda passage: passage.point.pts_seconds)


def _track_direction(track: TrackPath, first_sample: float, last_sample: float) -> str:
    points = [point for point in track.points if point.height and point.height > 0]
    if len(points) < MIN_OBSERVATIONS:
        return "Too few observations"
    toward_door = _toward_door(points)
    away_from_door = _toward_door(points[::-1])
    if toward_door and away_from_door:
        return "Conflicting movement"
    if toward_door:
        if last_sample - points[-1].pts_seconds >= EDGE_GRACE_SECONDS:
            return "Entered"
        return "Still visible near clip end"
    if away_from_door:
        if points[0].pts_seconds - first_sample >= EDGE_GRACE_SECONDS:
            return "Left"
        return "Already visible near clip start"
    return "No sustained passage at the door"


def _toward_door(points: list[TrackPoint]) -> bool:
    first, last = points[0], points[-1]
    last_foot = last.y + last.height / 2
    last_left = last.x - (last.width or 0) / 2
    last_right = last.x + (last.width or 0) / 2
    near_bottom = last_foot >= 0.90
    near_corner = last_foot >= 0.72 and (last_left <= 0.10 or last_right >= 0.90)
    if not (near_bottom or near_corner):
        return False

    third = len(points) // 3
    middle = points[third:-third]
    far_size = median(point.height for point in points[:third])
    middle_size = median(point.height for point in middle)
    near_size = median(point.height for point in points[-third:])
    if (
        not _door_crop(first)
        and far_size < middle_size < near_size
        and near_size >= far_size * MIN_GROWTH
    ):
        return True

    # The visible box can shrink as the person crosses the bottom of the frame.
    first_top = first.y - first.height / 2
    middle_top = median(point.y - point.height / 2 for point in middle)
    last_top = last.y - last.height / 2
    if last_foot >= 0.98 and last_top >= 0.75:
        if first_top < middle_top < last_top and last_top - first_top >= 0.18:
            return True

    # When the person passes out through a lower side, use motion into that crop.
    if not near_corner or not 0.18 < first.x < 0.82:
        return False
    middle_x = median(point.x for point in middle)
    return (
        last_left <= 0.02
        and last.x < middle_x < first.x
        and first.x - last.x >= 0.16
        or last_right >= 0.98
        and first.x < middle_x < last.x
        and last.x - first.x >= 0.16
    )


def _door_crop(point: TrackPoint) -> bool:
    foot = point.y + point.height / 2
    if foot >= 0.98 and point.y - point.height / 2 >= 0.75:
        return True
    half_width = (point.width or 0) / 2
    return foot >= 0.72 and (point.x - half_width <= 0.02 or point.x + half_width >= 0.98)
