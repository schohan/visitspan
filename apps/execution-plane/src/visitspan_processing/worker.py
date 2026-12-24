import logging
import sys
from pathlib import Path
from typing import Any

from bson import ObjectId
from bson.errors import InvalidId
from pymongo.database import Database

from visitspan_processing import shutdown
from visitspan_processing.config import get_settings
from visitspan_processing.db import close_mongo, get_db
from visitspan_processing.heartbeat import Heartbeat
from visitspan_processing.jobs import LeaseLost, claim_next_job, fail_abandoned_jobs
from visitspan_processing.logs import install as install_logs
from visitspan_processing.logs import job_fields
from visitspan_processing.pipeline.run import clear_derived, run_processing_job
from visitspan_processing.providers.base import PersonDetector
from visitspan_processing.providers.scripted import detector_from_env
from visitspan_processing.shutdown import WorkerStopped

logger = logging.getLogger("visitspan_processing")


def process_available_jobs(
    db: Database,
    detector: PersonDetector,
    *,
    artifact_root: Path | None = None,
    ffmpeg_path: str | None = None,
) -> int:
    count = 0
    while True:
        job = claim_next_job(db)
        if job is None:
            return count
        run_processing_job(
            db,
            job["_id"],
            detector,
            artifact_root=artifact_root,
            ffmpeg_path=ffmpeg_path,
            claimed=job,
        )
        count += 1


def main() -> None:
    install_logs()
    settings = get_settings()
    settings.require_safe()
    install_logs(settings.log_root())
    detector = detector_from_env(settings.video_detector)
    db = get_db()
    try:
        finished = 0
        scoped = bool(settings.worker_video_file_id.strip())
        # A run for one task is not the worker that other recordings wait for.
        heartbeat = None if scoped or settings.worker_once else Heartbeat(db)
        while not shutdown.requested.is_set():
            if heartbeat:
                heartbeat.beat()
            for abandoned in fail_abandoned_jobs(db):
                clear_derived(db, abandoned, keep_diagnostics=True)
                logger.error("video job abandoned", extra=job_fields(abandoned))
            job = claim_next_job(db, _claim_filter(settings, detector is None))
            if job is None:
                if settings.worker_once or scoped:
                    logger.info("worker finished", extra={"fields": {"jobs": finished}})
                    return
                shutdown.requested.wait(max(settings.worker_poll_seconds, 0.1))
                continue
            try:
                run_processing_job(
                    db,
                    job["_id"],
                    detector,
                    artifact_root=settings.artifact_root(),
                    ffmpeg_path=settings.ffmpeg_path,
                    claimed=job,
                )
            except (LeaseLost, WorkerStopped):
                continue  # Already logged, and not this worker's job any more.
            except Exception:
                logger.exception("could not process", extra=job_fields(job))
            finished += 1
            if settings.worker_once and not scoped:
                logger.info("worker finished", extra={"fields": {"jobs": finished}})
                return
    finally:
        close_mongo()


def _claim_filter(settings, require_snapshot: bool) -> dict[str, Any] | None:
    extra: dict[str, Any] = {}
    if require_snapshot:
        extra["$or"] = [{"snapshot.detection": {"$exists": True}}, {"kind": "direction-count"}]
        if settings.worker_once and not settings.worker_video_file_id.strip():
            extra = {"kind": "direction-count"}
    video_id = settings.worker_video_file_id.strip()
    if video_id:
        try:
            extra["videoFileId"] = ObjectId(video_id)
        except InvalidId:
            logger.error("WORKER_VIDEO_FILE_ID is invalid")
            raise SystemExit(1) from None
    return extra or None


if __name__ == "__main__":
    shutdown.install()
    try:
        main()
    except Exception:
        logger.exception("worker failed")
        sys.exit(1)
