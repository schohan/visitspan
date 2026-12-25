import shutil
import subprocess
from datetime import UTC, datetime, timedelta
from os.path import relpath
from pathlib import Path

import pytest
from bson import ObjectId

from visitspan_processing.collections import DIAGNOSTICS, EVENTS, FRAMES, JOBS, VISITS
from visitspan_processing.config import get_settings
from visitspan_processing.db import get_db
from visitspan_processing.jobs import find_processing_job
from visitspan_processing.pipeline.direction import DirectionCounts
from visitspan_processing.pipeline.frames import list_frame_index, sample_video, source_timestamp
from visitspan_processing.pipeline.run import run_processing_job
from visitspan_processing.pipeline.visits import epoch_ms, list_active_visits
from visitspan_processing.providers.scripted import (
    crossing_demo_box,
    detector_from_env,
    scripted_detector,
)
from visitspan_processing.worker import main, process_available_jobs

BOUNDARY = {"line": {"x1": 0.5, "y1": 0, "x2": 0.5, "y2": 1}, "entryDirection": "negative"}


def test_processes_a_recording_into_a_visit_and_keeps_the_first_pipeline_active(
    db, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    clip = _clip(tmp_path)
    organization_id = ObjectId()
    location_id = ObjectId()
    camera_id = ObjectId()
    source_start = datetime(2026, 3, 1, 15, 0, tzinfo=UTC)
    video_id = _video(db, clip, organization_id, location_id, camera_id, source_start)
    app_root = Path(__file__).resolve().parents[1]
    monkeypatch.chdir(app_root)
    db["videoFiles"].update_one(
        {"_id": video_id}, {"$set": {"storageKey": relpath(clip, app_root.parent.parent)}}
    )
    stages = _stages(db, organization_id, location_id, camera_id, video_id, "1", source_start)
    detector = scripted_detector(
        "scripted", "test", lambda frame: [crossing_demo_box(frame.pts_seconds)]
    )

    _drain(db, stages, detector, tmp_path)

    frames = list_frame_index(db, stages["extract"])
    assert len(frames) > 1
    assert any(abs(frame["ptsSeconds"] - frame["sequence"] / 5) > 0.05 for frame in frames)
    for frame in frames:
        assert frame["sourceTimestamp"] == source_timestamp(source_start, frame["ptsSeconds"])
        assert frame["imagePath"]

    job = find_processing_job(db, stages["video"])
    assert job is not None
    assert job["status"] == "completed"
    assert job["active"] is True
    assert job["detectorName"] == "scripted"
    diagnostic = db[DIAGNOSTICS].find_one({"processingJobId": stages["video"], "sequence": 0})
    assert diagnostic["time"] == frames[0]["ptsSeconds"]
    assert len(diagnostic["boxes"]) == 1
    assert diagnostic["tracks"] == [{"box": 0, "track": "t1", "decision": None}]
    visits = list_active_visits(db, organization_id, location_id)
    assert len(visits) == 1
    visit = visits[0]
    assert visit["status"] == "closed"
    assert visit["personId"] is None
    assert visit["entryTimestamp"] is not None
    assert visit["exitTimestamp"] is not None
    assert (
        visit["durationSeconds"]
        == (epoch_ms(visit["exitTimestamp"]) - epoch_ms(visit["entryTimestamp"])) / 1000
    )
    assert visit["durationSeconds"] > 0

    second = _stages(db, organization_id, location_id, camera_id, video_id, "2", source_start)
    _drain(db, second, detector, tmp_path)
    second_job = find_processing_job(db, second["video"])
    assert second_job is not None
    assert second_job["active"] is False
    active = list_active_visits(db, organization_id, location_id)
    assert [item["processingJobId"] for item in active] == [stages["correlate"]]
    assert db[VISITS].count_documents({"processingJobId": second["correlate"]}) == 1
    assert (
        db[EVENTS].count_documents(
            {"processingJobId": stages["consolidate"], "personId": {"$ne": None}}
        )
        == 0
    )


def test_sample_video_limits_diagnostics_to_the_segment(tmp_path: Path) -> None:
    clip = _clip(tmp_path)
    start = datetime(2026, 3, 1, tzinfo=UTC)
    samples = sample_video(
        input_path=str(clip),
        output_dir=str(tmp_path / "segment"),
        sampling_fps=5,
        segment_start_seconds=0.5,
        segment_end_seconds=1.5,
        source_start=start,
        ffmpeg_path="ffmpeg",
    )
    assert len(samples) > 1
    assert [sample.sequence for sample in samples] == list(range(len(samples)))
    assert all(0.5 <= sample.pts_seconds < 1.5 for sample in samples)
    assert all(
        sample.source_timestamp == source_timestamp(start, sample.pts_seconds) for sample in samples
    )


def test_consolidation_merges_segment_tracks_into_one_crossing(db) -> None:
    organization_id = ObjectId()
    location_id = ObjectId()
    camera_id = ObjectId()
    video_id = ObjectId()
    start = datetime(2026, 4, 1, 12, tzinfo=UTC)
    db["videoFiles"].insert_one(
        {
            "_id": video_id,
            "organizationId": organization_id,
            "locationId": location_id,
            "cameraId": camera_id,
            "checksumSha256": "cd" * 32,
            "storageKey": "recordings/unused.mp4",
            "byteSize": 1,
            "sourceStart": start,
            "durationSeconds": 4,
            "codec": "h264",
            "width": 160,
            "height": 120,
            "frameRate": 5,
            "immutable": True,
            "createdAt": start,
        }
    )
    first = ObjectId()
    second = ObjectId()
    shared = {
        "organizationId": organization_id,
        "locationId": location_id,
        "cameraId": camera_id,
        "videoFileId": video_id,
        "pipelineVersion": "segments",
        "samplingFps": 5,
        "boundary": BOUNDARY,
        "maxVisitSeconds": 16 * 60 * 60,
        "status": "completed",
        "active": False,
        "attempt": 1,
        "error": None,
        "createdAt": start,
    }
    db["processingJobs"].insert_many(
        [
            {**shared, "_id": first, "segmentIndex": 0, "kind": "video", "emitEvents": False},
            {**shared, "_id": second, "segmentIndex": 1, "kind": "video", "emitEvents": False},
        ]
    )
    db["tracks"].insert_many(
        [
            {
                "_id": ObjectId(),
                "processingJobId": first,
                "trackKey": "t1",
                "linkKey": "track:t1",
                "points": [
                    {"sequence": 0, "ptsSeconds": 0, "sourceTimestamp": start, "x": 0.2, "y": 0.5},
                    {
                        "sequence": 1,
                        "ptsSeconds": 1,
                        "sourceTimestamp": start + timedelta(seconds=1),
                        "x": 0.4,
                        "y": 0.5,
                    },
                ],
            },
            {
                "_id": ObjectId(),
                "processingJobId": second,
                "trackKey": "t9",
                "linkKey": "track:t9",
                "points": [
                    {
                        "sequence": 2,
                        "ptsSeconds": 1.2,
                        "sourceTimestamp": start + timedelta(milliseconds=1200),
                        "x": 0.42,
                        "y": 0.5,
                    },
                    {
                        "sequence": 3,
                        "ptsSeconds": 2,
                        "sourceTimestamp": start + timedelta(seconds=2),
                        "x": 0.8,
                        "y": 0.5,
                    },
                ],
            },
        ]
    )
    consolidate = ObjectId()
    db["processingJobs"].insert_one(
        {
            **shared,
            "_id": consolidate,
            "segmentIndex": -1,
            "kind": "consolidate",
            "emitEvents": True,
            "status": "queued",
            "snapshot": {"overlapSeconds": 5, "identityEnabled": False},
        }
    )
    run_processing_job(db, consolidate, scripted_detector("unused", "1", lambda _frame: []))
    events = list(db[EVENTS].find({"processingJobId": consolidate}))
    assert len(events) == 1
    assert events[0]["eventType"] == "entered"
    assert events[0]["trackKey"] == "t1"


def test_worker_claims_a_queued_job(db, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    clip = _clip(tmp_path)
    organization_id = ObjectId()
    location_id = ObjectId()
    camera_id = ObjectId()
    source_start = datetime(2026, 3, 2, 15, 0, tzinfo=UTC)
    video_id = _video(db, clip, organization_id, location_id, camera_id, source_start)
    stages = _stages(db, organization_id, location_id, camera_id, video_id, "1", source_start)
    monkeypatch.setenv("VIDEO_ARTIFACT_DIR", str(tmp_path))
    get_settings.cache_clear()
    finished = process_available_jobs(
        db, detector_from_env("scripted-crossing"), artifact_root=tmp_path
    )
    assert finished == 5
    job = find_processing_job(db, stages["video"])
    assert job is not None
    assert job["status"] == "completed"
    assert job["detectorName"] == "scripted-crossing"


def test_worker_counts_a_recording_without_a_camera_boundary(
    db, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    clip = _clip(tmp_path)
    organization_id = ObjectId()
    location_id = ObjectId()
    camera_id = ObjectId()
    source_start = datetime(2026, 3, 2, 15, 0, tzinfo=UTC)
    video_id = _video(db, clip, organization_id, location_id, camera_id, source_start)
    job_id = ObjectId()
    db[JOBS].insert_one(
        {
            "_id": job_id,
            "organizationId": organization_id,
            "videoFileId": video_id,
            "segmentIndex": 0,
            "kind": "direction-count",
            "samplingFps": 8,
            "snapshot": {"identityEnabled": True},
            "status": "queued",
        }
    )

    def no_faces(_job):
        raise AssertionError("Counting must never look for faces.")

    monkeypatch.setattr("visitspan_processing.pipeline.run.run_face_stage", no_faces)

    def count(path, start, sampling_fps, _weights, *, on_sample, on_tracking, on_classified):
        assert Path(path) == clip
        assert start == source_start
        assert sampling_fps == 8
        on_sample(0, 0.0, [])
        on_tracking()
        on_classified([], {})
        return DirectionCounts(1, 2), 16, 3

    monkeypatch.setattr("visitspan_processing.pipeline.run.count_recording", count)
    monkeypatch.setenv("VIDEO_DETECTOR", "")
    monkeypatch.setenv("WORKER_ONCE", "1")
    get_settings.cache_clear()
    main()

    job = find_processing_job(get_db(), job_id)
    assert job["status"] == "completed"
    assert job["result"]["enteredCount"] == 1
    assert job["result"]["leftCount"] == 2
    assert job["diagnosticsStage"] == "direction"
    times = [job["stageTimes"][stage] for stage in ("prepare", "detect", "track", "direction")]
    moments = [job["startedAt"], *times, job["completedAt"]]
    assert moments == sorted(moments)
    frame = get_db()[DIAGNOSTICS].find_one({"processingJobId": job_id})
    assert frame["time"] == 0 and frame["boxes"] == []
    assert get_db()[EVENTS].count_documents({"videoFileId": video_id}) == 0


def test_worker_without_a_detector_leaves_the_queue(db, monkeypatch: pytest.MonkeyPatch) -> None:
    organization_id = ObjectId()
    job_id = _job(
        db,
        organization_id,
        ObjectId(),
        ObjectId(),
        ObjectId(),
        "1",
        datetime(2026, 3, 3, tzinfo=UTC),
    )
    monkeypatch.setenv("VIDEO_DETECTOR", "")
    monkeypatch.setenv("WORKER_ONCE", "1")
    get_settings.cache_clear()
    main()
    job = find_processing_job(get_db(), job_id)
    assert job is not None
    assert job["status"] == "queued"


def test_failed_attempt_deletes_that_jobs_rows_only(
    db, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    clip = _clip(tmp_path)
    organization_id = ObjectId()
    location_id = ObjectId()
    camera_id = ObjectId()
    source_start = datetime(2026, 3, 4, 15, 0, tzinfo=UTC)
    video_id = _video(db, clip, organization_id, location_id, camera_id, source_start)
    first = _stages(db, organization_id, location_id, camera_id, video_id, "1", source_start)
    detector = scripted_detector(
        "scripted", "test", lambda frame: [crossing_demo_box(frame.pts_seconds)]
    )
    _drain(db, first, detector, tmp_path)
    second = _stages(db, organization_id, location_id, camera_id, video_id, "2", source_start)
    for kind in ("extract", "video", "consolidate"):
        run_processing_job(db, second[kind], detector, artifact_root=tmp_path)

    def fail_visits(_db, _visits) -> None:
        raise RuntimeError("visit write failed")

    monkeypatch.setattr("visitspan_processing.pipeline.run.insert_visits", fail_visits)
    with pytest.raises(RuntimeError, match="visit write failed"):
        run_processing_job(db, second["correlate"], detector, artifact_root=tmp_path)

    assert db[FRAMES].count_documents({"processingJobId": second["correlate"]}) == 0
    assert db[FRAMES].count_documents({"processingJobId": second["extract"]}) > 0
    assert db[VISITS].count_documents({"processingJobId": second["correlate"]}) == 0
    assert db[VISITS].count_documents({"processingJobId": first["correlate"]}) == 1
    failed = find_processing_job(db, second["correlate"])
    assert failed is not None
    assert failed["status"] == "failed"
    assert failed["active"] is False
    kept = find_processing_job(db, first["correlate"])
    assert kept is not None
    assert kept["active"] is True


def test_worker_drains_one_video_and_leaves_the_other_queued(
    db, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    clip = _clip(tmp_path)
    organization_id = ObjectId()
    location_id = ObjectId()
    camera_id = ObjectId()
    source_start = datetime(2026, 5, 1, 12, tzinfo=UTC)
    first = _video(db, clip, organization_id, location_id, camera_id, source_start)
    second = ObjectId()
    db["videoFiles"].insert_one(
        {
            "_id": second,
            "organizationId": organization_id,
            "locationId": location_id,
            "cameraId": camera_id,
            "checksumSha256": "cd" * 32,
            "storageKey": str(clip),
            "byteSize": clip.stat().st_size,
            "sourceStart": source_start,
            "sourceEnd": source_start + timedelta(seconds=2),
            "durationSeconds": 2,
            "codec": "h264",
            "width": 160,
            "height": 120,
            "frameRate": 10,
            "immutable": True,
            "createdAt": datetime.now(UTC),
        }
    )
    first_job = _stages(db, organization_id, location_id, camera_id, first, "1", source_start)
    second_job = _stages(db, organization_id, location_id, camera_id, second, "1", source_start)
    monkeypatch.setenv("VIDEO_DETECTOR", "scripted-crossing")
    monkeypatch.setenv("WORKER_VIDEO_FILE_ID", str(first))
    monkeypatch.setenv("WORKER_ONCE", "0")
    monkeypatch.setenv("VIDEO_ARTIFACT_DIR", str(tmp_path))
    get_settings.cache_clear()
    main()
    finished = find_processing_job(get_db(), first_job["video"])
    waiting = find_processing_job(get_db(), second_job["extract"])
    assert finished is not None
    assert finished["status"] == "completed"
    assert waiting is not None
    assert waiting["status"] == "queued"


def _clip(directory: Path) -> Path:
    if shutil.which("ffmpeg") is None:
        pytest.skip("ffmpeg is not installed")
    clip = directory / "clip.mp4"
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc=size=160x120:rate=10:duration=2",
            "-pix_fmt",
            "yuv420p",
            "-c:v",
            "libx264",
            str(clip),
        ],
        check=True,
        capture_output=True,
    )
    return clip


def _video(
    db,
    path: Path,
    organization_id: ObjectId,
    location_id: ObjectId,
    camera_id: ObjectId,
    source_start: datetime,
) -> ObjectId:
    video_id = ObjectId()
    db["videoFiles"].insert_one(
        {
            "_id": video_id,
            "organizationId": organization_id,
            "locationId": location_id,
            "cameraId": camera_id,
            "checksumSha256": "ab" * 32,
            "storageKey": str(path),
            "byteSize": path.stat().st_size,
            "sourceStart": source_start,
            "sourceEnd": source_start + timedelta(seconds=2),
            "durationSeconds": 2,
            "codec": "h264",
            "width": 160,
            "height": 120,
            "frameRate": 10,
            "immutable": True,
            "createdAt": datetime.now(UTC),
        }
    )
    return video_id


def _stages(
    db,
    organization_id: ObjectId,
    location_id: ObjectId,
    camera_id: ObjectId,
    video_id: ObjectId,
    pipeline_version: str,
    source_start: datetime,
) -> dict[str, ObjectId]:
    shared = {
        "organizationId": organization_id,
        "locationId": location_id,
        "cameraId": camera_id,
        "videoFileId": video_id,
        "pipelineVersion": pipeline_version,
        "samplingFps": 5,
        "boundary": BOUNDARY,
        "maxVisitSeconds": 16 * 60 * 60,
        "active": False,
        "attempt": 0,
        "error": None,
        "detectorName": None,
        "detectorVersion": None,
        "result": None,
        "createdAt": source_start,
        "startedAt": None,
        "completedAt": None,
    }
    ids = {
        "extract": ObjectId(),
        "video": ObjectId(),
        "consolidate": ObjectId(),
        "correlate": ObjectId(),
        "review": ObjectId(),
    }
    db["processingJobs"].insert_many(
        [
            {
                **shared,
                "_id": ids["extract"],
                "segmentIndex": 0,
                "segmentStartSeconds": 0,
                "segmentEndSeconds": 2,
                "kind": "extract",
                "status": "queued",
            },
            {
                **shared,
                "_id": ids["video"],
                "segmentIndex": 0,
                "segmentStartSeconds": 0,
                "segmentEndSeconds": 2,
                "kind": "video",
                "emitEvents": False,
                "status": "blocked",
            },
            {
                **shared,
                "_id": ids["consolidate"],
                "segmentIndex": -1,
                "segmentStartSeconds": 0,
                "segmentEndSeconds": 2,
                "kind": "consolidate",
                "status": "blocked",
            },
            {
                **shared,
                "_id": ids["correlate"],
                "segmentIndex": -3,
                "segmentStartSeconds": 0,
                "segmentEndSeconds": 2,
                "kind": "correlate",
                "status": "blocked",
            },
            {
                **shared,
                "_id": ids["review"],
                "segmentIndex": -4,
                "segmentStartSeconds": 0,
                "segmentEndSeconds": 2,
                "kind": "review",
                "status": "blocked",
            },
        ]
    )
    return ids


def _drain(db, stages: dict[str, ObjectId], detector, artifact_root: Path) -> None:
    run_processing_job(db, stages["extract"], detector, artifact_root=artifact_root)
    run_processing_job(db, stages["extract"], detector, artifact_root=artifact_root)
    for kind in ("video", "consolidate", "correlate", "review"):
        run_processing_job(db, stages[kind], detector, artifact_root=artifact_root)


def _job(
    db,
    organization_id: ObjectId,
    location_id: ObjectId,
    camera_id: ObjectId,
    video_id: ObjectId,
    pipeline_version: str,
    source_start: datetime,
) -> ObjectId:
    job_id = ObjectId()
    db["processingJobs"].insert_one(
        {
            "_id": job_id,
            "organizationId": organization_id,
            "locationId": location_id,
            "cameraId": camera_id,
            "videoFileId": video_id,
            "pipelineVersion": pipeline_version,
            "samplingFps": 5,
            "segmentIndex": 0,
            "segmentStartSeconds": 0,
            "segmentEndSeconds": 2,
            "boundary": BOUNDARY,
            "maxVisitSeconds": 16 * 60 * 60,
            "status": "queued",
            "active": False,
            "attempt": 0,
            "error": None,
            "detectorName": None,
            "detectorVersion": None,
            "result": None,
            "createdAt": source_start,
            "startedAt": None,
            "completedAt": None,
        }
    )
    return job_id
