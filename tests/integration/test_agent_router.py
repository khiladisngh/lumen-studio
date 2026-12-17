from __future__ import annotations

import json
from decimal import Decimal

import pytest
from pydantic import BaseModel
from pydantic_ai import ModelMessage, ModelResponse, ToolCallPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker
from typer.testing import CliRunner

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
    BillingBoundaryError,
    BillingMode,
    ReservationState,
    StudioRole,
)
from lumen_studio.infra.agents import (
    AgentRouter,
    ModeAExecutor,
    RoleRoutePolicy,
    RoutePausedError,
)
from lumen_studio.infra.auth.tokens import TokenService
from lumen_studio.infra.config import Settings
from lumen_studio.infra.db.models import OrderRow
from lumen_studio.infra.db.repositories import UnitOfWork
from lumen_studio.surfaces.cli.main import app as cli_app


class _ScriptDraft(BaseModel):
    hook: str
    body: str


async def _seed_order(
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
            slug="script-room",
            display_name="Script Room",
            engine_plugin="faceless-explainer",
            studio_role=StudioRole.TURNKEY,
            initial_revision=StudioRevisionSpec(
                studio_slug="script-room",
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
                    step_key="script",
                    studio_slug="script-room",
                    required_capabilities=["cpu"],
                    slot_cost={"cpu": 1},
                )
            ],
        ),
    )
    return human, order


def _make_script_model() -> FunctionModel:
    async def _respond(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        _ = messages
        tool_name = info.output_tools[0].name
        return ModelResponse(
            parts=[
                ToolCallPart(
                    tool_name=tool_name,
                    args={"hook": "Zero-fluff opener", "body": "Verified 40s breakdown"},
                )
            ]
        )

    return FunctionModel(_respond, model_name="gpt-4o-mini")


@pytest.mark.asyncio
async def test_mode_b_role_falls_back_within_mode_b_and_never_spills_to_mode_a(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    bus = CommandBus(sessionmaker)
    human, order = await _seed_order(sessionmaker, idem_key="ord-router-b-safe")

    await bus.set_resource_gate(
        human,
        capability="agent:mode_b_sub:agy",
        paused=True,
        paused_until=None,
        reason="AGY quota cooldown",
    )

    default_router = AgentRouter(sessionmaker=sessionmaker)
    route = await default_router.resolve_live("scriptwriter")
    assert route.billing_mode == BillingMode.MODE_B_SUB
    assert route.provider == "claude"
    assert route.is_fallback is True
    assert route.fallback_index == 1

    strict_custom_router = AgentRouter(
        policies={
            "scriptwriter": RoleRoutePolicy(
                role_name="scriptwriter",
                primary_preset="mode_b_sub:agy/gemini-4-neon-high:high",
                fallback_presets=["mode_a_api:openrouter/deepseek/deepseek-chat:high"],
                allow_cross_mode_fallback=False,
            )
        },
        sessionmaker=sessionmaker,
    )

    with pytest.raises(BillingBoundaryError, match="Mode B -> Mode A"):
        await strict_custom_router.resolve_live("scriptwriter")

    executor = ModeAExecutor(sessionmaker)
    with pytest.raises(BillingBoundaryError):
        await strict_custom_router.execute_mode_a(
            executor,
            role_name="scriptwriter",
            output_type=_ScriptDraft,
            correlation_id="corr-spill-blocked",
            client_id="lumen-social",
            order_id=order.id,
            prompt="Draft hook",
            idempotency_key="ledger-spill-blocked",
            model_override=_make_script_model(),
        )

    async with UnitOfWork(sessionmaker) as uow:
        assert await uow.cost_ledger.list_for_order(order.id) == []
        assert await uow.cost_ledger.sum_order_spend_usd(order.id) == Decimal("0")


@pytest.mark.asyncio
async def test_explicit_opt_in_with_max_usd_allows_mode_b_to_mode_a_fallback_and_marks_ledger(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    bus = CommandBus(sessionmaker)
    human, order = await _seed_order(sessionmaker, idem_key="ord-router-opt-in")

    await bus.set_resource_gate(
        human,
        capability="agent:mode_b_sub:agy",
        paused=True,
        paused_until=None,
        reason="AGY cooldown",
    )

    opted_in_router = AgentRouter(
        policies={
            "scriptwriter": RoleRoutePolicy(
                role_name="scriptwriter",
                primary_preset="mode_b_sub:agy/gemini-4-neon-high:high",
                fallback_presets=["mode_a_api:openai/gpt-4o-mini:high"],
                allow_cross_mode_fallback=True,
                max_usd=Decimal("0.25"),
            )
        },
        sessionmaker=sessionmaker,
    )

    executor = ModeAExecutor(sessionmaker)
    res = await opted_in_router.execute_mode_a(
        executor,
        role_name="scriptwriter",
        output_type=_ScriptDraft,
        correlation_id="corr-opt-in",
        client_id="lumen-social",
        order_id=order.id,
        prompt="Draft script",
        idempotency_key="ledger-opt-in-1",
        model_override=_make_script_model(),
    )

    assert res.output.hook == "Zero-fluff opener"
    assert res.cost_usd > Decimal("0")
    assert res.reservation_state == ReservationState.SETTLED.value

    async with UnitOfWork(sessionmaker) as uow:
        row = await uow.cost_ledger.get(res.ledger_id)
        assert row is not None
        assert row.resolved_model_is_fallback is True
        assert row.billing_mode == BillingMode.MODE_A_API.value
        assert row.provider == "openai"


@pytest.mark.asyncio
async def test_all_legal_candidates_paused_raises_route_paused_error_with_gate_keys(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    bus = CommandBus(sessionmaker)
    human = VerifiedActor(actor_id="gishant", actor_kind=ActorKind.HUMAN, scopes=frozenset())

    for cap in ("agent:mode_b_sub:agy", "agent:mode_b_sub:claude", "agent:mode_b_sub:codex"):
        await bus.set_resource_gate(
            human,
            capability=cap,
            paused=True,
            paused_until=None,
            reason="All Mode B providers paused",
        )

    router = AgentRouter(sessionmaker=sessionmaker)
    with pytest.raises(RoutePausedError) as exc_info:
        await router.resolve_live("scriptwriter")

    assert set(exc_info.value.blocked_gates) == {
        "agent:mode_b_sub:agy",
        "agent:mode_b_sub:claude",
        "agent:mode_b_sub:codex",
    }


def test_cli_agents_routes_reflects_live_pg19_resource_gates(clean_pg19: Settings) -> None:
    tokens = TokenService(clean_pg19.jwt_secret.get_secret_value())
    human_token = tokens.issue_human_token("gishant", scopes=["farm:write"])
    env = {
        "LUMEN_DATABASE_URL": clean_pg19.database_url.get_secret_value(),
        "LUMEN_JWT_SECRET": clean_pg19.jwt_secret.get_secret_value(),
        "LUMEN_ENVIRONMENT": "test",
    }
    runner = CliRunner()

    initial = runner.invoke(cli_app, ["agents", "routes", "--role", "scriptwriter"], env=env)
    assert initial.exit_code == 0, initial.output
    initial_data = json.loads(initial.stdout)
    assert initial_data[0]["status"] == "ready"
    assert initial_data[0]["resolved"]["provider"] == "agy"
    assert initial_data[0]["resolved"]["is_fallback"] is False

    pause_agy = runner.invoke(
        cli_app,
        [
            "farm",
            "gate",
            "agent:mode_b_sub:agy",
            "--paused",
            "--reason",
            "Quota cooldown",
            "--token",
            human_token,
        ],
        env=env,
    )
    assert pause_agy.exit_code == 0, pause_agy.output

    fallback = runner.invoke(cli_app, ["agents", "routes", "--role", "scriptwriter"], env=env)
    assert fallback.exit_code == 0, fallback.output
    fallback_data = json.loads(fallback.stdout)
    assert fallback_data[0]["status"] == "ready"
    assert fallback_data[0]["resolved"]["provider"] == "claude"
    assert fallback_data[0]["resolved"]["is_fallback"] is True

    resume_agy = runner.invoke(
        cli_app,
        [
            "farm",
            "gate",
            "agent:mode_b_sub:agy",
            "--resumed",
            "--reason",
            "Quota recovered",
            "--token",
            human_token,
        ],
        env=env,
    )
    assert resume_agy.exit_code == 0, resume_agy.output

    restored = runner.invoke(cli_app, ["agents", "routes", "--role", "scriptwriter"], env=env)
    assert restored.exit_code == 0, restored.output
    restored_data = json.loads(restored.stdout)
    assert restored_data[0]["resolved"]["provider"] == "agy"
    assert restored_data[0]["resolved"]["is_fallback"] is False
