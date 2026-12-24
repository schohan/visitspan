import fcntl
import json
import logging
import re
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

# About 100 MB in all, as in the web app's log.ts, which reads these files.
MAX_BYTES = 20 * 1024 * 1024
FILES = 5
MAX_TEXT = 4000

# The same rules as log.ts. Change them together.
_SECRET_NAME = re.compile(
    r"password|secret|token|authorization|cookie|credential|api_?key", re.IGNORECASE
)
_SECRETS = [
    # Any full address: camera streams and database addresses hold passwords.
    (re.compile(r"\b[a-z][a-z0-9+.-]*://\S+", re.IGNORECASE), "[address removed]"),
    (re.compile(r"\bBearer\s+\S+", re.IGNORECASE), "Bearer [removed]"),
    (re.compile(r"\bvs_[\w-]{20,}"), "[removed]"),
    (
        re.compile(
            r"\b(\w*(?:password|secret|token|api_?key|signature))([\"']?\s*[=:]\s*)[^\s&,;]+",
            re.IGNORECASE,
        ),
        r"\1\2[removed]",
    ),
]


def without_secrets(value: Any) -> Any:
    if isinstance(value, dict):
        return {
            key: "[removed]" if _SECRET_NAME.search(str(key)) else without_secrets(item)
            for key, item in value.items()
        }
    if isinstance(value, list | tuple):
        return [without_secrets(item) for item in value]
    if value is None or isinstance(value, bool | int | float):
        return value
    text = str(value)
    for pattern, instead in _SECRETS:
        text = pattern.sub(instead, text)
    # The end of a trace names the error, so the start is what goes.
    return f"…{text[-MAX_TEXT:]}" if len(text) > MAX_TEXT else text


class JsonLines(logging.Formatter):
    """One JSON object per line, with the same field names as the web app's log."""

    def format(self, record: logging.LogRecord) -> str:
        line: dict[str, Any] = {
            "level": record.levelname.lower(),
            "time": datetime.fromtimestamp(record.created, UTC).isoformat(timespec="milliseconds"),
            "msg": record.getMessage(),
            **getattr(record, "fields", {}),
        }
        if record.exc_info:
            line["trace"] = self.formatException(record.exc_info)
        return json.dumps(without_secrets(line))


class SharedLogFile(logging.Handler):
    """Keeps recent lines in files. Several workers can share them."""

    def __init__(self, directory: Path, max_bytes: int = MAX_BYTES):
        super().__init__()
        self._path = directory / "worker.log"
        self._max_bytes = max_bytes
        self._failing = False

    def emit(self, record: logging.LogRecord) -> None:
        try:
            self._append((self.format(record) + "\n").encode())
            self._failing = False
        except Exception as error:
            # Said once. A full disk must not stop the worker.
            if not self._failing:
                print(f"log file not written: {error}", file=sys.stderr)
            self._failing = True

    def _append(self, line: bytes) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        # The lock is released when the file closes, even if the worker is killed.
        with self._path.with_name("worker.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            size = self._path.stat().st_size if self._path.exists() else 0
            if size and size + len(line) > self._max_bytes:
                self._rotate()
            with self._path.open("ab") as file:
                file.write(line)

    def _rotate(self) -> None:
        names = [self._path, *(Path(f"{self._path}.{index}") for index in range(1, FILES))]
        for newer, older in reversed(list(zip(names, names[1:], strict=False))):
            if newer.exists():
                newer.replace(older)


def install(directory: Path | None = None) -> None:
    handlers: list[logging.Handler] = [logging.StreamHandler(sys.stderr)]
    if directory:
        handlers.append(SharedLogFile(directory))
    for handler in handlers:
        handler.setFormatter(JsonLines())
    logging.basicConfig(level=logging.INFO, handlers=handlers, force=True)


def job_fields(job: dict[str, Any], **more: Any) -> dict[str, Any]:
    """For `extra=`. The request id finds the web request that queued the job."""
    fields = {
        "jobId": job["_id"],
        "kind": job.get("kind"),
        "videoFileId": job.get("videoFileId"),
        "requestId": job.get("requestId"),
        "organizationId": job.get("organizationId"),
        **more,
    }
    return {"fields": {key: value for key, value in fields.items() if value is not None}}
