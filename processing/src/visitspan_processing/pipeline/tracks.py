import re
from dataclasses import dataclass
from datetime import datetime

from pymongo.database import Database

from visitspan_processing.collections import TRACKS
from visitspan_processing.providers.base import DetectorBox


@dataclass(frozen=True)
class Detection:
    x: float
    y: float
    width: float
    height: float
    confidence: float
    sequence: int
    pts_seconds: float
    source_timestamp: datetime
    link_key: str | None = None
    frame_index: int | None = None


@dataclass(frozen=True)
class TrackPoint:
    sequence: int
    pts_seconds: float
    source_timestamp: datetime
    x: float
    y: float
    height: float | None = None
    detection_index: int | None = None
    width: float | None = None


@dataclass
class TrackPath:
    track_key: str
    points: list[TrackPoint]
    link_key: str | None = None


@dataclass
class _ActiveTrack:
    track_key: str
    points: list[TrackPoint]
    last_box: DetectorBox
    link_key: str | None = None


def associate_tracks(
    detections: list[Detection],
    *,
    iou_threshold: float = 0.3,
    max_missed: int = 5,
    predict_motion: bool = False,
) -> list[TrackPath]:
    groups: dict[int, list[Detection]] = {}
    for detection in detections:
        groups.setdefault(detection.sequence, []).append(detection)
    active: list[_ActiveTrack] = []
    finished: list[TrackPath] = []
    next_id = 1
    for sequence in sorted(groups):
        frame = groups[sequence]
        survivors = []
        for track in active:
            if sequence - track.points[-1].sequence - 1 > max_missed:
                finished.append(TrackPath(track.track_key, track.points, track.link_key))
            else:
                survivors.append(track)
        active = survivors
        existing_count = len(active)
        pairs: list[tuple[float, int, int]] = []
        for detection_index, detection in enumerate(frame):
            for track_index in range(existing_count):
                track = active[track_index]
                score = _iou(track.last_box, detection)
                if predict_motion:
                    forecast = _forecast_box(track, detection.pts_seconds)
                    score = max(score, _iou(forecast, detection))
                if score >= iou_threshold:
                    pairs.append((score, track_index, detection_index))
        pairs.sort(key=lambda pair: pair[0], reverse=True)
        used_tracks: set[int] = set()
        used_detections: set[int] = set()
        for _score, track_index, detection_index in pairs:
            if track_index in used_tracks or detection_index in used_detections:
                continue
            detection = frame[detection_index]
            track = active[track_index]
            used_tracks.add(track_index)
            used_detections.add(detection_index)
            track.points.append(_center_of(detection))
            if track.link_key is None and detection.link_key:
                track.link_key = detection.link_key
            track.last_box = DetectorBox(
                detection.x, detection.y, detection.width, detection.height, detection.confidence
            )
        for index, detection in enumerate(frame):
            if index in used_detections:
                continue
            active.append(
                _ActiveTrack(
                    track_key=f"t{next_id}",
                    points=[_center_of(detection)],
                    link_key=detection.link_key,
                    last_box=DetectorBox(
                        detection.x,
                        detection.y,
                        detection.width,
                        detection.height,
                        detection.confidence,
                    ),
                )
            )
            next_id += 1
    for track in active:
        finished.append(TrackPath(track.track_key, track.points, track.link_key))
    return sorted(finished, key=lambda path: _natural_key(path.track_key))


def insert_tracks(db: Database, tracks: list[dict]) -> None:
    if not tracks:
        return
    db[TRACKS].insert_many(tracks)


def _center_of(detection: Detection) -> TrackPoint:
    return TrackPoint(
        sequence=detection.sequence,
        pts_seconds=detection.pts_seconds,
        source_timestamp=detection.source_timestamp,
        x=detection.x + detection.width / 2,
        y=detection.y + detection.height / 2,
        height=detection.height,
        detection_index=detection.frame_index,
        width=detection.width,
    )


def _forecast_box(track: _ActiveTrack, time: float) -> DetectorBox:
    box = track.last_box
    if len(track.points) < 2:
        return box
    previous, last = track.points[-2:]
    elapsed = last.pts_seconds - previous.pts_seconds
    gap = time - last.pts_seconds
    if elapsed <= 0 or not 0 < gap <= 0.5:
        return box
    steps = min(gap / elapsed, 3)
    dx = min(box.width, max(-box.width, (last.x - previous.x) * steps))
    dy = min(box.height, max(-box.height, (last.y - previous.y) * steps))
    return DetectorBox(box.x + dx, box.y + dy, box.width, box.height, box.confidence)


def _iou(left: DetectorBox, right: DetectorBox | Detection) -> float:
    x1 = max(left.x, right.x)
    y1 = max(left.y, right.y)
    x2 = min(left.x + left.width, right.x + right.width)
    y2 = min(left.y + left.height, right.y + right.height)
    width = x2 - x1
    height = y2 - y1
    if width <= 0 or height <= 0:
        return 0
    intersection = width * height
    union = left.width * left.height + right.width * right.height - intersection
    if union <= 0:
        return 0
    return intersection / union


def _natural_key(value: str) -> list[str | int]:
    return [int(part) if part.isdigit() else part for part in re.findall(r"\d+|\D+", value)]
