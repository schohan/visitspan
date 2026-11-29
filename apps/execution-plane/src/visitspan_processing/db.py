from datetime import UTC

from pymongo import MongoClient
from pymongo.database import Database

from visitspan_processing.config import get_settings

_client: MongoClient | None = None


def get_client() -> MongoClient:
    global _client
    if _client is not None:
        return _client
    settings = get_settings()
    if not settings.mongodb_uri:
        raise RuntimeError("MONGODB_URI is required")
    _client = MongoClient(
        settings.mongodb_uri,
        maxPoolSize=settings.mongodb_pool_size,
        retryWrites=True,
        tz_aware=True,
        tzinfo=UTC,
        serverSelectionTimeoutMS=1000,
    )
    return _client


def get_db() -> Database:
    return get_client()[get_settings().mongodb_db]


def close_mongo() -> None:
    global _client
    if _client is not None:
        _client.close()
        _client = None
