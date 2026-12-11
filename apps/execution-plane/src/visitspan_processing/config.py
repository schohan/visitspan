from functools import lru_cache
from pathlib import Path

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_APP_ROOT = Path(__file__).resolve().parents[2]
_WORKSPACE_ROOT = _APP_ROOT.parent.parent
_IN_WORKSPACE = (
    _APP_ROOT.parent.name == "apps" and (_WORKSPACE_ROOT / "pnpm-workspace.yaml").is_file()
)
_LOCAL_ROOT = _WORKSPACE_ROOT if _IN_WORKSPACE else Path.cwd()
_ENV_FILE = _APP_ROOT / ".env" if (_APP_ROOT / "pyproject.toml").is_file() else Path.cwd() / ".env"


def resolve_local_path(path: str | Path) -> Path:
    return _LOCAL_ROOT / path


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=_ENV_FILE,
        extra="ignore",
    )

    mongodb_uri: str = ""
    mongodb_db: str = "visitspan"
    mongodb_pool_size: int = 10
    video_artifact_dir: str = ""
    processing_service_token: str = ""
    video_detector: str = ""
    video_count_model: Path = _LOCAL_ROOT / "data" / "models" / "yolox.onnx"
    video_storage_dir: str = ""
    worker_once: bool = False
    worker_poll_seconds: float = 2
    worker_video_file_id: str = ""
    ffmpeg_path: str = "ffmpeg"
    ffprobe_path: str = "ffprobe"

    @field_validator("video_count_model")
    @classmethod
    def resolve_model_path(cls, value: Path) -> Path:
        return resolve_local_path(value)

    @field_validator("ffmpeg_path", "ffprobe_path")
    @classmethod
    def resolve_media_tool_path(cls, command: str) -> str:
        return str(resolve_local_path(command)) if "/" in command else command

    def artifact_root(self) -> Path:
        return resolve_local_path(self.video_artifact_dir.strip() or "data/video-artifacts")


@lru_cache
def get_settings() -> Settings:
    return Settings()
