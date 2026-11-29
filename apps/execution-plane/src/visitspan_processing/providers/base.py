from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class DetectorBox:
    x: float
    y: float
    width: float
    height: float
    confidence: float
    link_key: str | None = None


class AIProvider:
    name: str
    model_version: str

    def initialize(self, config: dict[str, Any]) -> None:
        return None

    def process(self, input_data: Any) -> Any:
        raise NotImplementedError

    def health_check(self) -> bool:
        return True

    def get_metadata(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "model": self.model_version,
            "licenseId": "unspecified",
            "inputs": ["frame"],
            "runtime": "python",
        }


class PersonDetector(AIProvider):
    def detect(self, frame) -> list[DetectorBox]:
        result = self.process(frame)
        return result if isinstance(result, list) else []
