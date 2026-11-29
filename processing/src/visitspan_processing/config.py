from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

_REPO_ROOT = Path(__file__).resolve().parents[3]
_ENV_FILE = _REPO_ROOT / ".env"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(_ENV_FILE) if _ENV_FILE.is_file() else None,
        extra="ignore",
    )

    mongodb_uri: str = ""
    mongodb_db: str = "visitspan"
    mongodb_pool_size: int = 10
    video_artifact_dir: str = ""
    processing_service_token: str = ""
    video_detector: str = ""
    video_count_model: Path = _REPO_ROOT / "data" / "models" / "yolox.onnx"
    video_storage_dir: str = ""
    worker_once: bool = False
    worker_poll_seconds: float = 2
    worker_video_file_id: str = ""
    ffmpeg_path: str = "ffmpeg"
    ffprobe_path: str = "ffprobe"

    def artifact_root(self) -> Path:
        if self.video_artifact_dir.strip():
            return Path(self.video_artifact_dir)
        return Path.cwd() / "data" / "video-artifacts"


@lru_cache
def get_settings() -> Settings:
    return Settings()
