from collections import defaultdict
from datetime import UTC, datetime

from pymongo import UpdateOne
from pymongo.database import Database

from visitspan_processing.collections import DIAGNOSTICS, FILES, JOBS
from visitspan_processing.pipeline.tracks import Detection, TrackPath

BATCH_SIZE = 16


class JobDiagnostics:
    def __init__(self, db: Database, job: dict):
        self.db = db
        self.scope = {key: job[key] for key in ("organizationId", "videoFileId")}
        self.scope["processingJobId"] = job["_id"]
        self.frames: list[dict] = []
        self.attempt = job["attempt"]

    def stage(self, stage: str) -> None:
        self.db[JOBS].update_one(
            {"_id": self.scope["processingJobId"], "attempt": self.attempt},
            {"$set": {"diagnosticsStage": stage, f"stageTimes.{stage}": datetime.now(UTC)}},
        )

    def sample(self, sequence: int, pts_seconds: float, detections: list[Detection]) -> None:
        self.frames.append(
            {
                **self.scope,
                "attempt": self.attempt,
                "sequence": sequence,
                "time": pts_seconds,
                "boxes": [
                    {
                        "x": item.x,
                        "y": item.y,
                        "width": item.width,
                        "height": item.height,
                        "confidence": item.confidence,
                    }
                    for item in detections
                ],
            }
        )
        if len(self.frames) >= BATCH_SIZE:
            self.flush()

    def flush(self) -> None:
        if self.frames:
            self.db[DIAGNOSTICS].insert_many(self.frames)
            self.frames = []
            file = self.db[FILES].find_one(
                {
                    "_id": self.scope["videoFileId"],
                    "organizationId": self.scope["organizationId"],
                    "status": {"$ne": "deleted"},
                },
                {"_id": 1},
            )
            if not file:
                self.db[DIAGNOSTICS].delete_many(self.scope)
                raise RuntimeError("Recording was deleted during detection")

    def tracks(self, paths: list[TrackPath], decisions: dict[str, str] | None = None) -> None:
        assignments: dict[int, list[dict]] = defaultdict(list)
        for track in paths:
            for point in track.points:
                if point.detection_index is None:
                    continue
                assignments[point.sequence].append(
                    {
                        "box": point.detection_index,
                        "track": track.track_key,
                        "decision": decisions[track.track_key] if decisions else None,
                    }
                )
        updates = []
        for sequence, tracks in assignments.items():
            updates.append(
                UpdateOne(
                    {**self.scope, "attempt": self.attempt, "sequence": sequence},
                    {"$set": {"tracks": tracks}},
                )
            )
            if len(updates) >= 256:
                self.db[DIAGNOSTICS].bulk_write(updates)
                updates = []
        if updates:
            self.db[DIAGNOSTICS].bulk_write(updates)
