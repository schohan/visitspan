import json
import logging
import os
import subprocess
import sys

from bson import ObjectId

from visitspan_processing.logs import FILES, JsonLines, SharedLogFile, job_fields


def test_a_log_line_is_json_and_names_the_job_and_the_request() -> None:
    job = {
        "_id": ObjectId(),
        "kind": "direction-count",
        "requestId": "request-1",
        "organizationId": ObjectId(),
    }
    record = logging.LogRecord("visitspan", logging.ERROR, "", 0, "video job failed", None, None)
    record.__dict__.update(job_fields(job, error='line one\n"line two"'))
    text = JsonLines().format(record)
    assert "\n" not in text
    line = json.loads(text)
    assert line["level"] == "error"
    assert line["msg"] == "video job failed"
    assert line["jobId"] == str(job["_id"])
    assert line["requestId"] == "request-1"
    assert line["organizationId"] == str(job["organizationId"])
    assert line["error"] == 'line one\n"line two"'


def _record(message: str, **fields) -> logging.LogRecord:
    record = logging.LogRecord("visitspan", logging.ERROR, "", 0, message, None, None)
    record.__dict__.update({"fields": fields})
    return record


def test_a_log_line_never_holds_a_secret() -> None:
    record = _record(
        "Could not open rtsp://viewer:hunter2@10.0.0.4:554/stream1",
        error="mongodb+srv://app:hunter2@db.example refused, Bearer hunter2-abc token=hunter2",
        password="hunter2",
        nested={"accessToken": "hunter2", "list": ["rtsps://10.0.0.4/hunter2"]},
    )
    try:
        raise RuntimeError("ffmpeg failed on rtsp://viewer:hunter2@10.0.0.4/stream1")
    except RuntimeError:
        record.exc_info = sys.exc_info()
    text = JsonLines().format(record)
    assert "hunter2" not in text
    assert "10.0.0.4" not in text
    assert json.loads(text)["msg"] == "Could not open [address removed]"


def test_workers_sharing_the_files_lose_no_line_while_they_rotate(tmp_path) -> None:
    script = """
import logging, sys
from pathlib import Path
from visitspan_processing.logs import JsonLines, SharedLogFile
handler = SharedLogFile(Path(sys.argv[1]), max_bytes=20_000)
handler.setFormatter(JsonLines())
for index in range(200):
    handler.emit(logging.LogRecord("x", 20, "", 0, f"{sys.argv[2]}-{index}", None, None))
"""
    workers = [
        subprocess.Popen([sys.executable, "-c", script, str(tmp_path), name], env=os.environ)
        for name in ("a", "b", "c")
    ]
    assert [worker.wait(timeout=60) for worker in workers] == [0, 0, 0]
    files = sorted(tmp_path.glob("worker.log*"))
    assert 1 < len(files) < FILES
    assert all(file.stat().st_size <= 20_000 for file in files)
    lines = [json.loads(line)["msg"] for file in files for line in file.read_text().splitlines()]
    assert sorted(lines) == sorted(f"{name}-{index}" for name in "abc" for index in range(200))


def test_a_log_file_that_cannot_be_written_is_reported_once(tmp_path, capsys) -> None:
    (tmp_path / "taken").write_text("")
    handler = SharedLogFile(tmp_path / "taken")
    handler.setFormatter(JsonLines())
    handler.emit(_record("one"))
    handler.emit(_record("two"))
    assert capsys.readouterr().err.count("log file not written") == 1
