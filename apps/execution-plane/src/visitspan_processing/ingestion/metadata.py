import json
import subprocess
from datetime import UTC, datetime
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Any

from visitspan_processing.config import resolve_local_path

SUPPORTED_CODECS = {"h264", "hevc", "h265"}


def probe_video(file_path: str, ffprobe_path: str) -> dict[str, Any]:
    completed = subprocess.run(
        [
            ffprobe_path,
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            file_path,
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if completed.returncode != 0:
        detail = (completed.stderr or completed.stdout or "ffprobe failed")[-800:]
        raise RuntimeError(detail)
    payload = json.loads(completed.stdout or "{}")
    streams = payload.get("streams") or []
    video = next((stream for stream in streams if stream.get("codec_type") == "video"), None)
    if not isinstance(video, dict):
        raise RuntimeError("Video stream is missing")
    fmt = payload.get("format") if isinstance(payload.get("format"), dict) else {}
    tags = fmt.get("tags") if isinstance(fmt.get("tags"), dict) else {}
    stream_tags = video.get("tags") if isinstance(video.get("tags"), dict) else {}
    duration = _number(fmt.get("duration"))
    if duration is None:
        duration = _number(video.get("duration"))
    return {
        "codec": video.get("codec_name") or None,
        "width": _number(video.get("width")),
        "height": _number(video.get("height")),
        "durationSeconds": duration,
        "frameRate": _rate(video.get("avg_frame_rate")),
        "creationTime": _date(tags.get("creation_time") or stream_tags.get("creation_time")),
        "rotation": _rotation(video, stream_tags),
    }


def needs_normalization(probe: dict[str, Any]) -> bool:
    codec = str(probe.get("codec") or "").lower()
    rotation = int(probe.get("rotation") or 0)
    if codec not in SUPPORTED_CODECS:
        return True
    if rotation % 360 != 0:
        return True
    return probe.get("creationTime") is None


def normalized_path(input_path: str) -> str:
    path = Path(input_path)
    return str(path.with_name(f"{path.stem}.normalized.mp4"))


def normalize_video(
    *,
    input_path: str,
    output_path: str,
    source_start: datetime,
    ffmpeg_path: str,
    ffprobe_path: str,
) -> dict[str, Any]:
    probed = probe_video(input_path, ffprobe_path)
    codec = str(probed.get("codec") or "").lower()
    if (
        not needs_normalization(probed)
        and codec == "h264"
        and Path(input_path).suffix.lower() == ".mp4"
    ):
        return {"outputPath": input_path, "normalized": False, "probe": probed}
    creation = probed.get("creationTime") or source_start
    if creation.tzinfo is None:
        creation = creation.replace(tzinfo=UTC)
    stamp = creation.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    rotate = int(probed.get("rotation") or 0) % 360 != 0
    copy = codec == "h264" and not rotate
    args = [
        ffmpeg_path,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        input_path,
        "-map",
        "0:v:0",
    ]
    if copy:
        args.extend(["-c", "copy"])
    else:
        args.extend(["-c:v", "libx264", "-pix_fmt", "yuv420p", "-an"])
    with NamedTemporaryFile(suffix=".mp4", dir=Path(output_path).parent, delete=False) as temp:
        temporary_path = Path(temp.name)
    try:
        args.extend(
            ["-metadata", f"creation_time={stamp}", "-movflags", "+faststart", str(temporary_path)]
        )
        completed = subprocess.run(args, capture_output=True, text=True, check=False)
        if completed.returncode != 0:
            detail = (completed.stderr or completed.stdout or "ffmpeg failed")[-800:]
            raise RuntimeError(detail)
        checked = probe_video(str(temporary_path), ffprobe_path)
        temporary_path.replace(output_path)
        return {"outputPath": output_path, "normalized": True, "probe": checked}
    finally:
        temporary_path.unlink(missing_ok=True)


def playback_path(video: dict[str, Any]) -> str:
    return str(resolve_local_path(video.get("normalizedKey") or video["storageKey"]))


def _number(value: Any) -> float | None:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    if parsed != parsed:
        return None
    return parsed


def _rate(value: Any) -> float | None:
    if not isinstance(value, str) or "/" not in value:
        return _number(value)
    numerator, denominator = value.split("/", 1)
    num = _number(numerator)
    den = _number(denominator)
    if num is None or den in (None, 0):
        return None
    return num / den


def _date(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def _rotation(video: dict[str, Any], tags: dict[str, Any]) -> int | None:
    tagged = _number(tags.get("rotate"))
    if tagged is not None:
        return int(tagged)
    for item in video.get("side_data_list") or []:
        if isinstance(item, dict) and item.get("rotation") is not None:
            rotation = _number(item.get("rotation"))
            if rotation is not None:
                return int(rotation)
    return None
