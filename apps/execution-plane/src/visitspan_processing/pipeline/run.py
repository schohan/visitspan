import logging
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from bson import ObjectId
from pymongo.database import Database

from visitspan_processing.collections import (
    CROSSINGS,
    DIAGNOSTICS,
    EVENTS,
    FILES,
    FINDINGS,
    FRAMES,
    JOBS,
    TRACKS,
    VISITS,
)
from visitspan_processing.config import get_settings, resolve_local_path
from visitspan_processing.inference.consolidate import dedupe_events
from visitspan_processing.inference.review_engine import review_findings
from visitspan_processing.ingestion.metadata import normalize_video, normalized_path, playback_path
from visitspan_processing.jobs import (
    JobLease,
    LeaseLost,
    claim_job,
    complete_job,
    fail_job,
    find_processing_job,
    hand_back_job,
    release_next_stage,
)
from visitspan_processing.logs import job_fields
from visitspan_processing.pipeline.bytetrack import associate_bytetrack
from visitspan_processing.pipeline.count_recording import count_recording
from visitspan_processing.pipeline.crossings import detect_crossings, insert_crossings
from visitspan_processing.pipeline.diagnostics import JobDiagnostics
from visitspan_processing.pipeline.direction import door_passages
from visitspan_processing.pipeline.events import events_from_crossings, insert_person_events
from visitspan_processing.pipeline.frames import (
    SampledFrame,
    insert_frame_index,
    list_frame_index,
    sample_video,
)
from visitspan_processing.pipeline.segments import merge_segment_tracks
from visitspan_processing.pipeline.tracks import (
    Detection,
    TrackPath,
    TrackPoint,
    associate_tracks,
    insert_tracks,
)
from visitspan_processing.pipeline.visits import correlate_visits, insert_visits
from visitspan_processing.providers.base import PersonDetector
from visitspan_processing.providers.opencv_people import OpenCVPeople
from visitspan_processing.providers.registry import resolve_job_detector
from visitspan_processing.shutdown import WorkerStopped

logger = logging.getLogger("visitspan_processing")


def run_processing_job(
    db: Database,
    job_id: ObjectId,
    detector: PersonDetector | None,
    *,
    artifact_root: Path | None = None,
    ffmpeg_path: str | None = None,
    claimed: dict[str, Any] | None = None,
) -> None:
    """Run one job. `claimed` is the job from `claim_next_job`; without it, claim it here."""
    job = claimed or claim_job(db, job_id)
    if job is None:
        existing = find_processing_job(db, job_id)
        if existing is None:
            raise RuntimeError("Processing job not found")
        if existing["status"] == "completed":
            return
        raise RuntimeError("Processing job cannot run")

    with JobLease(db, job) as lease:
        _run_claimed_job(db, job, detector, lease, artifact_root, ffmpeg_path)


def _run_claimed_job(
    db: Database,
    job: dict[str, Any],
    detector: PersonDetector | None,
    lease: JobLease,
    artifact_root: Path | None,
    ffmpeg_path: str | None,
) -> None:
    try:
        lease.confirm()
        clear_derived(db, job)
        kind = job.get("kind") or "video"
        if kind == "direction-count":
            diagnostics = JobDiagnostics(db, job)
            diagnostics.stage("prepare")
            video = _video(db, job)
            if not video.get("normalizedKey") and (
                video.get("normalization") == "needed"
                or video.get("codec") != "h264"
                or Path(video["storageKey"]).suffix.lower() != ".mp4"
            ):
                _prepare_video(db, video, ffmpeg_path)
                video = _video(db, job)
            diagnostics.stage("detect")

            def sample(sequence: int, pts_seconds: float, detections: list[Detection]) -> None:
                lease.check()
                diagnostics.sample(sequence, pts_seconds, detections)

            def track_samples() -> None:
                diagnostics.flush()
                diagnostics.stage("track")

            passage_count = 0

            def classify_tracks(paths: list[TrackPath], decisions: dict[str, str]) -> None:
                nonlocal passage_count
                diagnostics.stage("direction")
                diagnostics.tracks(paths, decisions)
                passages = door_passages(paths, decisions)
                lease.confirm()
                insert_crossings(
                    db,
                    [
                        {
                            **diagnostics.scope,
                            "trackKey": passage.track_key,
                            "direction": passage.direction,
                            "sourceTimestamp": passage.point.source_timestamp,
                        }
                        for passage in passages
                    ],
                )
                passage_count = len(passages)

            counts, frames, tracks = count_recording(
                playback_path(video),
                video["sourceStart"],
                job["samplingFps"],
                get_settings().video_count_model,
                on_sample=sample,
                on_tracking=track_samples,
                on_classified=classify_tracks,
            )
            result = _empty_result()
            result.update(
                frameCount=frames,
                trackCount=tracks,
                crossingCount=passage_count,
                enteredCount=counts.entered,
                leftCount=counts.left,
            )
            complete_job(db, job, OpenCVPeople.name, OpenCVPeople.model_version, result)
            logger.info("direction count completed", extra=job_fields(job, frames=frames))
            return
        if kind == "normalize":
            _run_normalize(db, job, ffmpeg_path)
            return
        if kind == "extract":
            _run_extract(db, job, lease, artifact_root, ffmpeg_path)
            return
        if kind == "consolidate":
            _write_events(db, job, lease, _merged_tracks(db, job), "consolidate", "1")
            return
        if kind == "correlate":
            _write_visits(db, job, lease)
            return
        if kind == "review":
            _write_findings(db, job, lease)
            return
        if kind != "video":
            raise RuntimeError(f"Unknown job kind {kind}")
        _run_inference(db, job, lease, detector)
    except LeaseLost:
        # The rows now belong to the worker that took over.
        logger.warning("video job taken over", extra=job_fields(job))
        raise
    except WorkerStopped:
        if lease.still_held():
            clear_derived(db, job)
            hand_back_job(db, job)
            logger.info("video job handed back", extra=job_fields(job))
        raise
    except Exception as error:
        message = str(error) or "Video processing failed"
        if lease.still_held():
            clear_derived(db, job, keep_diagnostics=True)
            fail_job(db, job, message)
        logger.error("video job failed", extra=job_fields(job, error=message))
        raise


def _run_normalize(db: Database, job: dict[str, Any], ffmpeg_path: str | None) -> None:
    _prepare_video(db, _video(db, job), ffmpeg_path)
    complete_job(db, job, "normalize", "1", _empty_result())
    release_next_stage(db, job)


def _prepare_video(db: Database, video: dict[str, Any], ffmpeg_path: str | None) -> None:
    settings = get_settings()
    input_path = str(resolve_local_path(video["storageKey"]))
    output = normalized_path(input_path)
    normalized = normalize_video(
        input_path=input_path,
        output_path=output,
        source_start=video["sourceStart"],
        ffmpeg_path=ffmpeg_path or settings.ffmpeg_path,
        ffprobe_path=settings.ffprobe_path,
    )
    probe = normalized["probe"]
    stored = db[FILES].update_one(
        {
            "_id": video["_id"],
            "organizationId": video["organizationId"],
            "status": {"$ne": "deleted"},
        },
        {
            "$set": {
                "normalizedKey": normalized["outputPath"] if normalized["normalized"] else None,
                "codec": probe.get("codec"),
                "width": probe.get("width"),
                "height": probe.get("height"),
                "durationSeconds": probe.get("durationSeconds"),
                "frameRate": probe.get("frameRate"),
                "rotation": probe.get("rotation") or 0,
                "normalization": "ready",
                "status": "ready",
            }
        },
    )

    if not stored.matched_count:
        if normalized["normalized"]:
            Path(normalized["outputPath"]).unlink(missing_ok=True)
        raise RuntimeError("Recording was deleted during preparation")


def _run_extract(
    db: Database,
    job: dict[str, Any],
    lease: JobLease,
    artifact_root: Path | None,
    ffmpeg_path: str | None,
) -> None:
    video = _video(db, job)
    root = artifact_root if artifact_root is not None else get_settings().artifact_root()
    sampled = sample_video(
        input_path=playback_path(video),
        output_dir=str(root / str(job["_id"])),
        sampling_fps=job["samplingFps"],
        segment_start_seconds=job["segmentStartSeconds"],
        segment_end_seconds=job["segmentEndSeconds"],
        source_start=video["sourceStart"],
        ffmpeg_path=ffmpeg_path or get_settings().ffmpeg_path,
    )
    frames = [_frame_doc(job, frame) for frame in sampled]
    lease.confirm()
    insert_frame_index(db, frames)
    result = _empty_result()
    result["frameCount"] = len(frames)
    complete_job(db, job, "extract", "1", result)
    release_next_stage(db, job)
    logger.info("extract job completed", extra=job_fields(job, frames=len(frames)))


def _run_inference(
    db: Database, job: dict[str, Any], lease: JobLease, detector: PersonDetector | None
) -> None:
    diagnostics = JobDiagnostics(db, job)
    diagnostics.stage("detect")
    frames = _frames_for_segment(db, job)
    chosen = resolve_job_detector(job, detector)
    if (job.get("snapshot") or {}).get("identityEnabled"):
        run_face_stage(job)
    detections: list[Detection] = []
    for frame in frames:
        lease.check()
        boxes = [
            Detection(
                x=box.x,
                y=box.y,
                width=box.width,
                height=box.height,
                confidence=box.confidence,
                sequence=frame.sequence,
                pts_seconds=frame.pts_seconds,
                source_timestamp=frame.source_timestamp,
                link_key=box.link_key,
                frame_index=index,
            )
            for index, box in enumerate(chosen.detect(frame))
        ]
        detections.extend(boxes)
        diagnostics.sample(frame.sequence, frame.pts_seconds, boxes)
    diagnostics.flush()
    diagnostics.stage("track")
    tracker = ((job.get("snapshot") or {}).get("tracking") or {}).get("provider")
    if tracker == "bytetrack":
        paths = associate_bytetrack(detections)
    else:
        paths = associate_tracks(detections)
    diagnostics.tracks(paths)
    now = datetime.now(UTC)
    lease.confirm()
    insert_tracks(db, [_track_doc(job, path, now) for path in paths])
    result = _empty_result()
    result["frameCount"] = len(frames)
    result["trackCount"] = len(paths)
    complete_job(db, job, chosen.name, chosen.model_version, result)
    release_next_stage(db, job)
    logger.info("inference job completed", extra=job_fields(job, tracks=len(paths)))


def _write_events(
    db: Database,
    job: dict[str, Any],
    lease: JobLease,
    paths: list[TrackPath],
    detector_name: str,
    detector_version: str,
) -> None:
    now = datetime.now(UTC)
    crossing_drafts = detect_crossings(paths, job["boundary"])
    event_drafts = dedupe_events(events_from_crossings(crossing_drafts))
    events = [_event_doc(job, draft, now) for draft in event_drafts]
    lease.confirm()
    insert_tracks(db, [_track_doc(job, path, now) for path in paths])
    insert_crossings(db, [_crossing_doc(job, draft) for draft in crossing_drafts])
    insert_person_events(db, events)
    result = _empty_result()
    result["trackCount"] = len(paths)
    result["crossingCount"] = len(crossing_drafts)
    result["eventCount"] = len(events)
    complete_job(db, job, detector_name, detector_version, result)
    release_next_stage(db, job)
    logger.info("consolidate job completed", extra=job_fields(job, events=len(events)))


def _write_visits(db: Database, job: dict[str, Any], lease: JobLease) -> None:
    consolidate = _sibling(db, job, "consolidate")
    if consolidate is None:
        raise RuntimeError("Consolidated events are not ready")
    stored = list(db[EVENTS].find({"processingJobId": consolidate["_id"]}))
    drafts = correlate_visits(
        [
            {
                "id": str(event["_id"]),
                "locationId": str(event["locationId"]),
                "personId": str(event["personId"]) if event.get("personId") else None,
                "linkKey": event.get("linkKey"),
                "eventType": event["eventType"],
                "sourceTimestamp": event["sourceTimestamp"],
                "confidence": event["confidence"],
            }
            for event in stored
        ],
        job["maxVisitSeconds"],
    )
    now = datetime.now(UTC)
    lease.confirm()
    insert_visits(db, [_visit_doc(job, draft, now) for draft in drafts])
    result = _empty_result()
    result["eventCount"] = len(stored)
    result["visitCount"] = len(drafts)
    complete_job(db, job, "correlate", "1", result)
    release_next_stage(db, job)
    logger.info("correlate job completed", extra=job_fields(job, visits=len(drafts)))


def _write_findings(db: Database, job: dict[str, Any], lease: JobLease) -> None:
    correlate = _sibling(db, job, "correlate")
    consolidate = _sibling(db, job, "consolidate")
    visits = list(db[VISITS].find({"processingJobId": correlate["_id"]})) if correlate else []
    events = list(db[EVENTS].find({"processingJobId": consolidate["_id"]})) if consolidate else []
    now = datetime.now(UTC)
    findings = [
        {
            "_id": ObjectId(),
            "organizationId": job["organizationId"],
            "locationId": job["locationId"],
            "processingJobId": job["_id"],
            "pipelineVersion": job["pipelineVersion"],
            "visitId": item.get("visitId"),
            "eventId": item.get("eventId"),
            "kind": item["kind"],
            "reason": item["reason"],
            "createdAt": now,
        }
        for item in review_findings(visits, events)
    ]
    lease.confirm()
    if findings:
        db[FINDINGS].insert_many(findings)
    complete_job(db, job, "review", "1", _empty_result())
    logger.info("review job completed", extra=job_fields(job, findings=len(findings)))


def _video(db: Database, job: dict[str, Any]) -> dict[str, Any]:
    video = db[FILES].find_one({"_id": job["videoFileId"], "organizationId": job["organizationId"]})
    if video is None or video.get("status") == "deleted":
        raise RuntimeError("Video file not found")
    return video


def _frames_for_segment(db: Database, job: dict[str, Any]) -> list[SampledFrame]:
    extract = db[JOBS].find_one(
        {
            "organizationId": job["organizationId"],
            "videoFileId": job["videoFileId"],
            "pipelineVersion": job["pipelineVersion"],
            "segmentIndex": job["segmentIndex"],
            "kind": "extract",
            "status": "completed",
        }
    )
    if extract is None:
        raise RuntimeError("Frame index is not ready")
    stored = list_frame_index(db, extract["_id"])
    if not stored:
        raise RuntimeError("Frame index is empty")
    return [
        SampledFrame(
            sequence=int(frame["sequence"]),
            pts=int(frame["pts"]),
            pts_seconds=float(frame["ptsSeconds"]),
            source_timestamp=frame["sourceTimestamp"],
            image_path=frame.get("imagePath"),
        )
        for frame in stored
    ]


def _frame_doc(job: dict[str, Any], frame: SampledFrame) -> dict[str, Any]:
    return {
        "_id": ObjectId(),
        "organizationId": job["organizationId"],
        "locationId": job["locationId"],
        "cameraId": job["cameraId"],
        "videoFileId": job["videoFileId"],
        "processingJobId": job["_id"],
        "pipelineVersion": job["pipelineVersion"],
        "sequence": frame.sequence,
        "pts": frame.pts,
        "ptsSeconds": frame.pts_seconds,
        "sourceTimestamp": frame.source_timestamp,
        "imagePath": frame.image_path,
    }


def _event_doc(job: dict[str, Any], draft: dict[str, Any], now: datetime) -> dict[str, Any]:
    return {
        "_id": ObjectId(),
        "organizationId": job["organizationId"],
        "locationId": job["locationId"],
        "cameraId": job["cameraId"],
        "videoFileId": job["videoFileId"],
        "processingJobId": job["_id"],
        "pipelineVersion": job["pipelineVersion"],
        "personId": ObjectId(draft["personId"]) if draft.get("personId") else None,
        "trackKey": draft["trackKey"],
        "linkKey": draft.get("linkKey"),
        "identityStatus": _identity_status(job, draft),
        "eventType": draft["eventType"],
        "sourceTimestamp": draft["sourceTimestamp"],
        "confidence": draft["confidence"],
        "reviewStatus": "unreviewed",
        "createdAt": now,
    }


def _sibling(db: Database, job: dict[str, Any], kind: str) -> dict[str, Any] | None:
    return db[JOBS].find_one(
        {
            "organizationId": job["organizationId"],
            "videoFileId": job["videoFileId"],
            "pipelineVersion": job["pipelineVersion"],
            "kind": kind,
            "status": "completed",
        }
    )


def _empty_result() -> dict[str, int]:
    return {
        "frameCount": 0,
        "trackCount": 0,
        "crossingCount": 0,
        "eventCount": 0,
        "visitCount": 0,
    }


def _merged_tracks(db: Database, job: dict[str, Any]) -> list[TrackPath]:
    siblings = list(
        db[JOBS].find(
            {
                "organizationId": job["organizationId"],
                "videoFileId": job["videoFileId"],
                "pipelineVersion": job["pipelineVersion"],
                "segmentIndex": {"$gte": 0},
                "kind": "video",
                "status": "completed",
            }
        )
    )
    groups: list[tuple[int, list[TrackPath]]] = []
    for sibling in siblings:
        stored = list(db[TRACKS].find({"processingJobId": sibling["_id"]}))
        groups.append((int(sibling["segmentIndex"]), [_path_from_doc(item) for item in stored]))
    overlap = ((job.get("snapshot") or {}).get("overlapSeconds")) or 5
    return merge_segment_tracks(groups, float(overlap))


def _path_from_doc(document: dict[str, Any]) -> TrackPath:
    return TrackPath(
        document["trackKey"],
        [
            TrackPoint(
                int(point["sequence"]),
                float(point["ptsSeconds"]),
                point["sourceTimestamp"],
                float(point["x"]),
                float(point["y"]),
            )
            for point in document.get("points") or []
        ],
        document.get("linkKey"),
    )


def _visit_doc(job: dict[str, Any], draft: dict[str, Any], now: datetime) -> dict[str, Any]:
    return {
        "_id": ObjectId(),
        "organizationId": job["organizationId"],
        "locationId": ObjectId(draft["locationId"]),
        "processingJobId": job["_id"],
        "pipelineVersion": job["pipelineVersion"],
        "personId": ObjectId(draft["personId"]) if draft["personId"] else None,
        "entryEventId": ObjectId(draft["entryEventId"]) if draft["entryEventId"] else None,
        "exitEventId": ObjectId(draft["exitEventId"]) if draft["exitEventId"] else None,
        "entryTimestamp": draft["entryTimestamp"],
        "exitTimestamp": draft["exitTimestamp"],
        "durationSeconds": draft["durationSeconds"],
        "status": draft["status"],
        "confidence": draft["confidence"],
        "createdAt": now,
    }


def _track_doc(job: dict[str, Any], path: TrackPath, now: datetime) -> dict[str, Any]:
    started = path.points[0].source_timestamp if path.points else now
    ended = path.points[-1].source_timestamp if path.points else started
    return {
        "_id": ObjectId(),
        "organizationId": job["organizationId"],
        "locationId": job["locationId"],
        "cameraId": job["cameraId"],
        "videoFileId": job["videoFileId"],
        "processingJobId": job["_id"],
        "pipelineVersion": job["pipelineVersion"],
        "trackKey": path.track_key,
        "linkKey": path.link_key,
        "points": [
            {
                "sequence": point.sequence,
                "ptsSeconds": point.pts_seconds,
                "sourceTimestamp": point.source_timestamp,
                "x": point.x,
                "y": point.y,
            }
            for point in path.points
        ],
        "startedAt": started,
        "endedAt": ended,
    }


def _crossing_doc(job: dict[str, Any], draft: dict[str, Any]) -> dict[str, Any]:
    return {
        "_id": ObjectId(),
        "organizationId": job["organizationId"],
        "locationId": job["locationId"],
        "cameraId": job["cameraId"],
        "videoFileId": job["videoFileId"],
        "processingJobId": job["_id"],
        "pipelineVersion": job["pipelineVersion"],
        **draft,
    }


def _identity_status(job: dict[str, Any], draft: dict[str, Any]) -> str:
    snapshot = job.get("snapshot") or {}
    recognition = (snapshot.get("recognition") or {}).get("provider")
    if snapshot.get("identityEnabled") and recognition not in (None, "none"):
        return "pending_review"
    return str(draft.get("identityStatus") or "unknown")


def run_face_stage(job: dict[str, Any]) -> None:
    return None


def clear_derived(db: Database, job: dict[str, Any], *, keep_diagnostics: bool = False) -> None:
    processing_job_id = job["_id"]
    if not keep_diagnostics:
        db[DIAGNOSTICS].delete_many(
            {
                "organizationId": job["organizationId"],
                "videoFileId": job["videoFileId"],
                "processingJobId": processing_job_id,
            }
        )
    db[FRAMES].delete_many({"processingJobId": processing_job_id})
    db[TRACKS].delete_many({"processingJobId": processing_job_id})
    db[CROSSINGS].delete_many({"processingJobId": processing_job_id})
    db[EVENTS].delete_many({"processingJobId": processing_job_id})
    db[VISITS].delete_many({"processingJobId": processing_job_id})
    db[FINDINGS].delete_many({"processingJobId": processing_job_id})
