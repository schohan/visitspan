import pytest

from visitspan_processing.config import Settings

GOOD = {
    "visitspan_env": "production",
    "mongodb_uri": "mongodb://visitspan:pw@mongo:27017/?authSource=admin",
    "mongodb_db": "visitspan",
    "processing_service_token": "a" * 64,
    "video_detector": "",
    "video_storage_dir": "/var/lib/visitspan/video-storage",
    "video_artifact_dir": "/var/lib/visitspan/video-artifacts",
}


def _settings(**change: str) -> Settings:
    return Settings(_env_file=None, **{**GOOD, **change})


def test_a_complete_production_configuration_is_accepted() -> None:
    assert _settings().problems() == []
    assert _settings(visitspan_env="staging", mongodb_db="visitspan-staging").problems() == []


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("visitspan_env", "prod"),
        ("mongodb_uri", ""),
        ("mongodb_uri", "mongodb://mongo:27017"),
        ("mongodb_db", "visitspan-staging"),
        ("video_detector", "scripted-crossing"),
        ("processing_service_token", "short"),
        ("video_storage_dir", ""),
    ],
)
def test_each_unsafe_setting_stops_the_worker(name: str, value: str) -> None:
    settings = _settings(**{name: value})
    assert name.upper() in "\n".join(settings.problems())
    with pytest.raises(SystemExit):
        settings.require_safe()
