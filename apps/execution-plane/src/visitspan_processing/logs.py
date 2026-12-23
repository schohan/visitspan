import json
import logging
import sys
from datetime import UTC, datetime
from typing import Any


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
        return json.dumps(line, default=str)


def install() -> None:
    handler = logging.StreamHandler(sys.stderr)
    handler.setFormatter(JsonLines())
    logging.basicConfig(level=logging.INFO, handlers=[handler], force=True)


def job_fields(job: dict[str, Any], **more: Any) -> dict[str, Any]:
    """For `extra=`. The request id finds the web request that queued the job."""
    fields = {
        "jobId": job["_id"],
        "kind": job.get("kind"),
        "videoFileId": job.get("videoFileId"),
        "requestId": job.get("requestId"),
        **more,
    }
    return {"fields": {key: value for key, value in fields.items() if value is not None}}
