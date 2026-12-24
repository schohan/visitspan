import re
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

    # Empty means development. The images set it to production unless told otherwise.
    visitspan_env: str = ""
    mongodb_uri: str = ""
    mongodb_db: str = "visitspan"
    mongodb_pool_size: int = 10
    video_artifact_dir: str = ""
    processing_service_token: str = ""
    video_detector: str = ""
    video_count_model: Path = _LOCAL_ROOT / "data" / "models" / "yolox.onnx"
    video_storage_dir: str = ""
    log_dir: str = ""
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

    def problems(self) -> list[str]:
        """Every missing or unsafe setting, by name. Never includes a value."""
        found = []
        environment = self.visitspan_env.strip() or "development"
        if environment not in ("development", "staging", "production"):
            found.append("VISITSPAN_ENV must be development, staging or production.")
        if not self.mongodb_uri.strip():
            found.append("MONGODB_URI is required.")
        if environment == "development":
            return found
        if not re.match(r"mongodb(\+srv)?://[^/@]+@", self.mongodb_uri):
            found.append("MONGODB_URI must sign in with a user and password.")
        if environment == "staging" and not self.mongodb_db.endswith("-staging"):
            found.append("MONGODB_DB must end in -staging in staging.")
        if environment != "staging" and re.search(r"-(dev|test|staging)$", self.mongodb_db):
            found.append("MONGODB_DB names another environment's database.")
        if self.video_detector.strip():
            found.append("VIDEO_DETECTOR must be empty. The demo detector invents people.")
        if len(self.processing_service_token) < 32:
            found.append("PROCESSING_SERVICE_TOKEN must be at least 32 characters.")
        for name in ("video_storage_dir", "video_artifact_dir"):
            if not getattr(self, name).strip():
                found.append(f"{name.upper()} is required.")
        return found

    def require_safe(self) -> None:
        problems = self.problems()
        if problems:
            raise SystemExit("Visitspan cannot start:\n- " + "\n- ".join(problems))

    def artifact_root(self) -> Path:
        return resolve_local_path(self.video_artifact_dir.strip() or "data/video-artifacts")

    def log_root(self) -> Path:
        return resolve_local_path(self.log_dir.strip() or "data/logs")


@lru_cache
def get_settings() -> Settings:
    return Settings()
