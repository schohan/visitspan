from datetime import datetime

from visitspan_processing.pipeline.tracks import TrackPath, TrackPoint


def segment_windows(
    duration: float, segment_duration: float = 300, overlap: float = 5
) -> list[dict[str, float]]:
    if duration <= segment_duration:
        return [{"index": 0, "start": 0, "end": duration}]
    windows: list[dict[str, float]] = []
    index = 0
    start = 0.0
    while start < duration - 1e-6:
        last = start + segment_duration >= duration - 1e-6
        end = min(duration, start + segment_duration + (0 if last else overlap))
        windows.append({"index": index, "start": start, "end": end})
        index += 1
        start += segment_duration
    return windows


# Event Consolidator. Merge tracks that continue across a segment overlap.
def merge_segment_tracks(
    groups: list[tuple[int, list[TrackPath]]], overlap_seconds: float
) -> list[TrackPath]:
    ordered = sorted(groups, key=lambda item: item[0])
    merged: list[TrackPath] = []
    for _index, tracks in ordered:
        for track in tracks:
            first = track.points[0] if track.points else None
            match = None
            if first is not None:
                for candidate in merged:
                    last = candidate.points[-1] if candidate.points else None
                    if last is not None and _continues(last, first, overlap_seconds):
                        match = candidate
                        break
            if match is None or first is None:
                merged.append(TrackPath(track.track_key, list(track.points), track.link_key))
                continue
            last_time = match.points[-1].source_timestamp
            match.points.extend(
                point for point in track.points if point.source_timestamp > last_time
            )
            if match.link_key is None:
                match.link_key = track.link_key
    return merged


def _continues(last: TrackPoint, first: TrackPoint, overlap_seconds: float) -> bool:
    gap = abs((first.source_timestamp - last.source_timestamp).total_seconds())
    distance = ((first.x - last.x) ** 2 + (first.y - last.y) ** 2) ** 0.5
    return gap <= overlap_seconds + 1 and distance <= 0.2


def point(sequence: int, x: float, y: float, when: datetime) -> TrackPoint:
    return TrackPoint(sequence, sequence / 5, when, x, y)
