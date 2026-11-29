from visitspan_processing.pipeline.tracks import Detection, TrackPath, _center_of, _iou


def associate_bytetrack(
    detections: list[Detection],
    *,
    high_threshold: float = 0.5,
    iou_threshold: float = 0.3,
    max_missed: int = 5,
) -> list[TrackPath]:
    groups: dict[int, list[Detection]] = {}
    for detection in detections:
        groups.setdefault(detection.sequence, []).append(detection)
    active: list[dict] = []
    finished: list[TrackPath] = []
    next_id = 1
    for sequence in sorted(groups):
        frame = groups[sequence]
        high = [item for item in frame if item.confidence >= high_threshold]
        low = [item for item in frame if item.confidence < high_threshold]
        used_tracks: set[int] = set()
        used_high: set[int] = set()
        _match(active, high, used_tracks, used_high, iou_threshold)
        used_low: set[int] = set()
        _match(active, low, used_tracks, used_low, iou_threshold)
        for index, detection in enumerate(high):
            if index in used_high:
                continue
            active.append(
                {
                    "track_key": f"t{next_id}",
                    "points": [_center_of(detection)],
                    "last_box": detection,
                    "missed": 0,
                    "link_key": detection.link_key,
                }
            )
            next_id += 1
        survivors = []
        for index, track in enumerate(list(active)):
            if index in used_tracks or track["points"][-1].sequence == sequence:
                survivors.append(track)
                continue
            track["missed"] += 1
            if track["missed"] > max_missed:
                finished.append(TrackPath(track["track_key"], track["points"], track["link_key"]))
            else:
                survivors.append(track)
        active = survivors
    for track in active:
        finished.append(TrackPath(track["track_key"], track["points"], track["link_key"]))
    return finished


def _match(
    active: list[dict],
    frame: list[Detection],
    used_tracks: set[int],
    used_detections: set[int],
    threshold: float,
) -> None:
    pairs: list[tuple[float, int, int]] = []
    for detection_index, detection in enumerate(frame):
        for track_index, track in enumerate(active):
            if track_index in used_tracks:
                continue
            score = _iou(track["last_box"], detection)
            if score >= threshold:
                pairs.append((score, track_index, detection_index))
    pairs.sort(key=lambda pair: pair[0], reverse=True)
    for _score, track_index, detection_index in pairs:
        if track_index in used_tracks or detection_index in used_detections:
            continue
        detection = frame[detection_index]
        track = active[track_index]
        used_tracks.add(track_index)
        used_detections.add(detection_index)
        track["points"].append(_center_of(detection))
        track["last_box"] = detection
        track["missed"] = 0
        if track["link_key"] is None and detection.link_key:
            track["link_key"] = detection.link_key
