from __future__ import annotations

from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from lumen_studio.domain.types import StudioRole
from lumen_studio.infra.db.models import ExternalBindingRow
from lumen_studio.infra.db.repositories import UnitOfWork

EXPECTED_TABLES = {
    "studios",
    "studio_revisions",
    "studio_library_assets",
    "orders",
    "order_deliverables",
    "asset_versions",
    "external_bindings",
    "qa_verdicts",
    "workers",
    "resource_gates",
    "jobs",
    "tasks",
    "task_deps",
    "job_worker_blocklist",
    "cost_ledger",
    "events",
}


def test_0002_migration_up_down_head(alembic_config: Config) -> None:
    command.upgrade(alembic_config, "0002_production_house")
    command.downgrade(alembic_config, "0001_baseline")
    command.upgrade(alembic_config, "head")


@pytest.mark.asyncio
async def test_all_16_tables_and_indexes_exist_in_pg19(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    async with sessionmaker() as session:
        rows = await session.execute(
            text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")
        )
        present = {row[0] for row in rows.all()}
        assert EXPECTED_TABLES.issubset(present)

        idx_rows = await session.execute(
            text("SELECT indexname FROM pg_indexes WHERE schemaname = 'public'")
        )
        indexes = {row[0] for row in idx_rows.all()}
        assert "ix_tasks_queued_priority" in indexes
        assert "ix_tasks_required_capabilities_gin" in indexes


@pytest.mark.asyncio
async def test_studio_revision_and_external_binding_uniqueness(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db

    async with UnitOfWork(sessionmaker) as uow:
        studio = await uow.studios.create_studio(
            slug="faceless-data",
            display_name="Faceless Data Studio",
            engine_plugin="faceless-explainer",
            studio_role=StudioRole.TURNKEY,
        )
        rev = await uow.studios.create_revision(
            studio_id=studio.id,
            rev_num=1,
            consumes_products=["brief"],
            produces_products=["final_package"],
            config_json={"tempo": "fast"},
            config_sha256="a" * 64,
            changelog="Initial rev",
            created_by_actor="system",
        )
        await uow.studios.set_active_revision(studio.id, rev.id)
        asset = await uow.assets.create_asset_version(
            order_id=None,
            studio_id=studio.id,
            studio_rev_id=rev.id,
            produced_by_step_key=None,
            product_kind="archetype",
            version_num=1,
            is_hero=True,
            representations_json=[
                {"role": "glb", "sha256": "b" * 64, "bytes_size": 1024, "mime": "model/gltf-binary"}
            ],
        )
        uow.session.add(
            ExternalBindingRow(
                id=uuid4(),
                asset_version_id=asset.id,
                content_sha256="b" * 64,
                backend_id="google-flow",
                external_ref="flow-uuid-001",
                metadata_json={},
            )
        )
        await uow.commit()

    # Duplicate (asset_version_id, content_sha256, backend_id) must fail closed.
    with pytest.raises(IntegrityError):
        async with UnitOfWork(sessionmaker) as uow:
            uow.session.add(
                ExternalBindingRow(
                    id=uuid4(),
                    asset_version_id=asset.id,
                    content_sha256="b" * 64,
                    backend_id="google-flow",
                    external_ref="flow-uuid-002",
                    metadata_json={},
                )
            )
            await uow.commit()


@pytest.mark.asyncio
async def test_unit_of_work_rolls_back_on_exception(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    with pytest.raises(RuntimeError, match="boom"):
        async with UnitOfWork(sessionmaker) as uow:
            await uow.studios.create_studio(
                slug="rolled-back",
                display_name="Should Roll Back",
                engine_plugin="faceless-explainer",
                studio_role=StudioRole.GENERATOR,
            )
            raise RuntimeError("boom")

    async with UnitOfWork(sessionmaker) as uow:
        found = await uow.studios.get_by_slug("rolled-back")
        assert found is None
