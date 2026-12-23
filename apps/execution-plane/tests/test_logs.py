import json
import logging

from bson import ObjectId

from visitspan_processing.logs import JsonLines, job_fields


def test_a_log_line_is_json_and_names_the_job_and_the_request() -> None:
    job = {"_id": ObjectId(), "kind": "direction-count", "requestId": "request-1"}
    record = logging.LogRecord("visitspan", logging.ERROR, "", 0, "video job failed", None, None)
    record.__dict__.update(job_fields(job, error='line one\n"line two"'))
    text = JsonLines().format(record)
    assert "\n" not in text
    line = json.loads(text)
    assert line["level"] == "error"
    assert line["msg"] == "video job failed"
    assert line["jobId"] == str(job["_id"])
    assert line["requestId"] == "request-1"
    assert line["error"] == 'line one\n"line two"'
