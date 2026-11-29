import math
from collections.abc import Callable
from datetime import datetime
from pathlib import Path

from visitspan_processing.pipeline.direction import (
    DirectionCounts,
    direction_decisions,
    summarize_directions,
)
from visitspan_processing.pipeline.frames import source_timestamp
from visitspan_processing.pipeline.tracks import Detection, TrackPath, associate_tracks
from visitspan_processing.providers.opencv_people import OpenCVPeople


def count_recording(
    path: str,
    source_start: datetime,
    sampling_fps: float,
    weights: Path,
    *,
    on_sample: Callable[[int, float, list[Detection]], None] | None = None,
    on_tracking: Callable[[], None] | None = None,
    on_classified: Callable[[list[TrackPath], dict[str, str]], None] | None = None,
) -> tuple[DirectionCounts, int, int]:
    try:
        import cv2
    except ImportError as error:
        raise RuntimeError("Install the processing 'counting' extra to count people") from error

    detector = OpenCVPeople(cv2, weights)
    video = cv2.VideoCapture(path)
    detections: list[Detection] = []
    sample = frame = 0
    last_sample = 0.0
    try:
        fps = video.get(cv2.CAP_PROP_FPS)
        if not video.isOpened() or not math.isfinite(fps) or fps <= 0:
            raise RuntimeError("Could not open the recording or read its frame rate")
        interval = max(1, fps / sampling_fps)
        while video.grab():
            if frame >= round(sample * interval):
                ok, image = video.retrieve()
                if not ok:
                    raise RuntimeError("Could not decode a sampled video frame")
                pts = video.get(cv2.CAP_PROP_POS_MSEC) / 1000
                last_sample = pts if math.isfinite(pts) and pts > last_sample else frame / fps
                timestamp = source_timestamp(source_start, last_sample)
                boxes = [
                    Detection(
                        box.x,
                        box.y,
                        box.width,
                        box.height,
                        box.confidence,
                        sample,
                        last_sample,
                        timestamp,
                        frame_index=index,
                    )
                    for index, box in enumerate(detector.detect(image))
                ]
                detections.extend(boxes)
                if on_sample:
                    on_sample(sample, last_sample, boxes)
                sample += 1
            frame += 1
    finally:
        video.release()
    if not sample:
        raise RuntimeError("No video frames could be decoded")
    if on_tracking:
        on_tracking()
    tracks = associate_tracks(
        detections, iou_threshold=0.25, max_missed=math.ceil(sampling_fps), predict_motion=True
    )
    decisions = direction_decisions(tracks, first_sample=0, last_sample=last_sample)
    if on_classified:
        on_classified(tracks, decisions)
    return summarize_directions(decisions), sample, len(tracks)
