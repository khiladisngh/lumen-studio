from __future__ import annotations

import asyncio
import os
import sys
from collections.abc import Callable
from pathlib import Path

import pytest
from alembic.config import Config
from pydantic import SecretStr

from lumen_studio.infra.config import Settings


def pytest_asyncio_loop_factories() -> dict[str, Callable[[], asyncio.AbstractEventLoop]]:
    """Use SelectorEventLoop on Windows for psycopg3 async without deprecated policies."""
    if sys.platform == "win32":
        return {"selector": asyncio.SelectorEventLoop}
    return {"default": asyncio.new_event_loop}


def get_test_database_url() -> str:
    url = os.environ.get("LUMEN_TEST_DATABASE_URL") or os.environ.get("LUMEN_DATABASE_URL")
    if not url:
        raise RuntimeError(
            "LUMEN_TEST_DATABASE_URL (or LUMEN_DATABASE_URL) must point to a real PostgreSQL 19 DB"
        )
    return url


@pytest.fixture
def pg_settings() -> Settings:
    return Settings(
        database_url=SecretStr(get_test_database_url()),
        jwt_secret=SecretStr("integration-test-jwt-secret-min-32-chars!!"),
        environment="test",
    )


@pytest.fixture
def alembic_config(pg_settings: Settings) -> Config:
    repo_root = Path(__file__).resolve().parents[2]
    cfg = Config(str(repo_root / "alembic.ini"))
    cfg.set_main_option("script_location", str(repo_root / "migrations"))
    cfg.set_main_option("sqlalchemy.url", pg_settings.database_url.get_secret_value())
    return cfg
