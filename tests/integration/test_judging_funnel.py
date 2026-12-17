from __future__ import annotations

import sys
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

import pytest
from pydantic_ai import ModelMessage, ModelResponse, ToolCallPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from lumen_studio.app.bus import CommandBus
from lumen_studio.domain.commands import (
    CreateStudioCmd,
    MarkOrderDeliveredCmd,
    SubmitOrderCmd,
    SubmitOrderStepInput,
    VerifiedActor,
)
from lumen_studio.domain.orders import DeliverableAssetRef, DeliverableSpec
from lumen_studio.domain.studio import StudioRevisionSpec
from lumen_studio.domain.types import (
    ActorKind,
    GateRejectedError,
    JudgeLayer,
    JudgeScope,
    OrderPriority,
    OrderStatus,
    StudioRole,
    TaskStatus,
    VerdictOutcome,
)
from lumen_studio.infra.agents import HeadlessCliExecutor, ModeAExecutor
from lumen_studio.infra.db.models import JobRow, OrderRow, QaVerdictRow, TaskRow
from lumen_studio.infra.judging import JudgingRequest


async def _seed_two_step_order(
    sessionmaker: async_sessionmaker[AsyncSession],
    *,
    idem_key: str,
) -> tuple[VerifiedActor, OrderRow]:
    bus = CommandBus(sessionmaker)
    human = VerifiedActor(actor_id="gishant", actor_kind=ActorKind.HUMAN, scopes=frozenset())
    agent = VerifiedActor(actor_id="showrunner", actor_kind=ActorKind.AGENT, scopes=frozenset())
    await bus.create_studio(
        human,
        CreateStudioCmd(
            slug="judge-script",
            display_name="Script Studio",
            engine_plugin="faceless-explainer",
            studio_role=StudioRole.GENERATOR,
            initial_revision=StudioRevisionSpec(
                studio_slug="judge-script",
                rev_num=1,
                studio_role=StudioRole.GENERATOR,
                consumes_products=["brief"],
                produces_products=["script_doc"],
            ),
        ),
    )
    await bus.create_studio(
        human,
        CreateStudioCmd(
            slug="judge-render",
            display_name="Render Studio",
            engine_plugin="faceless-explainer",
            studio_role=StudioRole.ASSEMBLER,
            initial_revision=StudioRevisionSpec(
                studio_slug="judge-render",
                rev_num=1,
                studio_role=StudioRole.ASSEMBLER,
                consumes_products=["script_doc"],
                produces_products=["final_package"],
            ),
        ),
    )
    order = await bus.submit_order(
        agent,
        SubmitOrderCmd(
            idempotency_key=idem_key,
            client_id="lumen-social",
            client_inputs=["brief"],
            steps=[
                SubmitOrderStepInput(
                    step_key="script",
                    studio_slug="judge-script",
                    required_capabilities=["cpu"],
                    slot_cost={"cpu": 1},
                ),
                SubmitOrderStepInput(
                    step_key="render",
                    studio_slug="judge-render",
                    depends_on=["script"],
                    required_capabilities=["cpu"],
                    slot_cost={"cpu": 1},
                ),
            ],
        ),
    )
    return agent, order


def _make_l2_model(payload: dict[str, object]) -> FunctionModel:
    async def _fn(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        _ = messages
        tool_name = info.output_tools[0].name
        return ModelResponse(parts=[ToolCallPart(tool_name=tool_name, args=payload)])

    return FunctionModel(_fn, model_name="gpt-4o-mini")


def _write_cli_stub(tmp_path: Path, name: str, script_body: str) -> list[str]:
    stub = tmp_path / name
    stub.write_text(script_body, encoding="utf-8")
    return [sys.executable, str(stub)]


@pytest.mark.asyncio
async def test_l1_blocks_ai_attribution_and_venue_mismatch_at_zero_tokens_and_triggers_p0_rework(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
    tmp_path: Path,
) -> None:
    _engine, sessionmaker = pg_db
    bus = CommandBus(sessionmaker)
    agent, order = await _seed_two_step_order(sessionmaker, idem_key="ord-l1-fail")

    # Complete script so render is promoted and both tasks have concrete states.
    worker = await bus.farm.register_worker(
        name="judge-worker",
        token_hash="th",
        os_platform="linux",
        capabilities=["cpu"],
        slots_total={"cpu": 2},
    )
    c1 = await bus.farm.claim_task(worker.id)
    assert c1 is not None and c1.step_key == "script"
    await bus.farm.complete_task(
        task_id=c1.id, worker_id=worker.id, lease_epoch=c1.lease_epoch, succeeded=True
    )
    c2 = await bus.farm.claim_task(worker.id)
    assert c2 is not None and c2.step_key == "render"
    await bus.farm.complete_task(
        task_id=c2.id, worker_id=worker.id, lease_epoch=c2.lease_epoch, succeeded=True
    )

    l2_calls = 0

    async def _never_l2(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        nonlocal l2_calls
        _ = (messages, info)
        l2_calls += 1
        return ModelResponse(parts=[])

    l3_marker = tmp_path / "l3_called.txt"
    l3_cmd = _write_cli_stub(
        tmp_path,
        "l3_never.py",
        f"import pathlib\npathlib.Path({str(l3_marker)!r}).write_text('called')\n",
    )

    media_ok = tmp_path / "cover.png"
    media_ok.write_bytes(b"png-bytes")

    pkg = DeliverableSpec(
        title="Generated by Gemini Market Alert",
        caption="Clean caption",
        assets=[DeliverableAssetRef(slot_role="cover", asset_version_id=uuid4(), sha256="a" * 64)],
    )
    res = await bus.evaluate_order_qa(
        agent,
        JudgingRequest(
            order_id=order.id,
            client_id="lumen-social",
            correlation_id="corr-l1",
            deliverable=pkg,
            attachments=[media_ok],
            prompt_venue="Chelsea Gallery",
            set_plate_venue="Apartment Entryway",
            idempotency_prefix="qa-l1",
        ),
        mode_a=ModeAExecutor(sessionmaker),
        mode_b=HeadlessCliExecutor(sessionmaker, binary_overrides={"agy": l3_cmd}),
        l2_model_override=FunctionModel(_never_l2, model_name="gpt-4o-mini"),
    )

    assert l2_calls == 0
    assert not l3_marker.exists()
    assert res.short_circuited_at == JudgeLayer.L1_DETERMINISTIC
    assert res.final_verdict.outcome == VerdictOutcome.REROLL
    assert len(res.final_verdict.defects) == 2
    assert res.rework_triggered is True
    assert len(res.rewound_task_ids) == 2

    async with sessionmaker() as session:
        ord_row = await session.get(OrderRow, order.id)
        t_script = await session.get(TaskRow, c1.id)
        assert ord_row is not None and ord_row.status == OrderStatus.REWORKING.value
        assert t_script is not None and t_script.priority == int(OrderPriority.P0)


@pytest.mark.asyncio
async def test_l2_triage_short_circuits_before_l3_and_routes_surgical_rework(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
    tmp_path: Path,
) -> None:
    _engine, sessionmaker = pg_db
    bus = CommandBus(sessionmaker)
    agent, order = await _seed_two_step_order(sessionmaker, idem_key="ord-l2-fail")

    media_ok = tmp_path / "cover.png"
    media_ok.write_bytes(b"png-bytes")
    l3_marker = tmp_path / "l3_l2short.txt"
    l3_cmd = _write_cli_stub(
        tmp_path,
        "l3_short.py",
        f"import pathlib\npathlib.Path({str(l3_marker)!r}).write_text('called')\n",
    )

    pkg = DeliverableSpec(
        title="Why Bond Yields Moved",
        caption="Clean economic context",
        assets=[DeliverableAssetRef(slot_role="cover", asset_version_id=uuid4(), sha256="b" * 64)],
    )
    res = await bus.evaluate_order_qa(
        agent,
        JudgingRequest(
            order_id=order.id,
            client_id="lumen-social",
            correlation_id="corr-l2",
            deliverable=pkg,
            attachments=[media_ok],
            idempotency_prefix="qa-l2",
        ),
        mode_b=HeadlessCliExecutor(sessionmaker, binary_overrides={"agy": l3_cmd}),
        l2_model_override=_make_l2_model(
            {
                "outcome": "surgical_rework",
                "defects": [
                    {
                        "where": "cover_9x16",
                        "what": "Top headline crosses YT Shorts safe zone",
                        "fix": "Move title block down 48px",
                        "route_to": "render",
                    }
                ],
                "summary": "Safe-zone violation on cover",
            }
        ),
    )

    assert not l3_marker.exists()
    assert res.short_circuited_at == JudgeLayer.L2_TRIAGE
    assert res.final_verdict.outcome == VerdictOutcome.SURGICAL_REWORK
    assert res.final_verdict.cost_usd > Decimal("0")
    assert res.rework_triggered is True
    assert len(res.rewound_task_ids) == 1

    async with sessionmaker() as session:
        verdicts = list(
            (await session.execute(select(QaVerdictRow).where(QaVerdictRow.order_id == order.id)))
            .scalars()
            .all()
        )
        assert len(verdicts) == 2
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
        assert by_step["render"].priority == int(OrderPriority.P0)
        assert by_step["render"].status == TaskStatus.PENDING.value


@pytest.mark.asyncio
async def test_full_funnel_l1_l2_l3_pass_unlocks_mark_order_delivered_with_delta_scope(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
    tmp_path: Path,
) -> None:
    _engine, sessionmaker = pg_db
    bus = CommandBus(sessionmaker)
    agent, order = await _seed_two_step_order(sessionmaker, idem_key="ord-l3-pass")

    video = tmp_path / "cut.mp4"
    video.write_bytes(b"mp4-content")
    l3_cmd = _write_cli_stub(
        tmp_path,
        "l3_pass.py",
        (
            'import json\nprint(json.dumps({"outcome": "pass", '
            '"defects": [], "summary": "Broadcast clean"}))\n'
        ),
    )

    vid_id = uuid4()
    prev_cov_id = uuid4()
    next_cov_id = uuid4()
    prev_pkg = DeliverableSpec(
        title="Clean Explainer",
        caption="Primary source verified",
        assets=[
            DeliverableAssetRef(slot_role="video_9x16", asset_version_id=vid_id, sha256="c" * 64),
            DeliverableAssetRef(
                slot_role="cover_9x16", asset_version_id=prev_cov_id, sha256="d" * 64
            ),
        ],
    )
    next_pkg = DeliverableSpec(
        title="Clean Explainer",
        caption="Primary source verified",
        assets=[
            DeliverableAssetRef(slot_role="video_9x16", asset_version_id=vid_id, sha256="c" * 64),
            DeliverableAssetRef(
                slot_role="cover_9x16", asset_version_id=next_cov_id, sha256="e" * 64
            ),
        ],
    )

    res = await bus.evaluate_order_qa(
        agent,
        JudgingRequest(
            order_id=order.id,
            client_id="lumen-social",
            correlation_id="corr-l3-pass",
            deliverable=next_pkg,
            prev_deliverable=prev_pkg,
            attachments=[video],
            idempotency_prefix="qa-pass",
        ),
        mode_b=HeadlessCliExecutor(sessionmaker, binary_overrides={"agy": l3_cmd}),
        l2_model_override=_make_l2_model({"outcome": "pass", "defects": [], "summary": "ok"}),
    )

    assert res.short_circuited_at is None
    assert len(res.persisted_verdict_ids) == 3
    assert res.final_verdict.layer == JudgeLayer.L3_MULTIMODAL
    assert res.final_verdict.scope == JudgeScope.COVER_ONLY
    assert res.final_verdict.outcome == VerdictOutcome.PASS
    assert res.rework_triggered is False

    deliverable = await bus.mark_order_delivered(
        agent,
        MarkOrderDeliveredCmd(
            order_id=order.id,
            title=next_pkg.title,
            caption=next_pkg.caption,
            assets=next_pkg.assets,
            qa_verdict_id=res.final_verdict_id,
            cost_receipt={"total_usd": "0.01"},
        ),
    )
    assert deliverable.version_num == 1


@pytest.mark.asyncio
async def test_l3_infra_fault_records_infra_verdict_and_fails_closed_without_burning_rework(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
    tmp_path: Path,
) -> None:
    _engine, sessionmaker = pg_db
    bus = CommandBus(sessionmaker)
    agent, order = await _seed_two_step_order(sessionmaker, idem_key="ord-l3-infra")

    video = tmp_path / "cut.mp4"
    video.write_bytes(b"mp4-content")
    l3_fail_cmd = _write_cli_stub(
        tmp_path,
        "l3_infra.py",
        "import sys\nsys.stderr.write('503 Service Unavailable')\nsys.exit(1)\n",
    )

    pkg = DeliverableSpec(
        title="Clean Explainer",
        caption="Primary source verified",
        assets=[
            DeliverableAssetRef(
                slot_role="video_9x16",
                asset_version_id=uuid4(),
                sha256="f" * 64,
            )
        ],
    )
    res = await bus.evaluate_order_qa(
        agent,
        JudgingRequest(
            order_id=order.id,
            client_id="lumen-social",
            correlation_id="corr-l3-infra",
            deliverable=pkg,
            attachments=[video],
            idempotency_prefix="qa-l3-infra",
        ),
        mode_b=HeadlessCliExecutor(sessionmaker, binary_overrides={"agy": l3_fail_cmd}),
        l2_model_override=_make_l2_model({"outcome": "pass", "defects": [], "summary": "ok"}),
    )

    assert res.final_verdict.layer == JudgeLayer.L3_MULTIMODAL
    assert res.final_verdict.outcome == VerdictOutcome.INFRA_FAULT
    assert res.rework_triggered is False
    assert res.rewound_task_ids == []

    with pytest.raises(GateRejectedError, match="not passing"):
        await bus.mark_order_delivered(
            agent,
            MarkOrderDeliveredCmd(
                order_id=order.id,
                title=pkg.title,
                caption=pkg.caption,
                assets=pkg.assets,
                qa_verdict_id=res.final_verdict_id,
            ),
        )
