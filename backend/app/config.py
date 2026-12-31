from functools import lru_cache
from typing import List

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "HUM2MUSIC"
    app_env: str = "development"
    log_level: str = "INFO"
    api_v1_prefix: str = "/api/v1"

    database_url: str = Field(
        default="postgresql+psycopg://hum2music:hum2music@localhost:5432/hum2music"
    )
    redis_url: str = Field(default="redis://localhost:6379/0")
    celery_broker_url: str = Field(default="redis://localhost:6379/1")
    celery_result_backend: str = Field(default="redis://localhost:6379/2")

    cors_origins: str = "http://localhost:3000,http://127.0.0.1:3000"
    skip_db_init: bool = False
    max_audio_upload_bytes: int = 15 * 1024 * 1024
    max_take_bytes: int = 50 * 1024 * 1024
    max_save_as_bytes: int = 200 * 1024 * 1024
    max_json_body_bytes: int = 10 * 1024 * 1024
    max_save_as_files: int = 100
    project_storage_quota_bytes: int = Field(default=500 * 1024 * 1024, ge=0)
    user_storage_quota_bytes: int = Field(default=5 * 1024 * 1024 * 1024, ge=0)
    # Owner assigned to every request until authentication is introduced.
    default_owner_id: str = Field(default="local", min_length=1, max_length=128)
    max_audio_duration_seconds: float = 60.0
    min_audio_duration_seconds: float = 0.12
    analysis_sample_rate: int = 22050

    @field_validator("analysis_sample_rate")
    @classmethod
    def _supported_analysis_rate(cls, value: int) -> int:
        # Frame-count thresholds in app.audio are calibrated for this rate only.
        if value != 22050:
            raise ValueError("analysis_sample_rate must be 22050; the detector is calibrated for that rate.")
        return value

    @property
    def cors_origin_list(self) -> List[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
