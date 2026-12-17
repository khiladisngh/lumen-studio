from __future__ import annotations

import hashlib
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from fixtures.plugins.synthetic_finishing_studio import SyntheticFinishingStudioPlugin
from fixtures.plugins.synthetic_still_studio import SyntheticStillStudioPlugin
from lumen_studio.app.bus import CommandBus
from lumen_studio.domain.commands import (
    CreateStudioCmd,
    SubmitOrderCmd,
    SubmitOrderStepInput,
    SubmitReworkCmd,
    VerifiedActor,
)
from lumen_studio.domain.studio import RecipeStepSpec, validate_multi_studio_recipe
from lumen_studio.domain.types import (
    ActorKind,
    LeaseConflictError,
    OrderPriority,
    OrderStatus,
    RecipeValidationError,
    TaskStatus,
)
from lumen_studio.infra.db.models import (
    AssetVersionRow,
    EventRow,
    JobRow,
    OrderRow,
    TaskDepRow,
    TaskRow,
)
from lumen_studio.infra.farm.orchestrator import ClaimedTask
from lumen_studio.infra.storage.cas import LocalCasBlobStore
from lumen_studio.sdk import assert_studio_plugin_conforms

_HUMAN = VerifiedActor(
    actor_id="gishant", actor_kind=ActorKind.HUMAN, scopes=frozenset({"studios:write"})
)
_AGENT = VerifiedActor(
    actor_id="showrunner", actor_kind=ActorKind.AGENT, scopes=frozenset({"orders:write"})
)
_STILL = SyntheticStillStudioPlugin()
_FINISH = SyntheticFinishingStudioPlugin()
_STILL_SLUG = "synthetic-still"
_FINISH_SLUG = "synthetic-finishing"


def _chain_steps(*, still_slug: str = _STILL_SLUG) -> list[SubmitOrderStepInput]:
    """Downstream step listed first on purpose: ordering must come from the DAG, not input."""
    return [
        SubmitOrderStepInput(
            step_key="finish_step",
            studio_slug=_FINISH_SLUG,
            depends_on=["still_step"],
            required_capabilities=["cpu"],
            slot_cost={"cpu": 1},
        ),
        SubmitOrderStepInput(
            step_key="still_step",
            studio_slug=still_slug,
            required_capabilities=["cpu"],
            slot_cost={"cpu": 1},
        ),
    ]


async def _register_studio(
    bus: CommandBus,
    plugin: SyntheticStillStudioPlugin | SyntheticFinishingStudioPlugin,
    slug: str,
    *,
    produces: list[str] | None = None,
) -> None:
    revision = plugin.default_revision_spec(slug)
    if produces is not None:
        revision = revision.model_copy(update={"produces_products": produces})
    await bus.create_studio(
        _HUMAN,
        CreateStudioCmd(
            slug=slug,
            display_name=plugin.manifest.display_name,
            engine_plugin=plugin.manifest.plugin_id,
            studio_role=revision.studio_role,
            initial_revision=revision,
        ),
    )


async def _read_blob(store: LocalCasBlobStore, sha256: str) -> bytes:
    return b"".join([chunk async for chunk in store.open_stream(sha256)])


async def _publish_asset(
    sessionmaker: async_sessionmaker[AsyncSession],
    store: LocalCasBlobStore,
    *,
    order_id: UUID,
    claimed: ClaimedTask,
    product_kind: str,
    data: bytes,
    version_num: int,
) -> tuple[UUID, str]:
    ref = await store.put_bytes(data, mime="application/octet-stream")
    asset_id = uuid4()
    async with sessionmaker() as session, session.begin():
        task = await session.get(TaskRow, claimed.id)
        assert task is not None
        session.add(
            AssetVersionRow(
                id=asset_id,
                order_id=order_id,
                studio_rev_id=task.studio_rev_id,
                produced_by_step_key=claimed.step_key,
                product_kind=product_kind,
                version_num=version_num,
                is_hero=True,
                representations_json=[
                    {
                        "role": "master",
                        "sha256": ref.sha256,
                        "bytes_size": ref.bytes_size,
                        "mime": ref.mime,
                    }
                ],
                created_by_task_id=claimed.id,
            )
        )
    return asset_id, ref.sha256


def test_synthetic_studios_conform_and_compose_into_valid_format_recipe() -> None:
    assert assert_studio_plugin_conforms(_STILL).plugin_id == "synthetic-still"
    assert assert_studio_plugin_conforms(_FINISH).plugin_id == "synthetic-finishing"

    still_rev = _STILL.default_revision_spec(_STILL_SLUG)
    finish_rev = _FINISH.default_revision_spec(_FINISH_SLUG)
    ordered = validate_multi_studio_recipe(
        [
            RecipeStepSpec(step_key="finish_step", revision=finish_rev, depends_on=["still_step"]),
            RecipeStepSpec(step_key="still_step", revision=still_rev),
        ],
        client_inputs={"brief"},
    )
    assert [step.step_key for step in ordered] == ["still_step", "finish_step"]

    with pytest.raises(RecipeValidationError, match="still_plate"):
        validate_multi_studio_recipe(
            [RecipeStepSpec(step_key="finish_step", revision=finish_rev)],
            client_inputs={"brief"},
        )
    cover_rev = still_rev.model_copy(update={"produces_products": ["cover"]})
    with pytest.raises(RecipeValidationError, match="still_plate"):
        validate_multi_studio_recipe(
            [
                RecipeStepSpec(step_key="still_step", revision=cover_rev),
                RecipeStepSpec(
                    step_key="finish_step", revision=finish_rev, depends_on=["still_step"]
                ),
            ],
            client_inputs={"brief"},
        )


@pytest.mark.asyncio
async def test_submit_order_rejects_mismatched_studio_products_atomically(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    bus = CommandBus(sessionmaker)
    await _register_studio(bus, _STILL, "synthetic-cover", produces=["cover"])
    await _register_studio(bus, _FINISH, _FINISH_SLUG)

    with pytest.raises(RecipeValidationError, match="still_plate"):
        await bus.submit_order(
            _AGENT,
            SubmitOrderCmd(
                idempotency_key="chain-mismatch-001",
                client_id="lumen-social",
                client_inputs=["brief"],
                steps=_chain_steps(still_slug="synthetic-cover"),
            ),
        )

    async with sessionmaker() as session:
        assert list((await session.execute(select(OrderRow))).scalars().all()) == []
        assert list((await session.execute(select(JobRow))).scalars().all()) == []
        events = set((await session.execute(select(EventRow.event_type))).scalars().all())
    assert "order.submitted" not in events


@pytest.mark.asyncio
async def test_cross_studio_chain_orders_tasks_and_p0_rewind_preserves_upstream_cas(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
    tmp_path: Path,
) -> None:
    _engine, sessionmaker = pg_db
    bus = CommandBus(sessionmaker)
    store = LocalCasBlobStore(tmp_path / "cas")
    await _register_studio(bus, _STILL, _STILL_SLUG)
    await _register_studio(bus, _FINISH, _FINISH_SLUG)

    order = await bus.submit_order(
        _AGENT,
        SubmitOrderCmd(
            idempotency_key="chain-order-001",
            client_id="lumen-social",
            client_inputs=["brief"],
            steps=_chain_steps(),
        ),
    )
    assert order.status == OrderStatus.QUEUED.value
    assert [s["step_key"] for s in order.recipe_snapshot_json["ordered_steps"]] == [
        "still_step",
        "finish_step",
    ]

    async with sessionmaker() as session:
        tasks = list(
            (
                await session.execute(
                    select(TaskRow)
                    .join(JobRow, TaskRow.job_id == JobRow.id)
                    .where(JobRow.order_id == order.id)
                )
            )
            .scalars()
            .all()
        )
        by_step = {t.step_key: t for t in tasks}
        deps = list(
            (
                await session.execute(
                    select(TaskDepRow).where(TaskDepRow.task_id.in_([t.id for t in tasks]))
                )
            )
            .scalars()
            .all()
        )
    still_task, finish_task = by_step["still_step"], by_step["finish_step"]
    assert len(by_step) == 2
    assert (still_task.status, finish_task.status) == (
        TaskStatus.QUEUED.value,
        TaskStatus.PENDING.value,
    )
    assert (still_task.task_type, finish_task.task_type) == (
        f"studio:{_STILL_SLUG}",
        f"studio:{_FINISH_SLUG}",
    )
    assert still_task.studio_rev_id != finish_task.studio_rev_id
    assert [(d.task_id, d.depends_on_task_id) for d in deps] == [(finish_task.id, still_task.id)]

    worker = await bus.farm.register_worker(
        name="chain-worker",
        token_hash="chain-worker-hash",
        os_platform="linux",
        capabilities=["cpu"],
        slots_total={"cpu": 2},
    )

    # Upstream generator step runs first; the assembler stays blocked despite free slots.
    c_still = await bus.farm.claim_task(worker.id)
    assert c_still is not None and c_still.id == still_task.id
    assert await bus.farm.claim_task(worker.id) is None

    still_bytes = _STILL.render(b"Why index funds quietly win")
    still_asset_id, still_sha = await _publish_asset(
        sessionmaker,
        store,
        order_id=order.id,
        claimed=c_still,
        product_kind="still_plate",
        data=still_bytes,
        version_num=1,
    )
    done_still = await bus.farm.complete_task(
        task_id=c_still.id,
        worker_id=worker.id,
        lease_epoch=c_still.lease_epoch,
        succeeded=True,
        output_refs={"still_plate": still_sha},
    )
    assert done_still.promoted_task_ids == [finish_task.id]

    c_finish = await bus.farm.claim_task(worker.id)
    assert c_finish is not None and c_finish.id == finish_task.id
    final_v1 = _FINISH.render(await _read_blob(store, still_sha))
    _final_v1_id, final_v1_sha = await _publish_asset(
        sessionmaker,
        store,
        order_id=order.id,
        claimed=c_finish,
        product_kind="final_package",
        data=final_v1,
        version_num=1,
    )
    await bus.farm.complete_task(
        task_id=c_finish.id,
        worker_id=worker.id,
        lease_epoch=c_finish.lease_epoch,
        succeeded=True,
        output_refs={"final_package": final_v1_sha},
    )

    rewound = await bus.submit_rework(
        _AGENT,
        SubmitReworkCmd(
            order_id=order.id,
            target_step_key="finish_step",
            note="Tighten the end card",
            idempotency_key="chain-rework-001",
        ),
    )
    assert rewound == [finish_task.id]

    async with sessionmaker() as session:
        still_row = await session.get(TaskRow, still_task.id)
        finish_row = await session.get(TaskRow, finish_task.id)
        order_row = await session.get(OrderRow, order.id)
        still_asset = await session.get(AssetVersionRow, still_asset_id)
        events = set((await session.execute(select(EventRow.event_type))).scalars().all())
    assert still_row is not None and finish_row is not None and order_row is not None
    assert still_row.status == TaskStatus.SUCCEEDED.value
    assert still_row.output_refs == {"still_plate": still_sha}
    assert still_row.priority == int(OrderPriority.P2)
    assert finish_row.status == TaskStatus.QUEUED.value
    assert finish_row.priority == int(OrderPriority.P0)
    assert finish_row.output_refs == {}
    assert order_row.status == OrderStatus.REWORKING.value
    assert "order.rework_requested" in events
    assert still_asset is not None
    assert still_asset.representations_json[0]["sha256"] == still_sha

    # Only the targeted assembler stage re-runs, on a fresh fenced lease.
    c_rework = await bus.farm.claim_task(worker.id)
    assert c_rework is not None and c_rework.id == finish_task.id
    assert c_rework.lease_epoch > c_finish.lease_epoch
    assert await bus.farm.claim_task(worker.id) is None
    with pytest.raises(LeaseConflictError):
        await bus.farm.complete_task(
            task_id=finish_task.id,
            worker_id=worker.id,
            lease_epoch=c_finish.lease_epoch,
            succeeded=True,
            output_refs={"final_package": final_v1_sha},
        )

    upstream = await _read_blob(store, still_sha)
    assert upstream == still_bytes
    assert hashlib.sha256(upstream).hexdigest() == still_sha
    final_v2 = _FINISH.render(upstream, note="Tighten the end card")
    _final_v2_id, final_v2_sha = await _publish_asset(
        sessionmaker,
        store,
        order_id=order.id,
        claimed=c_rework,
        product_kind="final_package",
        data=final_v2,
        version_num=2,
    )
    await bus.farm.complete_task(
        task_id=c_rework.id,
        worker_id=worker.id,
        lease_epoch=c_rework.lease_epoch,
        succeeded=True,
        output_refs={"final_package": final_v2_sha},
    )

    assert final_v2_sha != final_v1_sha
    assert await _read_blob(store, final_v1_sha) == final_v1
    assert await _read_blob(store, still_sha) == still_bytes
    assert (await store.stat(still_sha)).bytes_size == len(still_bytes)
    async with sessionmaker() as session:
        assets = list(
            (
                await session.execute(
                    select(AssetVersionRow)
                    .where(AssetVersionRow.order_id == order.id)
                    .order_by(AssetVersionRow.product_kind, AssetVersionRow.version_num)
                )
            )
            .scalars()
            .all()
        )
    assert [
        (a.product_kind, a.version_num, a.produced_by_step_key, a.representations_json[0]["sha256"])
        for a in assets
    ] == [
        ("final_package", 1, "finish_step", final_v1_sha),
        ("final_package", 2, "finish_step", final_v2_sha),
        ("still_plate", 1, "still_step", still_sha),
    ]
