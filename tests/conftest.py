from __future__ import annotations

import asyncio
import os
import sys
from collections.abc import AsyncGenerator, Callable, Generator
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from pydantic import SecretStr
from sqlalchemy import create_engine, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from lumen_studio.infra.config import Settings
from lumen_studio.infra.db.engine import create_engine_and_sessionmaker


def pytest_asyncio_loop_factories() -> dict[str, Callable[[], asyncio.AbstractEventLoop]]:
    """Use SelectorEventLoop on Windows for psycopg3 async without deprecated policies."""
    if sys.platform == "win32":
        return {"selector": asyncio.SelectorEventLoop}
    return {"default": asyncio.new_event_loop}


def normalize_psycopg_url(url: str) -> str:
    """Normalize Postgres connection URLs to SQLAlchemy psycopg3 driver syntax."""
    if url.startswith("postgres://"):
        return "postgresql+psycopg://" + url.removeprefix("postgres://")
    if url.startswith("postgresql://"):
        return "postgresql+psycopg://" + url.removeprefix("postgresql://")
    if url.startswith("postgresql+psycopg2://"):
        return "postgresql+psycopg://" + url.removeprefix("postgresql+psycopg2://")
    return url


@pytest.fixture(scope="session")
def _pg_test_url() -> Generator[str]:
    env_url = os.environ.get("LUMEN_TEST_DATABASE_URL") or os.environ.get("LUMEN_DATABASE_URL")
    if env_url:
        yield normalize_psycopg_url(env_url)
        return

    from testcontainers.community.postgres import PostgresContainer

    try:
        container = PostgresContainer("postgres:19-alpine", driver="psycopg")
        container.start()
    except Exception as exc:
        raise RuntimeError(
            "Unable to start testcontainers postgres:19-alpine; "
            "start Docker or set LUMEN_TEST_DATABASE_URL / LUMEN_DATABASE_URL."
        ) from exc
    try:
        yield normalize_psycopg_url(container.get_connection_url(driver="psycopg"))
    finally:
        container.stop()


@pytest.fixture
def pg_settings(_pg_test_url: str) -> Settings:
    return Settings(
        database_url=SecretStr(_pg_test_url),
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
def clean_pg19(migrated_pg19: None, pg_settings: Settings) -> Settings:
    """Truncate all 16 PG19 tables synchronously for sync CliRunner integration tests."""
    _ = migrated_pg19
    sync_engine = create_engine(pg_settings.database_url.get_secret_value())
    try:
        with sync_engine.begin() as conn:
            table_list = ", ".join(_ALL_DOMAIN_TABLES)
            conn.execute(text(f"TRUNCATE TABLE {table_list} RESTART IDENTITY CASCADE"))
        return pg_settings
    finally:
        sync_engine.dispose()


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
