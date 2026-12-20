from __future__ import annotations

from pathlib import Path
from typing import Literal

from pydantic import SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Fail-closed runtime configuration loaded from LUMEN_* environment variables."""

    model_config = SettingsConfigDict(
        env_prefix="LUMEN_",
        extra="forbid",
        frozen=True,
    )

    database_url: SecretStr
    jwt_secret: SecretStr
    blob_root: Path = Path("/var/lib/lumen/cas")
    environment: Literal["dev", "test", "prod"] = "dev"
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"
    openrouter_api_key: SecretStr | None = None
    openai_api_key: SecretStr | None = None
    anthropic_api_key: SecretStr | None = None
    google_api_key: SecretStr | None = None
    social_upstream_url: str | None = None
    social_upstream_token: SecretStr | None = None
    web_dist_dir: Path | None = None

    @field_validator("social_upstream_url")
    @classmethod
    def _validate_social_upstream_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            return None
        if not (cleaned.startswith("http://") or cleaned.startswith("https://")):
            raise ValueError("LUMEN_SOCIAL_UPSTREAM_URL must start with http:// or https://")
        return cleaned.rstrip("/")

    @field_validator("database_url")
    @classmethod
    def _validate_database_url(cls, value: SecretStr) -> SecretStr:
        raw = value.get_secret_value().strip()
        if not raw:
            raise ValueError("LUMEN_DATABASE_URL must not be empty")
        if "://" not in raw:
            raise ValueError("LUMEN_DATABASE_URL must be a valid SQLAlchemy/Postgres DSN")
        return value

    @field_validator("jwt_secret")
    @classmethod
    def _validate_jwt_secret(cls, value: SecretStr) -> SecretStr:
        raw = value.get_secret_value().strip()
        if len(raw) < 32:
            raise ValueError("LUMEN_JWT_SECRET must be at least 32 characters")
        return value


def load_settings() -> Settings:
    """Instantiate Settings from process environment, failing closed on missing config."""
    return Settings()  # type: ignore[call-arg]
