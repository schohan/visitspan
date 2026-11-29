import json
from pathlib import Path
from typing import Any

from visitspan_processing.providers.base import DetectorBox, PersonDetector
from visitspan_processing.providers.scripted import crossing_demo_box, scripted_detector

_REGISTRY = Path(__file__).resolve().parent.parent / "models" / "registry.json"


def registry_rows() -> list[dict[str, Any]]:
    if not _REGISTRY.is_file():
        return []
    payload = json.loads(_REGISTRY.read_text())
    rows = payload.get("providers")
    return rows if isinstance(rows, list) else []


def require_commercial(name: str) -> dict[str, Any]:
    for row in registry_rows():
        if row.get("name") == name:
            if row.get("commercialUse") is not True:
                raise RuntimeError(f"{name} is not marked commercially usable")
            return row
    raise RuntimeError(f"{name} is not in the model registry")


class OnnxPersonDetector(PersonDetector):
    def __init__(self, row: dict[str, Any]) -> None:
        self.name = str(row.get("name"))
        self.model_version = str(row.get("version") or "unspecified")
        self._row = row
        self._session = None

    def initialize(self, config: dict[str, Any]) -> None:
        if self._row.get("commercialUse") is not True:
            raise RuntimeError(f"{self.name} is not marked commercially usable")
        weights = str(self._row.get("weights") or "")
        if not weights or not Path(weights).is_file():
            raise RuntimeError(f"{self.name} weights are not installed")
        import onnxruntime  # type: ignore[import-not-found]

        self._session = onnxruntime.InferenceSession(weights, **config)

    def process(self, input_data) -> list[DetectorBox]:
        if self._session is None:
            self.initialize({})
        raise RuntimeError(f"{self.name} output decoding is model-specific and is not enabled")

    def health_check(self) -> bool:
        weights = str(self._row.get("weights") or "")
        return self._row.get("commercialUse") is True and bool(weights) and Path(weights).is_file()

    def get_metadata(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "model": self._row.get("model"),
            "licenseId": self._row.get("licenseId") or "",
            "inputs": ["frame"],
            "runtime": "onnx",
            "commercialUse": self._row.get("commercialUse") is True,
        }


def detector_for(name: str) -> PersonDetector:
    row = require_commercial(name)
    if name == "opencv-yolox":
        from visitspan_processing.config import get_settings
        from visitspan_processing.providers.opencv_people import OpenCVFrameDetector

        return OpenCVFrameDetector(get_settings().video_count_model)
    if row.get("runtime") == "onnx":
        detector = OnnxPersonDetector(row)
        if not detector.health_check():
            raise RuntimeError(f"{name} weights are not installed")
        return detector
    if name == "scripted-alt":
        return scripted_detector(
            "scripted-alt", "1", lambda frame: [crossing_demo_box(frame.pts_seconds)]
        )
    if name == "scripted-crossing":
        return scripted_detector(
            "scripted-crossing", "1", lambda frame: [crossing_demo_box(frame.pts_seconds)]
        )
    raise RuntimeError(f"{name} has no runtime")


def resolve_job_detector(job: dict[str, Any], fallback: PersonDetector | None) -> PersonDetector:
    snapshot = job.get("snapshot") or {}
    detection = snapshot.get("detection") or {}
    providers = detection.get("providers") or []
    if not providers:
        if fallback is None:
            raise RuntimeError("No detector configured")
        return fallback
    loaded = [detector_for(str(item.get("name"))) for item in providers]
    for provider in loaded:
        if not provider.health_check():
            raise RuntimeError(f"{provider.name} is not healthy")
    strategy = detection.get("strategy") or "single"
    if strategy == "primary_fallback":
        return _Fallback(loaded)
    if strategy == "benchmark":
        return _Benchmark(loaded)
    return loaded[0]


class _Fallback(PersonDetector):
    def __init__(self, providers: list[PersonDetector]) -> None:
        self._providers = providers
        self.name = providers[0].name
        self.model_version = providers[0].model_version

    def process(self, input_data) -> list[DetectorBox]:
        last: Exception | None = None
        for provider in self._providers:
            try:
                return provider.detect(input_data)
            except Exception as error:  # noqa: BLE001
                last = error
                self.name = provider.name
        raise last or RuntimeError("Every detector failed")


class _Benchmark(PersonDetector):
    def __init__(self, providers: list[PersonDetector]) -> None:
        self._providers = providers
        self.name = "+".join(provider.name for provider in providers)
        self.model_version = "+".join(provider.model_version for provider in providers)

    def process(self, input_data) -> list[DetectorBox]:
        boxes: list[DetectorBox] = []
        for provider in self._providers:
            boxes.extend(provider.detect(input_data))
        return _suppress(boxes)


def _suppress(boxes: list[DetectorBox], threshold: float = 0.5) -> list[DetectorBox]:
    ordered = sorted(boxes, key=lambda box: box.confidence, reverse=True)
    kept: list[DetectorBox] = []
    for box in ordered:
        if any(_iou(box, other) >= threshold for other in kept):
            continue
        kept.append(box)
    return kept


def _iou(left: DetectorBox, right: DetectorBox) -> float:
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
    return 0 if union <= 0 else intersection / union
