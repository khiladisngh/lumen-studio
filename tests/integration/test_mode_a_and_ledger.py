from __future__ import annotations

import asyncio
from decimal import Decimal

import pytest
from httpx import ASGITransport, AsyncClient
from pydantic import BaseModel
from pydantic_ai import ModelMessage, ModelResponse, ToolCallPart, UserPromptPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.usage import RunUsage
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from lumen_studio.app.bus import CommandBus
from lumen_studio.domain.commands import (
    CreateStudioCmd,
    SubmitOrderCmd,
    SubmitOrderStepInput,
    VerifiedActor,
)
from lumen_studio.domain.studio import StudioRevisionSpec
from lumen_studio.domain.types import (
    ActorKind,
    GateRejectedError,
    ReservationState,
    StudioRole,
)
from lumen_studio.infra.agents import ModeACallSpec, ModeAExecutor
from lumen_studio.infra.auth.tokens import TokenService
from lumen_studio.infra.config import Settings
from lumen_studio.infra.db.models import OrderRow
from lumen_studio.infra.db.repositories import UnitOfWork
from lumen_studio.surfaces.api.main import create_app


class _ResearchBrief(BaseModel):
    hook: str
    facts: list[str]


async def _seed_studio_and_order(
    sessionmaker: async_sessionmaker[AsyncSession],
    *,
    idem_key: str,
) -> tuple[str, OrderRow]:
    bus = CommandBus(sessionmaker)
    human = VerifiedActor(actor_id="gishant", actor_kind=ActorKind.HUMAN, scopes=frozenset())
    agent = VerifiedActor(actor_id="showrunner", actor_kind=ActorKind.AGENT, scopes=frozenset())
    await bus.create_studio(
        human,
        CreateStudioCmd(
            slug="intel-desk",
            display_name="Intel Desk",
            engine_plugin="faceless-explainer",
            studio_role=StudioRole.TURNKEY,
            initial_revision=StudioRevisionSpec(
                studio_slug="intel-desk",
                rev_num=1,
                studio_role=StudioRole.TURNKEY,
                consumes_products=["brief"],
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
                    step_key="research",
                    studio_slug="intel-desk",
                    required_capabilities=["cpu"],
                    slot_cost={"cpu": 1},
                )
            ],
        ),
    )
    return "intel-desk", order


def _make_brief_model(hook_text: str = "Rate hike trap") -> FunctionModel:
    async def _respond(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        _ = messages
        tool_name = info.output_tools[0].name
        return ModelResponse(
            parts=[
                ToolCallPart(
                    tool_name=tool_name,
                    args={"hook": hook_text, "facts": ["Verified primary source fact"]},
                )
            ]
        )

    return FunctionModel(_respond, model_name="gpt-4o-mini")


@pytest.mark.asyncio
async def test_mode_a_two_phase_reserve_settle_and_genai_prices_accounting(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
    pg_settings: Settings,
) -> None:
    _engine, sessionmaker = pg_db
    _slug, order = await _seed_studio_and_order(sessionmaker, idem_key="ord-modea-1")
    executor = ModeAExecutor(sessionmaker, settings=pg_settings)

    spec = ModeACallSpec(
        correlation_id="corr-modea-1",
        client_id="lumen-social",
        order_id=order.id,
        role_name="research",
        provider="openai",
        model_id="gpt-4o-mini",
        prompt="Summarize inflation prints",
        idempotency_key="ledger-modea-1",
        estimated_reserve_usd=Decimal("0.050000"),
        order_max_usd=Decimal("0.500000"),
    )
    res = await executor.run_structured(
        spec,
        _ResearchBrief,
        model_override=_make_brief_model(),
    )

    assert res.output.hook == "Rate hike trap"
    assert res.reservation_state == ReservationState.SETTLED.value
    assert res.input_tokens > 0
    assert res.output_tokens > 0
    assert res.cost_usd > Decimal("0")

    bus = CommandBus(sessionmaker)
    costs = await bus.get_order_costs(order.id)
    assert costs["total_usd"] == str(res.cost_usd)
    entries = costs["entries"]
    assert isinstance(entries, list) and len(entries) == 1

    tokens = TokenService(pg_settings.jwt_secret.get_secret_value())
    agent_token = tokens.issue_agent_token("showrunner", scopes=["orders:read"])
    api_app = create_app(pg_settings)
    async with (
        api_app.router.lifespan_context(api_app),
        AsyncClient(
            transport=ASGITransport(app=api_app),
            base_url="http://test",
        ) as client,
    ):
        resp = await client.get(
            f"/api/v1/orders/{order.id}/costs",
            headers={"Authorization": f"Bearer {agent_token}"},
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["total_usd"] == str(res.cost_usd)

    with pytest.raises(GateRejectedError, match="already finalized"):
        await executor.run_structured(
            spec,
            _ResearchBrief,
            model_override=_make_brief_model(),
        )


@pytest.mark.asyncio
async def test_mode_a_voids_reservation_on_provider_failure(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    _slug, order = await _seed_studio_and_order(sessionmaker, idem_key="ord-modea-fail")
    executor = ModeAExecutor(sessionmaker)

    async def _boom(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        _ = (messages, info)
        raise RuntimeError("upstream 503 overloaded")

    spec = ModeACallSpec(
        correlation_id="corr-modea-fail",
        client_id="lumen-social",
        order_id=order.id,
        role_name="research",
        provider="openai",
        model_id="gpt-4o-mini",
        prompt="Trigger provider outage",
        idempotency_key="ledger-modea-fail",
        estimated_reserve_usd=Decimal("0.050000"),
    )
    with pytest.raises(RuntimeError, match="upstream 503 overloaded"):
        await executor.run_structured(
            spec,
            _ResearchBrief,
            model_override=FunctionModel(_boom, model_name="gpt-4o-mini"),
        )

    async with UnitOfWork(sessionmaker) as uow:
        row = await uow.cost_ledger.get_by_idempotency_key("ledger-modea-fail")
        assert row is not None
        assert row.reservation_state == ReservationState.VOIDED.value
        assert row.cost_usd == Decimal("0")
        assert await uow.cost_ledger.sum_order_spend_usd(order.id) == Decimal("0")


@pytest.mark.asyncio
async def test_mode_a_enforces_hard_order_budget_cap_fail_closed(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    _slug, order = await _seed_studio_and_order(sessionmaker, idem_key="ord-modea-cap")
    executor = ModeAExecutor(sessionmaker)
    model_calls = 0

    async def _counting_fn(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        nonlocal model_calls
        _ = messages
        model_calls += 1
        tool_name = info.output_tools[0].name
        return ModelResponse(
            parts=[ToolCallPart(tool_name=tool_name, args={"hook": "Ok", "facts": ["Fact"]})]
        )

    counting_model = FunctionModel(_counting_fn, model_name="gpt-4o-mini")
    first = await executor.run_structured(
        ModeACallSpec(
            correlation_id="corr-cap-1",
            client_id="lumen-social",
            order_id=order.id,
            role_name="research",
            provider="openai",
            model_id="gpt-4o-mini",
            prompt="Call 1 within cap",
            idempotency_key="ledger-cap-1",
            estimated_reserve_usd=Decimal("0.050000"),
            order_max_usd=Decimal("0.050000"),
        ),
        _ResearchBrief,
        model_override=counting_model,
        usage_override=RunUsage(input_tokens=100_000, output_tokens=50_000),
    )
    assert first.cost_usd == Decimal("0.045000")
    assert model_calls == 1

    with pytest.raises(GateRejectedError, match="budget exceeded"):
        await executor.run_structured(
            ModeACallSpec(
                correlation_id="corr-cap-2",
                client_id="lumen-social",
                order_id=order.id,
                role_name="research",
                provider="openai",
                model_id="gpt-4o-mini",
                prompt="Call 2 exceeds cap",
                idempotency_key="ledger-cap-2",
                estimated_reserve_usd=Decimal("0.020000"),
                order_max_usd=Decimal("0.050000"),
            ),
            _ResearchBrief,
            model_override=counting_model,
        )
    assert model_calls == 1


@pytest.mark.asyncio
async def test_mode_a_bounded_fan_out_respects_concurrency_limit(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    _slug, order = await _seed_studio_and_order(sessionmaker, idem_key="ord-modea-fanout")
    executor = ModeAExecutor(sessionmaker, max_fanout_concurrency=2)

    active = 0
    started = 0
    peak_active = 0
    first_wave_ready = asyncio.Event()

    async def _slow_fn(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        nonlocal active, started, peak_active
        active += 1
        started += 1
        peak_active = max(peak_active, active)
        try:
            if active == 2:
                first_wave_ready.set()
            elif started <= 2:
                await asyncio.wait_for(first_wave_ready.wait(), timeout=5.0)
            await asyncio.sleep(0.02)
            part = messages[0].parts[0]
            assert isinstance(part, UserPromptPart)
            prompt_text = str(part.content)
            tool_name = info.output_tools[0].name
            return ModelResponse(
                parts=[
                    ToolCallPart(
                        tool_name=tool_name,
                        args={"hook": prompt_text, "facts": [f"for-{prompt_text}"]},
                    )
                ]
            )
        finally:
            active -= 1

    specs = [
        ModeACallSpec(
            correlation_id="corr-fanout",
            client_id="lumen-social",
            order_id=order.id,
            role_name="research",
            provider="openai",
            model_id="gpt-4o-mini",
            prompt=f"beat-{i}",
            idempotency_key=f"ledger-fanout-{i}",
            estimated_reserve_usd=Decimal("0.010000"),
            order_max_usd=Decimal("0.500000"),
        )
        for i in range(6)
    ]

    results = await executor.fan_out_structured(
        specs,
        _ResearchBrief,
        max_concurrency=2,
        model_override=FunctionModel(_slow_fn, model_name="gpt-4o-mini"),
    )

    assert peak_active == 2
    assert [r.output.hook for r in results] == [f"beat-{i}" for i in range(6)]

    async with UnitOfWork(sessionmaker) as uow:
        rows = await uow.cost_ledger.list_for_order(order.id)
        assert len(rows) == 6
        assert all(r.reservation_state == ReservationState.SETTLED.value for r in rows)
