from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from lumen_studio.domain.types import (
    FaultDomain,
    JobKind,
    LeaseConflictError,
    OrderPriority,
    OrderStatus,
    TaskStatus,
    WorkerStatus,
)
from lumen_studio.infra.db.models import OrderRow, TaskRow
from lumen_studio.infra.farm.orchestrator import PgFarmOrchestrator, TaskSpec


async def _seed_order(sessionmaker: async_sessionmaker[AsyncSession]) -> UUID:
    order_id = uuid4()
    async with sessionmaker() as session:
        session.add(
            OrderRow(
                id=order_id,
                idempotency_key=f"ord-{order_id}",
                client_id="lumen-social",
                priority=OrderPriority.P2.value,
                context_snapshot_json={},
                recipe_snapshot_json={},
                budget_cap_json={"max_usd": str(Decimal("0.00"))},
                status=OrderStatus.RUNNING.value,
            )
        )
        await session.commit()
    return order_id


@pytest.mark.asyncio
async def test_zombie_completion_old_lease_epoch_returns_409_conflict(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    orch = PgFarmOrchestrator(sessionmaker)
    order_id = await _seed_order(sessionmaker)

    w_zombie = await orch.register_worker(
        name="andromeda-zombie",
        token_hash="h1",
        os_platform="windows",
        capabilities=["gpu:rtx3070"],
        slots_total={"gpu": 1, "cpu": 2},
    )
    w_healthy = await orch.register_worker(
        name="gpu-healthy",
        token_hash="h2",
        os_platform="linux",
        capabilities=["gpu:rtx3070"],
        slots_total={"gpu": 1, "cpu": 2},
    )

    t_id = uuid4()
    await orch.enqueue_job(
        order_id=order_id,
        job_kind=JobKind.PRODUCE,
        priority=OrderPriority.P1,
        correlation_id="corr-zombie",
        tasks=[
            TaskSpec(
                id=t_id,
                step_key="render",
                stage_key="render",
                task_type="render_3d",
                required_capabilities=["gpu:rtx3070"],
                slot_cost={"gpu": 1},
                idempotency_key=f"t-{t_id}",
            )
        ],
        deps=[],
    )

    claimed_1 = await orch.claim_task(w_zombie.id, lease_ttl_s=1)
    assert claimed_1 is not None and claimed_1.lease_epoch == 1

    # Simulate time advancing +60s where healthy worker keeps heartbeating and zombie drops.
    future = datetime.now(UTC) + timedelta(seconds=60)
    await orch.heartbeat_worker(
        w_healthy.id,
        status=WorkerStatus.AWAKE,
        active_task_epochs={},
        now=future,
    )
    reap = await orch.reap_stale_leases_and_park_offline(now=future, heartbeat_timeout_s=30)
    assert reap.requeued_tasks == 1

    # Healthy worker re-claims -> gets lease_epoch == 2
    claimed_2 = await orch.claim_task(w_healthy.id, lease_ttl_s=60, now=future)
    assert claimed_2 is not None and claimed_2.lease_epoch == 2

    # Zombie wakes up and tries to complete with stale epoch=1 -> MUST raise LeaseConflictError!
    with pytest.raises(LeaseConflictError):
        await orch.complete_task(
            task_id=t_id,
            worker_id=w_zombie.id,
            lease_epoch=1,
            succeeded=True,
            output_refs={"rogue": "overwrite"},
        )

    # Healthy worker finishes cleanly with epoch=2
    await orch.complete_task(
        task_id=t_id,
        worker_id=w_healthy.id,
        lease_epoch=2,
        succeeded=True,
        output_refs={"sha256": "a" * 64},
    )
    async with sessionmaker() as session:
        row = await session.get(TaskRow, t_id)
        assert row is not None
        assert row.status == TaskStatus.SUCCEEDED.value
        assert row.output_refs == {"sha256": "a" * 64}


@pytest.mark.asyncio
async def test_capability_routing_parks_when_gpu_offline_and_wakes_on_join(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    orch = PgFarmOrchestrator(sessionmaker)
    order_id = await _seed_order(sessionmaker)

    w_cpu = await orch.register_worker(
        name="pinwheel-cpu",
        token_hash="h-cpu",
        os_platform="linux",
        capabilities=["cpu", "audio"],
        slots_total={"cpu": 4},
    )
    t_gpu = uuid4()
    await orch.enqueue_job(
        order_id=order_id,
        job_kind=JobKind.PRODUCE,
        priority=OrderPriority.P2,
        correlation_id="corr-cap",
        tasks=[
            TaskSpec(
                id=t_gpu,
                step_key="render",
                stage_key="render",
                task_type="hyperframes",
                required_capabilities=["gpu:rtx3070"],
                slot_cost={"gpu": 1},
                idempotency_key=f"t-{t_gpu}",
            )
        ],
        deps=[],
    )

    assert await orch.claim_task(w_cpu.id) is None
    report = await orch.reap_stale_leases_and_park_offline(
        now=datetime.now(UTC), heartbeat_timeout_s=30
    )
    assert report.parked_tasks == 1
    async with sessionmaker() as session:
        row = await session.get(TaskRow, t_gpu)
        assert row is not None
        assert row.status == TaskStatus.WAITING_FOR_CAPABILITY.value
        assert row.attempt == 0

    w_gpu = await orch.register_worker(
        name="andromeda-gpu",
        token_hash="h-gpu",
        os_platform="windows",
        capabilities=["gpu:rtx3070", "hyperframes"],
        slots_total={"gpu": 1, "cpu": 4},
    )
    claimed = await orch.claim_task(w_gpu.id)
    assert claimed is not None and claimed.id == t_gpu


@pytest.mark.asyncio
async def test_blocklist_threshold_3_routes_task_away_from_broken_node(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    orch = PgFarmOrchestrator(sessionmaker)
    order_id = await _seed_order(sessionmaker)

    w_bad = await orch.register_worker(
        name="bad-node",
        token_hash="hb",
        os_platform="windows",
        capabilities=["render"],
        slots_total={"cpu": 2},
    )
    w_good = await orch.register_worker(
        name="good-node",
        token_hash="hg",
        os_platform="linux",
        capabilities=["render"],
        slots_total={"cpu": 2},
    )

    t_id = uuid4()
    await orch.enqueue_job(
        order_id=order_id,
        job_kind=JobKind.PRODUCE,
        priority=OrderPriority.P2,
        correlation_id="corr-blk",
        tasks=[
            TaskSpec(
                id=t_id,
                step_key="craft",
                stage_key="craft",
                task_type="blender_render",
                required_capabilities=["render"],
                slot_cost={"cpu": 1},
                idempotency_key=f"t-{t_id}",
            )
        ],
        deps=[],
    )

    for _ in range(3):
        c = await orch.claim_task(w_bad.id)
        assert c is not None
        await orch.complete_task(
            task_id=t_id,
            worker_id=w_bad.id,
            lease_epoch=c.lease_epoch,
            succeeded=False,
            fault_domain=FaultDomain.INFRA,
        )

    # Fourth claim from w_bad MUST return None; w_good picks it up immediately with attempt == 0!
    assert await orch.claim_task(w_bad.id) is None
    good_claim = await orch.claim_task(w_good.id)
    assert good_claim is not None and good_claim.attempt == 0


@pytest.mark.asyncio
async def test_resource_gate_pauses_only_matching_capability(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    orch = PgFarmOrchestrator(sessionmaker)
    order_id = await _seed_order(sessionmaker)

    w = await orch.register_worker(
        name="pinwheel-local",
        token_hash="hw",
        os_platform="linux",
        capabilities=["flow:profile-main", "audio"],
        slots_total={"cpu": 4},
    )

    t_flow = uuid4()
    t_audio = uuid4()
    await orch.enqueue_job(
        order_id=order_id,
        job_kind=JobKind.PRODUCE,
        priority=OrderPriority.P2,
        correlation_id="corr-gate",
        tasks=[
            TaskSpec(
                id=t_flow,
                step_key="gen",
                stage_key="flow",
                task_type="flow_i2i",
                required_capabilities=["flow:profile-main"],
                slot_cost={"cpu": 1},
                idempotency_key=f"t-{t_flow}",
            ),
            TaskSpec(
                id=t_audio,
                step_key="mix",
                stage_key="audio",
                task_type="audiokit_mix",
                required_capabilities=["audio"],
                slot_cost={"cpu": 1},
                idempotency_key=f"t-{t_audio}",
            ),
        ],
        deps=[],
    )

    await orch.set_resource_gate(
        capability="flow:profile-main",
        paused=True,
        paused_until=datetime.now(UTC) + timedelta(minutes=35),
        reason="WAF cooldown",
        actor="system",
    )

    # Audio claims cleanly even while Flow is paused.
    c1 = await orch.claim_task(w.id)
    assert c1 is not None and c1.id == t_audio
    assert await orch.claim_task(w.id) is None

    # Unpausing Flow immediately unlocks t_flow.
    await orch.set_resource_gate(
        capability="flow:profile-main",
        paused=False,
        paused_until=None,
        reason="cooldown elapsed",
        actor="system",
    )
    c2 = await orch.claim_task(w.id)
    assert c2 is not None and c2.id == t_flow


@pytest.mark.asyncio
async def test_p0_requests_preemption_on_p2_task(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    orch = PgFarmOrchestrator(sessionmaker)
    order_id = await _seed_order(sessionmaker)

    w = await orch.register_worker(
        name="andromeda-nimby",
        token_hash="ha",
        os_platform="windows",
        capabilities=["gpu"],
        slots_total={"gpu": 1},
    )

    t_p2 = uuid4()
    t_p0 = uuid4()
    await orch.enqueue_job(
        order_id=order_id,
        job_kind=JobKind.PRODUCE,
        priority=OrderPriority.P2,
        correlation_id="corr-p2",
        tasks=[
            TaskSpec(
                id=t_p2,
                step_key="bg",
                stage_key="render",
                task_type="render",
                required_capabilities=["gpu"],
                slot_cost={"gpu": 1},
                idempotency_key=f"t-{t_p2}",
            )
        ],
        deps=[],
    )
    c_p2 = await orch.claim_task(w.id)
    assert c_p2 is not None

    await orch.enqueue_job(
        order_id=order_id,
        job_kind=JobKind.REWORK,
        priority=OrderPriority.P0,
        correlation_id="corr-p0",
        tasks=[
            TaskSpec(
                id=t_p0,
                step_key="rework",
                stage_key="edit",
                task_type="surgical_edit",
                required_capabilities=["gpu"],
                slot_cost={"gpu": 1},
                idempotency_key=f"t-{t_p0}",
            )
        ],
        deps=[],
    )

    ack = await orch.heartbeat_worker(
        w.id,
        status=WorkerStatus.AWAKE,
        active_task_epochs={t_p2: c_p2.lease_epoch},
    )
    assert t_p2 in ack.preempt_task_ids


@pytest.mark.asyncio
async def test_rewind_from_stage_resets_only_downstream_preserving_upstream(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    orch = PgFarmOrchestrator(sessionmaker)
    order_id = await _seed_order(sessionmaker)
    w = await orch.register_worker(
        name="all-caps",
        token_hash="hc",
        os_platform="linux",
        capabilities=["cpu"],
        slots_total={"cpu": 4},
    )

    t1, t2, t3 = uuid4(), uuid4(), uuid4()
    job_id = await orch.enqueue_job(
        order_id=order_id,
        job_kind=JobKind.PRODUCE,
        priority=OrderPriority.P2,
        correlation_id="corr-rw",
        tasks=[
            TaskSpec(
                id=t1,
                step_key="script",
                stage_key="script",
                task_type="script",
                required_capabilities=["cpu"],
                slot_cost={"cpu": 1},
                idempotency_key=f"t-{t1}",
            ),
            TaskSpec(
                id=t2,
                step_key="render",
                stage_key="render",
                task_type="render",
                required_capabilities=["cpu"],
                slot_cost={"cpu": 1},
                idempotency_key=f"t-{t2}",
            ),
            TaskSpec(
                id=t3,
                step_key="comp",
                stage_key="comp",
                task_type="comp",
                required_capabilities=["cpu"],
                slot_cost={"cpu": 1},
                idempotency_key=f"t-{t3}",
            ),
        ],
        deps=[(t2, t1), (t3, t2)],
    )

    for expected_id in (t1, t2, t3):
        c = await orch.claim_task(w.id)
        assert c is not None and c.id == expected_id
        await orch.complete_task(
            task_id=expected_id,
            worker_id=w.id,
            lease_epoch=c.lease_epoch,
            succeeded=True,
        )

    reset_ids = await orch.rewind_from_stage(job_id=job_id, stage_key="render")
    assert set(reset_ids) == {t2, t3}
    async with sessionmaker() as session:
        r1 = await session.get(TaskRow, t1)
        r2 = await session.get(TaskRow, t2)
        r3 = await session.get(TaskRow, t3)
        assert r1 is not None and r1.status == TaskStatus.SUCCEEDED.value
        assert r2 is not None and r2.status == TaskStatus.QUEUED.value
        assert r3 is not None and r3.status == TaskStatus.PENDING.value


@pytest.mark.asyncio
async def test_pg19_repack_concurrently_succeeds(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    engine, sessionmaker = pg_db
    orch = PgFarmOrchestrator(sessionmaker)
    await orch.repack_queue_tables(engine)
    async with sessionmaker() as session:
        cnt = (await session.execute(text("SELECT count(*) FROM tasks"))).scalar_one()
        assert cnt == 0
