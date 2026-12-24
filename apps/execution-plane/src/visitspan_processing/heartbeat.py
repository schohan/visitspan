import time
from datetime import UTC, datetime

from pymongo.database import Database

from visitspan_processing.collections import HEARTBEATS

EVERY_SECONDS = 30


class Heartbeat:
    """Tells the web app's health page that this worker is up while it has no job.

    The web app reads it in heartbeat.ts. During a job the renewed lease says the same.
    """

    def __init__(self, db: Database):
        self._db = db
        self._last: float | None = None

    def beat(self) -> None:
        """Call as often as you like. It writes twice a minute."""
        now = time.monotonic()
        if self._last is not None and now - self._last < EVERY_SECONDS:
            return
        self._db[HEARTBEATS].update_one(
            {"_id": "worker"}, {"$set": {"seenAt": datetime.now(UTC)}}, upsert=True
        )
        self._last = now
