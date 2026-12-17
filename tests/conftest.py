from __future__ import annotations

import asyncio
import os
import sys
from collections.abc import AsyncGenerator, Callable
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from pydantic import SecretStr
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from lumen_studio.infra.config import Settings
from lumen_studio.infra.db.engine import create_engine_and_sessionmaker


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
    repo_root = Path(__file__).resolve().parents[1]
    cfg = Config(str(repo_root / "alembic.ini"))
    cfg.set_main_option("script_location", str(repo_root / "migrations"))
    cfg.set_main_option("sqlalchemy.url", pg_settings.database_url.get_secret_value())
    return cfg


_ALL_DOMAIN_TABLES = (
    "events",
    "cost_ledger",
    "job_worker_blocklist",
    "task_deps",
    "tasks",
    "jobs",
    "resource_gates",
    "workers",
    "qa_verdicts",
    "external_bindings",
    "asset_versions",
    "order_deliverables",
    "orders",
    "studio_library_assets",
    "studio_revisions",
    "studios",
)


@pytest.fixture
def migrated_pg19(alembic_config: Config) -> None:
    """Ensure PG19 test schema is migrated to head synchronously before async loops run."""
    command.upgrade(alembic_config, "head")


@pytest.fixture
async def pg_db(
    migrated_pg19: None,
    pg_settings: Settings,
) -> AsyncGenerator[tuple[AsyncEngine, async_sessionmaker[AsyncSession]]]:
    """Provide clean engine + sessionmaker with all 16 tables truncated per test."""
    engine, sessionmaker = create_engine_and_sessionmaker(pg_settings)
    try:
        async with engine.begin() as conn:
            table_list = ", ".join(_ALL_DOMAIN_TABLES)
            await conn.execute(text(f"TRUNCATE TABLE {table_list} RESTART IDENTITY CASCADE"))
        yield engine, sessionmaker
    finally:
        await engine.dispose()
