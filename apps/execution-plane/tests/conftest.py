import os
import shutil
import socket
import subprocess
import tempfile
import time
from pathlib import Path

import pytest
from pymongo import MongoClient
from pymongo.errors import ServerSelectionTimeoutError

from indexes import ensure_video_processing_indexes
from visitspan_processing.config import get_settings
from visitspan_processing.db import close_mongo, get_db


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@pytest.fixture(scope="session")
def mongo_uri() -> str:
    external = os.environ.get("TEST_MONGODB_URI")
    if external:
        yield external
        return
    if shutil.which("mongod") is None:
        if os.environ.get("CI"):
            pytest.fail("Set TEST_MONGODB_URI: CI must not skip the database tests")
        pytest.skip("mongod is not installed")
    port = _free_port()
    dbpath = Path(tempfile.mkdtemp(prefix="visitspan-mongod-"))
    log_path = dbpath / "mongod.log"
    log_file = log_path.open("w")
    process = subprocess.Popen(
        [
            "mongod",
            "--dbpath",
            str(dbpath),
            "--port",
            str(port),
            "--bind_ip",
            "127.0.0.1",
            "--nounixsocket",
            "--noauth",
        ],
        stdout=log_file,
        stderr=subprocess.STDOUT,
    )
    uri = f"mongodb://127.0.0.1:{port}"
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        if process.poll() is not None:
            log_file.flush()
            raise RuntimeError(log_path.read_text()[-2000:])
        try:
            MongoClient(uri, serverSelectionTimeoutMS=400).admin.command("ping")
            break
        except ServerSelectionTimeoutError:
            time.sleep(0.2)
    else:
        process.terminate()
        raise RuntimeError("mongod did not start")
    yield uri
    process.terminate()
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        process.kill()
    log_file.close()
    shutil.rmtree(dbpath, ignore_errors=True)


@pytest.fixture
def db(mongo_uri: str, tmp_path: Path):
    os.environ["MONGODB_URI"] = mongo_uri
    os.environ["MONGODB_DB"] = "visitspan_processing_test"
    os.environ["LOG_DIR"] = str(tmp_path / "logs")
    os.environ["PROCESSING_SERVICE_TOKEN"] = "test-token"
    os.environ.pop("VIDEO_DETECTOR", None)
    get_settings.cache_clear()
    close_mongo()
    database = get_db()
    for name in list(database.list_collection_names()):
        database.drop_collection(name)
    ensure_video_processing_indexes(database)
    yield database
    close_mongo()
    get_settings.cache_clear()
