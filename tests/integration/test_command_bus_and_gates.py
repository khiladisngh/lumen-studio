from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import jwt
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from lumen_studio.app.bus import CommandBus
from lumen_studio.domain.commands import (
    ApproveSpendCmd,
    CreateStudioCmd,
    MarkOrderDeliveredCmd,
    SubmitOrderCmd,
    SubmitOrderStepInput,
    SubmitReworkCmd,
    VerifiedActor,
)
from lumen_studio.domain.orders import (
    DeliverableAssetRef,
    DeliverableSpec,
    compute_deliverable_digest,
)
from lumen_studio.domain.studio import StudioRevisionSpec
from lumen_studio.domain.types import (
    ActorKind,
    GateRejectedError,
    HumanGateScope,
    JudgeLayer,
    JudgeScope,
    OrderPriority,
    OrderStatus,
    RecipeValidationError,
    StudioRole,
    TaskStatus,
    VerdictOutcome,
)
from lumen_studio.infra.auth.tokens import TokenService
from lumen_studio.infra.db.models import (
    AssetVersionRow,
    EventRow,
    JobRow,
    OrderDeliverableRow,
    OrderRow,
    QaVerdictRow,
    TaskDepRow,
    TaskRow,
)


def test_token_service_refuses_human_scopes_for_agent_and_worker_tokens() -> None:
    secret = "unit-test-jwt-secret-minimum-32-chars-ok!!"
    tokens = TokenService(secret)

    with pytest.raises(GateRejectedError):
        tokens.issue_agent_token(
            "showrunner-agent",
            scopes=["orders:write", HumanGateScope.APPROVE_SPEND.value],
        )

    with pytest.raises(GateRejectedError):
        tokens.issue_worker_token(
            "andromeda",
            scopes=[HumanGateScope.APPROVE_SPEND.value],
        )

    # Forged agent token smuggling a human scope MUST fail verification!
    forged = jwt.encode(
        {
            "sub": "rogue-agent",
            "actor_kind": ActorKind.AGENT.value,
            "scopes": [HumanGateScope.APPROVE_SPEND.value],
            "exp": datetime.now(UTC) + timedelta(minutes=10),
        },
        secret,
        algorithm="HS256",
    )
    with pytest.raises(GateRejectedError):
        tokens.verify_token(forged)

    human_jwt = tokens.issue_human_token(
        "gishant",
        scopes=[HumanGateScope.APPROVE_SPEND.value, "orders:write"],
    )
    verified = tokens.verify_token(human_jwt)
    assert verified.actor_kind == ActorKind.HUMAN
    assert verified.has_human_scope(HumanGateScope.APPROVE_SPEND)

    agent_jwt = tokens.issue_agent_token("planner-agent", scopes=["orders:write", "studios:read"])
    verified_agent = tokens.verify_token(agent_jwt)
    assert verified_agent.actor_kind == ActorKind.AGENT
    assert not verified_agent.has_human_scope(HumanGateScope.APPROVE_SPEND)


async def _seed_two_studios(bus: CommandBus, actor: VerifiedActor) -> None:
    await bus.create_studio(
        actor,
        CreateStudioCmd(
            slug="synthetic-still",
            display_name="Synthetic Still Studio",
            engine_plugin="synthetic-still",
            studio_role=StudioRole.GENERATOR,
            initial_revision=StudioRevisionSpec(
                studio_slug="synthetic-still",
                rev_num=1,
                studio_role=StudioRole.GENERATOR,
                consumes_products=["brief"],
                produces_products=["still_2k", "cover"],
            ),
        ),
    )
    await bus.create_studio(
        actor,
        CreateStudioCmd(
            slug="synthetic-finishing",
            display_name="Synthetic Finishing Studio",
            engine_plugin="synthetic-finishing",
            studio_role=StudioRole.ASSEMBLER,
            initial_revision=StudioRevisionSpec(
                studio_slug="synthetic-finishing",
                rev_num=1,
                studio_role=StudioRole.ASSEMBLER,
                consumes_products=["still_2k", "cover"],
                produces_products=["final_package"],
            ),
        ),
    )


@pytest.mark.asyncio
async def test_submit_order_expands_multi_studio_recipe_into_cross_studio_task_deps(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    bus = CommandBus(sessionmaker)
    human = VerifiedActor(
        actor_id="gishant",
        actor_kind=ActorKind.HUMAN,
        scopes=frozenset({"studios:write", HumanGateScope.APPROVE_SPEND.value}),
    )
    agent = VerifiedActor(
        actor_id="showrunner",
        actor_kind=ActorKind.AGENT,
        scopes=frozenset({"orders:write"}),
    )
    await _seed_two_studios(bus, human)

    cmd = SubmitOrderCmd(
        idempotency_key="order-multi-001",
        client_id="lumen-social",
        external_ref="slot-2026-12-18-01",
        priority=OrderPriority.P1,
        client_inputs=["brief"],
        steps=[
            SubmitOrderStepInput(
                step_key="finish_step",
                studio_slug="synthetic-finishing",
                depends_on=["still_step"],
                required_capabilities=["cpu"],
                slot_cost={"cpu": 1},
            ),
            SubmitOrderStepInput(
                step_key="still_step",
                studio_slug="synthetic-still",
                depends_on=[],
                required_capabilities=["gpu"],
                slot_cost={"gpu": 1},
            ),
        ],
    )
    order = await bus.submit_order(agent, cmd)
    dup = await bus.submit_order(agent, cmd)
    assert dup.id == order.id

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
        assert len(by_step) == 2
        assert by_step["still_step"].status == TaskStatus.QUEUED.value
        assert by_step["finish_step"].status == TaskStatus.PENDING.value

        deps = list((await session.execute(select(TaskDepRow))).scalars().all())
        assert len(deps) == 1
        assert deps[0].task_id == by_step["finish_step"].id
        assert deps[0].depends_on_task_id == by_step["still_step"].id

        ev_types = list((await session.execute(select(EventRow.event_type))).scalars().all())
        assert "order.submitted" in ev_types


@pytest.mark.asyncio
async def test_submit_rework_rewinds_only_target_step_and_preserves_upstream_assets(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    bus = CommandBus(sessionmaker)
    human = VerifiedActor(actor_id="gishant", actor_kind=ActorKind.HUMAN, scopes=frozenset())
    agent = VerifiedActor(actor_id="showrunner", actor_kind=ActorKind.AGENT, scopes=frozenset())
    await _seed_two_studios(bus, human)

    order = await bus.submit_order(
        agent,
        SubmitOrderCmd(
            idempotency_key="order-rw-001",
            client_id="lumen-social",
            client_inputs=["brief"],
            steps=[
                SubmitOrderStepInput(
                    step_key="still_step",
                    studio_slug="synthetic-still",
                    required_capabilities=["cpu"],
                    slot_cost={"cpu": 1},
                ),
                SubmitOrderStepInput(
                    step_key="finish_step",
                    studio_slug="synthetic-finishing",
                    depends_on=["still_step"],
                    required_capabilities=["cpu"],
                    slot_cost={"cpu": 1},
                ),
            ],
        ),
    )

    w = await bus.farm.register_worker(
        name="worker-1",
        token_hash="th",
        os_platform="linux",
        capabilities=["cpu"],
        slots_total={"cpu": 2},
    )
    c1 = await bus.farm.claim_task(w.id)
    assert c1 is not None and c1.step_key == "still_step"
    still_asset_id = uuid4()
    async with sessionmaker() as session, session.begin():
        session.add(
            AssetVersionRow(
                id=still_asset_id,
                order_id=order.id,
                produced_by_step_key="still_step",
                product_kind="still_2k",
                version_num=1,
                is_hero=True,
                representations_json=[
                    {"role": "still", "sha256": "a" * 64, "bytes_size": 100, "mime": "image/png"}
                ],
                created_by_task_id=c1.id,
            )
        )
    await bus.farm.complete_task(
        task_id=c1.id, worker_id=w.id, lease_epoch=c1.lease_epoch, succeeded=True
    )

    c2 = await bus.farm.claim_task(w.id)
    assert c2 is not None and c2.step_key == "finish_step"
    await bus.farm.complete_task(
        task_id=c2.id, worker_id=w.id, lease_epoch=c2.lease_epoch, succeeded=True
    )

    rewound = await bus.submit_rework(
        agent,
        SubmitReworkCmd(
            order_id=order.id,
            target_step_key="finish_step",
            note="Tighten cover crop",
            idempotency_key="rw-001",
        ),
    )
    assert len(rewound) == 1

    async with sessionmaker() as session:
        t_still = await session.get(TaskRow, c1.id)
        t_finish = await session.get(TaskRow, c2.id)
        ord_row = await session.get(OrderRow, order.id)
        preserved = await session.get(AssetVersionRow, still_asset_id)
        assert t_still is not None and t_still.status == TaskStatus.SUCCEEDED.value
        assert t_finish is not None and t_finish.status == TaskStatus.QUEUED.value
        assert ord_row is not None and ord_row.status == OrderStatus.REWORKING.value
        assert preserved is not None


@pytest.mark.asyncio
async def test_approve_spend_enforces_human_actor_and_strict_bool(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    bus = CommandBus(sessionmaker)
    human = VerifiedActor(
        actor_id="gishant",
        actor_kind=ActorKind.HUMAN,
        scopes=frozenset({HumanGateScope.APPROVE_SPEND.value}),
    )
    agent = VerifiedActor(
        actor_id="showrunner",
        actor_kind=ActorKind.AGENT,
        scopes=frozenset(
            {HumanGateScope.APPROVE_SPEND.value}
        ),  # even if injected, agent actor rejected!
    )
    await _seed_two_studios(bus, human)

    order = await bus.submit_order(
        agent,
        SubmitOrderCmd(
            idempotency_key="order-spend-001",
            client_id="lumen-social",
            client_inputs=["brief"],
            steps=[
                SubmitOrderStepInput(
                    step_key="still_step",
                    studio_slug="synthetic-still",
                    required_capabilities=["cpu"],
                    slot_cost={"cpu": 1},
                )
            ],
            requires_paid_spend=True,
            max_usd=Decimal("0.40"),
        ),
    )
    assert order.status == OrderStatus.WAITING_SPEND_APPROVAL.value

    with pytest.raises(TypeError):
        ApproveSpendCmd(order_id=order.id, approved="false")  # type: ignore[arg-type]

    with pytest.raises(GateRejectedError):
        await bus.approve_spend(agent, ApproveSpendCmd(order_id=order.id, approved=True))

    approved = await bus.approve_spend(
        human, ApproveSpendCmd(order_id=order.id, approved=True, note="ok up to $0.40")
    )
    assert approved.status == OrderStatus.QUEUED.value
    assert approved.spend_approved_by_actor == "gishant"


@pytest.mark.asyncio
async def test_mark_order_delivered_rejects_unavailable_infra_fault_and_mismatched_sha256(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    bus = CommandBus(sessionmaker)
    human = VerifiedActor(actor_id="gishant", actor_kind=ActorKind.HUMAN, scopes=frozenset())
    agent = VerifiedActor(actor_id="showrunner", actor_kind=ActorKind.AGENT, scopes=frozenset())
    await _seed_two_studios(bus, human)

    order = await bus.submit_order(
        agent,
        SubmitOrderCmd(
            idempotency_key="order-deliv-001",
            client_id="lumen-social",
            client_inputs=["brief"],
            steps=[
                SubmitOrderStepInput(
                    step_key="still_step",
                    studio_slug="synthetic-still",
                    required_capabilities=["cpu"],
                    slot_cost={"cpu": 1},
                )
            ],
        ),
    )

    asset_id = uuid4()
    sha = "d" * 64
    assets = [DeliverableAssetRef(slot_role="cover", asset_version_id=asset_id, sha256=sha)]
    pkg = DeliverableSpec(title="Rates Shift", caption="Clean breakdown", assets=assets)
    exact_digest = compute_deliverable_digest(pkg)

    bad_verdict_id = uuid4()
    stale_verdict_id = uuid4()
    pass_verdict_id = uuid4()
    async with sessionmaker() as session, session.begin():
        session.add_all(
            [
                QaVerdictRow(
                    id=bad_verdict_id,
                    order_id=order.id,
                    package_digest_sha256=exact_digest,
                    layer=JudgeLayer.L3_MULTIMODAL.value,
                    scope=JudgeScope.FULL.value,
                    verdict=VerdictOutcome.INFRA_FAULT.value,
                ),
                QaVerdictRow(
                    id=stale_verdict_id,
                    order_id=order.id,
                    package_digest_sha256="0" * 64,
                    layer=JudgeLayer.L3_MULTIMODAL.value,
                    scope=JudgeScope.FULL.value,
                    verdict=VerdictOutcome.PASS.value,
                ),
                QaVerdictRow(
                    id=pass_verdict_id,
                    order_id=order.id,
                    package_digest_sha256=exact_digest,
                    layer=JudgeLayer.L3_MULTIMODAL.value,
                    scope=JudgeScope.FULL.value,
                    verdict=VerdictOutcome.PASS.value,
                ),
            ]
        )

    for rejected_id in (bad_verdict_id, stale_verdict_id, uuid4()):
        with pytest.raises(GateRejectedError):
            await bus.mark_order_delivered(
                agent,
                MarkOrderDeliveredCmd(
                    order_id=order.id,
                    title="Rates Shift",
                    caption="Clean breakdown",
                    assets=assets,
                    qa_verdict_id=rejected_id,
                ),
            )

    deliverable = await bus.mark_order_delivered(
        agent,
        MarkOrderDeliveredCmd(
            order_id=order.id,
            title="Rates Shift",
            caption="Clean breakdown",
            assets=assets,
            qa_verdict_id=pass_verdict_id,
            cost_receipt={"total_usd": "0.02"},
        ),
    )
    assert deliverable.content_digest_sha256 == exact_digest
    async with sessionmaker() as session:
        ord_row = await session.get(OrderRow, order.id)
        deliv_row = await session.get(OrderDeliverableRow, deliverable.id)
        assert ord_row is not None and ord_row.status == OrderStatus.DELIVERED.value
        assert deliv_row is not None and deliv_row.version_num == 1


@pytest.mark.asyncio
async def test_command_bus_rolls_back_atomically_on_invalid_recipe(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    bus = CommandBus(sessionmaker)
    human = VerifiedActor(actor_id="gishant", actor_kind=ActorKind.HUMAN, scopes=frozenset())
    agent = VerifiedActor(actor_id="showrunner", actor_kind=ActorKind.AGENT, scopes=frozenset())
    await _seed_two_studios(bus, human)

    with pytest.raises(RecipeValidationError):
        await bus.submit_order(
            agent,
            SubmitOrderCmd(
                idempotency_key="order-bad-recipe",
                client_id="lumen-social",
                client_inputs=[],  # missing required "still_2k", "cover"
                steps=[
                    SubmitOrderStepInput(
                        step_key="finish_step",
                        studio_slug="synthetic-finishing",
                    )
                ],
            ),
        )

    async with sessionmaker() as session:
        orders_cnt = list((await session.execute(select(OrderRow))).scalars().all())
        jobs_cnt = list((await session.execute(select(JobRow))).scalars().all())
        events = [e.event_type for e in (await session.execute(select(EventRow))).scalars().all()]
        assert orders_cnt == []
        assert jobs_cnt == []
        assert "order.submitted" not in events
