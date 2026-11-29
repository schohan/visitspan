import math
from collections.abc import Callable

from visitspan_processing.pipeline.frames import SampledFrame
from visitspan_processing.providers.base import DetectorBox, PersonDetector


def crossing_demo_box(pts_seconds: float) -> DetectorBox:
    center = min(0.85, max(0.15, 0.48 + 0.18 * math.sin((pts_seconds * math.pi) / 1.1)))
    return DetectorBox(x=center - 0.15, y=0.3, width=0.3, height=0.4, confidence=0.99)


class ScriptedDetector(PersonDetector):
    def __init__(
        self, name: str, model_version: str, script: Callable[[SampledFrame], list[DetectorBox]]
    ) -> None:
        self.name = name
        self.model_version = model_version
        self._script = script

    def process(self, input_data: SampledFrame) -> list[DetectorBox]:
        return self._script(input_data)

    def detect(self, frame: SampledFrame) -> list[DetectorBox]:
        return self.process(frame)

    def health_check(self) -> bool:
        return True

    def get_metadata(self) -> dict:
        return {
            "name": self.name,
            "model": self.model_version,
            "licenseId": "internal",
            "inputs": ["frame"],
            "runtime": "python",
            "commercialUse": True,
        }


def scripted_detector(
    name: str, model_version: str, script: Callable[[SampledFrame], list[DetectorBox]]
) -> ScriptedDetector:
    return ScriptedDetector(name, model_version, script)


def detector_from_env(video_detector: str) -> ScriptedDetector | None:
    if video_detector != "scripted-crossing":
        return None
    return scripted_detector(
        "scripted-crossing", "1", lambda frame: [crossing_demo_box(frame.pts_seconds)]
    )
