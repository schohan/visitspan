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


def ensure_video_processing_indexes(db: Database) -> None:
    db[FILES].create_index(
        [("organizationId", 1), ("cameraId", 1), ("checksumSha256", 1)],
        unique=True,
    )
    try:
        db[JOBS].drop_index("organizationId_1_videoFileId_1_pipelineVersion_1_segmentIndex_1")
    except Exception:
        pass
    db[JOBS].create_index(
        [
            ("organizationId", 1),
            ("videoFileId", 1),
            ("pipelineVersion", 1),
            ("segmentIndex", 1),
            ("kind", 1),
        ],
        unique=True,
        name="job_identity",
    )
    db[JOBS].create_index([("status", 1), ("createdAt", 1)])
    db[FRAMES].create_index([("processingJobId", 1), ("sequence", 1)], unique=True)
    diagnostic_scope = [
        ("organizationId", 1),
        ("videoFileId", 1),
        ("processingJobId", 1),
        ("attempt", 1),
    ]
    db[DIAGNOSTICS].create_index([*diagnostic_scope, ("time", 1)])
    db[DIAGNOSTICS].create_index([*diagnostic_scope, ("sequence", 1)], unique=True)
    db[TRACKS].create_index([("processingJobId", 1), ("trackKey", 1)], unique=True)
    db[CROSSINGS].create_index(
        [("processingJobId", 1), ("trackKey", 1), ("sourceTimestamp", 1), ("direction", 1)],
        unique=True,
    )
    db[EVENTS].create_index(
        [("processingJobId", 1), ("trackKey", 1), ("eventType", 1), ("sourceTimestamp", 1)],
        unique=True,
    )
    db[EVENTS].create_index([("organizationId", 1), ("videoFileId", 1), ("pipelineVersion", 1)])
    db[FINDINGS].create_index([("organizationId", 1), ("processingJobId", 1)])
    db[VISITS].create_index(
        [("organizationId", 1), ("locationId", 1), ("processingJobId", 1), ("entryTimestamp", 1)],
    )
