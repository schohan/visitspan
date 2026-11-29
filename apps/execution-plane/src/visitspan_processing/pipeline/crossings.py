import math
from typing import Any

from pymongo.database import Database

from visitspan_processing.collections import CROSSINGS
from visitspan_processing.pipeline.tracks import TrackPath


def assert_boundary(boundary: dict[str, Any]) -> None:
    line = boundary["line"]
    for value in (line["x1"], line["y1"], line["x2"], line["y2"]):
        if (
            isinstance(value, bool)
            or not isinstance(value, (int, float))
            or not math.isfinite(value)
        ):
            raise RuntimeError("Boundary coordinates must be finite numbers")
    if line["x1"] == line["x2"] and line["y1"] == line["y2"]:
        raise RuntimeError("Boundary line must have length")
    if boundary.get("entryDirection") not in ("positive", "negative"):
        raise RuntimeError("Entry direction must be positive or negative")


def detect_crossings(tracks: list[TrackPath], boundary: dict[str, Any]) -> list[dict[str, Any]]:
    assert_boundary(boundary)
    line = boundary["line"]
    crossings: list[dict[str, Any]] = []
    for track in tracks:
        last_movement: str | None = None
        previous_point = None
        for current in sorted(track.points, key=lambda point: point.sequence):
            if _side(line, current.x, current.y) == 0:
                continue
            if previous_point is not None:
                before = _side(line, previous_point.x, previous_point.y)
                after = _side(line, current.x, current.y)
                movement: str | None = None
                if before < 0 and after > 0:
                    movement = "positive"
                elif before > 0 and after < 0:
                    movement = "negative"
                if movement and movement != last_movement:
                    hit = _segment_intersection(previous_point, current, line)
                    if hit is not None:
                        last_movement = movement
                        crossings.append(
                            {
                                "trackKey": track.track_key,
                                "linkKey": track.link_key or f"track:{track.track_key}",
                                "direction": "entry"
                                if movement == boundary["entryDirection"]
                                else "exit",
                                "confidence": 0.9 if _interior(hit, line) else 0.6,
                                "sourceTimestamp": current.source_timestamp,
                                "line": line,
                            }
                        )
            previous_point = current
    return crossings


def insert_crossings(db: Database, crossings: list[dict]) -> None:
    if not crossings:
        return
    db[CROSSINGS].insert_many(crossings)


def _side(line: dict[str, float], x: float, y: float) -> float:
    return _cross(line["x2"] - line["x1"], line["y2"] - line["y1"], x - line["x1"], y - line["y1"])


def _cross(ax: float, ay: float, bx: float, by: float) -> float:
    return ax * by - ay * bx


def _segment_intersection(start, end, line: dict[str, float]) -> dict[str, float] | None:
    rx = end.x - start.x
    ry = end.y - start.y
    sx = line["x2"] - line["x1"]
    sy = line["y2"] - line["y1"]
    denom = _cross(rx, ry, sx, sy)
    if abs(denom) < 1e-12:
        return None
    qpx = line["x1"] - start.x
    qpy = line["y1"] - start.y
    t = _cross(qpx, qpy, sx, sy) / denom
    u = _cross(qpx, qpy, rx, ry) / denom
    if t < -1e-9 or t > 1 + 1e-9 or u < -1e-9 or u > 1 + 1e-9:
        return None
    return {"x": start.x + t * rx, "y": start.y + t * ry}


def _interior(hit: dict[str, float], line: dict[str, float]) -> bool:
    dx = line["x2"] - line["x1"]
    dy = line["y2"] - line["y1"]
    length_squared = dx * dx + dy * dy
    if length_squared == 0:
        return False
    t = ((hit["x"] - line["x1"]) * dx + (hit["y"] - line["y1"]) * dy) / length_squared
    return 0.05 < t < 0.95
