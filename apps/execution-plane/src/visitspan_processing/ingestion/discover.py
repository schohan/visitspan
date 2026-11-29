import re
from datetime import UTC, datetime
from pathlib import Path

VIDEO_EXTENSIONS = {".mp4", ".mov", ".mkv", ".avi", ".ts", ".m4v"}
_SEPARATED = re.compile(
    r"(?:^|[_-])(\d{4})-(\d{2})-(\d{2})[_-](\d{2})-(\d{2})-(\d{2})(?:$|[_-])"
)
_COMPACT_SPLIT = re.compile(
    r"(?:^|[_-])(\d{4})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})(?:$|[_-])"
)
_COMPACT = re.compile(r"(?:^|[_-])(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:$|[_-])")


def recording_is_complete(first_size: int, second_size: int) -> bool:
    return first_size > 0 and first_size == second_size


def source_start_from_nvr_name(filename: str) -> datetime | None:
    stem = Path(filename).stem
    for pattern in (_SEPARATED, _COMPACT_SPLIT, _COMPACT):
        match = pattern.search(stem)
        if match is None:
            continue
        year, month, day, hour, minute, second = (int(part) for part in match.groups())
        try:
            found = datetime(year, month, day, hour, minute, second, tzinfo=UTC)
        except ValueError:
            continue
        if found.month != month:
            continue
        return found
    return None


def discover_recordings(root: Path, sizes: dict[str, tuple[int, int]]) -> list[dict[str, object]]:
    found: list[dict[str, object]] = []
    if not root.is_dir():
        return found
    for path in sorted(item for item in root.rglob("*") if item.is_file()):
        if path.name.startswith(".") or path.suffix.lower() not in VIDEO_EXTENSIONS:
            continue
        first, second = sizes.get(str(path), (path.stat().st_size, path.stat().st_size))
        found.append(
            {
                "path": str(path),
                "name": path.name,
                "size": second,
                "complete": recording_is_complete(first, second),
            }
        )
    return found
