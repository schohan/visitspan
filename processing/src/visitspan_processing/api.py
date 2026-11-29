import hmac
import logging
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Any

from bson import ObjectId
from bson.errors import InvalidId
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import JSONResponse

from visitspan_processing.config import get_settings
from visitspan_processing.db import get_db
from visitspan_processing.indexes import ensure_video_processing_indexes
from visitspan_processing.jobs import find_processing_job

logger = logging.getLogger("visitspan_processing")


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    try:
        ensure_video_processing_indexes(get_db())
    except Exception:
        logger.exception("video indexes unavailable")
    yield


app = FastAPI(
    title="VisitSpan processing",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    lifespan=_lifespan,
)


def require_token(authorization: str | None = Header(default=None)) -> None:
    expected = get_settings().processing_service_token
    provided = (
        authorization.removeprefix("Bearer ")
        if authorization and authorization.startswith("Bearer ")
        else ""
    )
    if not expected or not hmac.compare_digest(provided, expected):
        raise HTTPException(status_code=401, detail="Unauthorized")


@app.get("/health", response_model=None)
def health(_token: None = Depends(require_token)) -> JSONResponse:
    try:
        get_db().command("ping")
    except Exception as error:
        logger.error("DB_UNAVAILABLE %s", error)
        return JSONResponse(
            {
                "ok": False,
                "error": "Database unavailable",
                "detail": str(error),
                "code": "DB_UNAVAILABLE",
            },
            status_code=503,
        )
    return JSONResponse({"ok": True})


@app.get("/internal/jobs/{job_id}")
def inspect_job(job_id: str, _token: None = Depends(require_token)) -> dict[str, Any]:
    try:
        oid = ObjectId(job_id)
    except InvalidId:
        raise HTTPException(status_code=404, detail="Processing job not found") from None
    job = find_processing_job(get_db(), oid)
    if job is None:
        raise HTTPException(status_code=404, detail="Processing job not found")
    return _serialize(job)


def _serialize(value: Any) -> Any:
    if isinstance(value, ObjectId):
        return str(value)
    if isinstance(value, datetime):
        return value.isoformat().replace("+00:00", "Z")
    if isinstance(value, dict):
        return {key: _serialize(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_serialize(item) for item in value]
    return value
