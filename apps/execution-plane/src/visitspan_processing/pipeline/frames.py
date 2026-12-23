import math
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

from bson import ObjectId
from pymongo.database import Database

from visitspan_processing.collections import FRAMES
from visitspan_processing.tools import CONVERT_SECONDS, run_tool

_SHOWINFO = re.compile(r"n:\s*(\d+)\s+pts:\s*(-?\d+)\s+pts_time:(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)")


@dataclass(frozen=True)
class SampledFrame:
    sequence: int
    pts: int
    pts_seconds: float
    source_timestamp: datetime
    image_path: str | None


def js_round(value: float) -> int:
    return math.floor(value + 0.5)


def parse_showinfo(stderr: str) -> list[tuple[int, int, float]]:
    frames: list[tuple[int, int, float]] = []
    for match in _SHOWINFO.finditer(stderr):
        sequence = int(match.group(1))
        pts = int(match.group(2))
        pts_seconds = float(match.group(3))
        if not math.isfinite(sequence) or not math.isfinite(pts) or not math.isfinite(pts_seconds):
            raise RuntimeError("Frame is missing a presentation timestamp")
        frames.append((sequence, pts, pts_seconds))
    return frames


def source_timestamp(source_start: datetime, pts_seconds: float) -> datetime:
    start = source_start if source_start.tzinfo else source_start.replace(tzinfo=UTC)
    return start.astimezone(UTC) + timedelta(milliseconds=js_round(pts_seconds * 1000))


# Frame Extractor. Ingestion only. The inference job reads the stored frame index.
def sample_video(
    *,
    input_path: str,
    output_dir: str,
    sampling_fps: float,
    segment_start_seconds: float,
    segment_end_seconds: float,
    source_start: datetime,
    ffmpeg_path: str,
) -> list[SampledFrame]:
    if not math.isfinite(sampling_fps) or not sampling_fps > 0:
        raise RuntimeError("Sampling fps must be a positive number")
    destination = Path(output_dir)
    destination.mkdir(parents=True, exist_ok=True)
    interval = f"{1 / sampling_fps:.6f}"
    filter_graph = (
        f"trim=end={segment_end_seconds},"
        f"select='isnan(prev_selected_t)+gte(t-prev_selected_t,{interval})',showinfo"
    )
    command = [
        ffmpeg_path,
        "-hide_banner",
        "-nostats",
        "-y",
        "-copyts",
        "-start_at_zero",
        "-ss",
        str(segment_start_seconds),
        "-i",
        input_path,
        "-map",
        "0:v:0",
        "-vf",
        filter_graph,
        "-fps_mode",
        "vfr",
        str(destination / "frame_%08d.jpg"),
    ]
    completed = run_tool(command, timeout=CONVERT_SECONDS)
    if completed.returncode != 0:
        detail = (completed.stderr or completed.stdout or "unknown tool failure")[-800:]
        raise RuntimeError(f"{ffmpeg_path} failed: {detail}")
    parsed = parse_showinfo(completed.stderr)
    if not parsed:
        raise RuntimeError("No frames sampled")
    images = [f"frame_{index:08d}.jpg" for index in range(1, len(parsed) + 1)]
    images = [name for name in images if (destination / name).is_file()]
    if len(images) != len(parsed):
        raise RuntimeError(
            f"Sampled frame count {len(parsed)} does not match image count {len(images)}"
        )
    frames: list[SampledFrame] = []
    for (sequence, pts, pts_seconds), image in zip(parsed, images, strict=True):
        frames.append(
            SampledFrame(
                sequence=sequence,
                pts=pts,
                pts_seconds=pts_seconds,
                source_timestamp=source_timestamp(source_start, pts_seconds),
                image_path=str(destination / image),
            )
        )
    return frames


def insert_frame_index(db: Database, frames: list[dict]) -> None:
    if not frames:
        return
    db[FRAMES].insert_many(frames)


def list_frame_index(db: Database, processing_job_id: ObjectId) -> list[dict]:
    return list(db[FRAMES].find({"processingJobId": processing_job_id}).sort("sequence", 1))
