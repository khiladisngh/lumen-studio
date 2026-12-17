from __future__ import annotations

from typing import cast

import pytest
from alembic import command
from alembic.config import Config
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from pydantic import SecretStr
from sqlalchemy import text

from lumen_studio.infra.config import Settings
from lumen_studio.infra.db.engine import create_engine_and_sessionmaker
from lumen_studio.surfaces.api.main import create_app


@pytest.fixture
def migrated_pg19(alembic_config: Config) -> None:
    command.upgrade(alembic_config, "head")


def test_alembic_upgrade_downgrade_roundtrip(alembic_config: Config) -> None:
    command.upgrade(alembic_config, "0001_baseline")
    command.downgrade(alembic_config, "base")
    command.upgrade(alembic_config, "head")


@pytest.mark.asyncio
async def test_healthz_and_readyz_against_pg19(
    migrated_pg19: None,
    pg_settings: Settings,
) -> None:
    app: FastAPI = create_app(pg_settings)
    async with (
        app.router.lifespan_context(app),
        AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://test",
        ) as client,
    ):
        health = await client.get("/healthz")
        assert health.status_code == 200
        assert health.json() == {"status": "ok"}

        ready = await client.get("/readyz")
        assert ready.status_code == 200
        payload = ready.json()
        assert payload["status"] == "ready"
        assert payload["postgres_major"] >= 19

    engine, sessionmaker = create_engine_and_sessionmaker(pg_settings)
    try:
        async with sessionmaker() as session:
            ver = await session.execute(text("SELECT version_num FROM alembic_version"))
            assert ver.scalar_one() == "0001_baseline"
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_readyz_returns_503_when_db_unreachable() -> None:
    bad_settings = Settings(
        database_url=SecretStr(
            "postgresql+psycopg://lumen_dev:badpass@127.0.0.1:1/unreachable?connect_timeout=1"
        ),
        jwt_secret=SecretStr("integration-test-jwt-secret-min-32-chars!!"),
        environment="test",
    )
    app = create_app(bad_settings)
    async with (
        app.router.lifespan_context(app),
        AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://test",
        ) as client,
    ):
        ready = await client.get("/readyz")
        assert ready.status_code == 503
        body = cast(dict[str, object], ready.json())
        assert body["status"] == "not_ready"
        assert isinstance(body["detail"], str) and len(body["detail"]) > 0
