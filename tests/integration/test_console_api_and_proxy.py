from __future__ import annotations

from collections.abc import AsyncGenerator
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse
from httpx import ASGITransport, AsyncClient
from pydantic import SecretStr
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
from lumen_studio.domain.orders import (
    DeliverableAssetRef,
    DeliverableSpec,
    compute_deliverable_digest,
)
from lumen_studio.domain.studio import StudioRevisionSpec
from lumen_studio.domain.types import (
    ActorKind,
    BillingMode,
    HumanGateScope,
    JudgeLayer,
    JudgeScope,
    OrderPriority,
    StudioRole,
    TaskStatus,
    VerdictOutcome,
    WorkerStatus,
)
from lumen_studio.infra.auth.tokens import TokenService
from lumen_studio.infra.config import Settings
from lumen_studio.infra.db.models import EventRow, QaVerdictRow, TaskRow
from lumen_studio.infra.db.repositories import UnitOfWork
from lumen_studio.surfaces.api.main import create_app


def _make_fake_social_app() -> FastAPI:
    upstream = FastAPI()

    @upstream.api_route(
        "/api/v1/echo/{item_id}",
        methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    )
    async def echo(item_id: str, request: Request) -> JSONResponse:
        raw_body = (await request.body()).decode("utf-8") if await request.body() else ""
        return JSONResponse(
            {
                "method": request.method,
                "item_id": item_id,
                "query": request.url.query,
                "authorization": request.headers.get("authorization"),
                "body": raw_body,
            }
        )

    @upstream.get("/api/v1/events/stream")
    async def sse_stream(request: Request) -> StreamingResponse:
        auth_header = request.headers.get("authorization") or ""

        async def _gen() -> AsyncGenerator[str]:
            yield f'id: 1\nevent: post.booked\ndata: {{"auth":"{auth_header}"}}\n\n'
            yield 'id: 2\nevent: slot.opened\ndata: {"slot":"19:00"}\n\n'

        return StreamingResponse(_gen(), media_type="text/event-stream")

    return upstream


def _make_dist_dir(tmp_path: Path) -> Path:
    dist = tmp_path / "dist"
    assets = dist / "assets"
    assets.mkdir(parents=True)
    (dist / "index.html").write_text(
        '<!doctype html><html><body><div id="root"></div></body></html>',
        encoding="utf-8",
    )
    (assets / "console.js").write_text("console.log('lumen');", encoding="utf-8")
    return dist


@pytest.mark.asyncio
async def test_console_auth_orders_trace_agents_costs_and_farm_guards(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
    pg_settings: Settings,
) -> None:
    _engine, sessionmaker = pg_db
    tokens = TokenService(pg_settings.jwt_secret.get_secret_value())
    human_token = tokens.issue_human_token(
        "operator-1",
        scopes=[
            "studios:write",
            "orders:read",
            "orders:write",
            "farm:write",
            HumanGateScope.APPROVE_SPEND.value,
        ],
    )
    agent_token = tokens.issue_agent_token(
        "planner-agent",
        scopes=["studios:read", "orders:read", "orders:write", "farm:read"],
    )
    human_headers = {"Authorization": f"Bearer {human_token}"}
    agent_headers = {"Authorization": f"Bearer {agent_token}"}

    bus = CommandBus(sessionmaker)
    human_actor = VerifiedActor(
        actor_id="operator-1",
        actor_kind=ActorKind.HUMAN,
        scopes=frozenset({"studios:write", HumanGateScope.APPROVE_SPEND.value}),
    )
    agent_actor = VerifiedActor(
        actor_id="planner-agent",
        actor_kind=ActorKind.AGENT,
        scopes=frozenset({"orders:write"}),
    )

    await bus.create_studio(
        human_actor,
        CreateStudioCmd(
            slug="explainer-core",
            display_name="Explainer Core",
            engine_plugin="faceless-explainer",
            studio_role=StudioRole.TURNKEY,
            initial_revision=StudioRevisionSpec(
                studio_slug="explainer-core",
                rev_num=1,
                studio_role=StudioRole.TURNKEY,
                consumes_products=["brief"],
                produces_products=["final_package"],
            ),
        ),
    )

    order_queued = await bus.submit_order(
        agent_actor,
        SubmitOrderCmd(
            idempotency_key="console-ord-queued",
            client_id="lumen-social",
            external_ref="slot-01",
            priority=OrderPriority.P1,
            client_inputs=["brief"],
            steps=[
                SubmitOrderStepInput(
                    step_key="script_step",
                    studio_slug="explainer-core",
                    required_capabilities=["gpu:render"],
                    slot_cost={"gpu": 1},
                ),
                SubmitOrderStepInput(
                    step_key="finish_step",
                    studio_slug="explainer-core",
                    depends_on=["script_step"],
                    required_capabilities=["cpu"],
                    slot_cost={"cpu": 1},
                ),
            ],
        ),
    )
    order_spend = await bus.submit_order(
        agent_actor,
        SubmitOrderCmd(
            idempotency_key="console-ord-spend",
            client_id="other-client",
            external_ref="slot-02",
            client_inputs=["brief"],
            requires_paid_spend=True,
            max_usd=Decimal("1.50"),
            steps=[
                SubmitOrderStepInput(
                    step_key="turnkey",
                    studio_slug="explainer-core",
                    required_capabilities=["cpu"],
                    slot_cost={"cpu": 1},
                )
            ],
        ),
    )

    # Seed deliverable + QA verdict for trace test
    asset_ref = DeliverableAssetRef(
        slot_role="video_main",
        asset_version_id=uuid4(),
        sha256="a" * 64,
    )
    pkg = DeliverableSpec(title="Rates Shift", caption="Clean breakdown", assets=[asset_ref])
    digest = compute_deliverable_digest(pkg)
    verdict_id = uuid4()
    async with sessionmaker() as session, session.begin():
        session.add(
            QaVerdictRow(
                id=verdict_id,
                order_id=order_queued.id,
                package_digest_sha256=digest,
                layer=JudgeLayer.L3_MULTIMODAL.value,
                scope=JudgeScope.FULL.value,
                verdict=VerdictOutcome.PASS.value,
                cost_usd=Decimal("0.015000"),
                proxy_total_bytes=4096,
            )
        )
    await bus.mark_order_delivered(
        agent_actor,
        MarkOrderDeliveredCmd(
            order_id=order_queued.id,
            title="Rates Shift",
            caption="Clean breakdown",
            assets=[asset_ref],
            qa_verdict_id=verdict_id,
            cost_receipt={"total_usd": "0.150000"},
        ),
    )

    # Seed cost ledger entries across Mode A & Mode B and settled/reserved/voided states
    async with UnitOfWork(sessionmaker) as uow:
        e_settled = await uow.cost_ledger.reserve(
            correlation_id="corr-1",
            client_id="lumen-social",
            order_id=order_queued.id,
            studio_id=None,
            task_id=None,
            role_name="scriptwriter",
            billing_mode=BillingMode.MODE_A_API,
            provider="openrouter",
            model_preset="mode_a_api:openrouter/deepseek/deepseek-chat:high",
            cost_usd=Decimal("0.120000"),
            credit_delta=0,
            idempotency_key="cost-a-settled",
        )
        await uow.cost_ledger.settle(
            e_settled.id,
            input_tokens=1000,
            output_tokens=400,
            reasoning_tokens=100,
            cost_usd=Decimal("0.150000"),
        )
        await uow.cost_ledger.reserve(
            correlation_id="corr-2",
            client_id="lumen-social",
            order_id=order_queued.id,
            studio_id=None,
            task_id=None,
            role_name="reviewer",
            billing_mode=BillingMode.MODE_A_API,
            provider="openrouter",
            model_preset="mode_a_api:openrouter/deepseek/deepseek-chat:med",
            cost_usd=Decimal("0.050000"),
            credit_delta=0,
            idempotency_key="cost-a-reserved",
        )
        e_voided = await uow.cost_ledger.reserve(
            correlation_id="corr-3",
            client_id="lumen-social",
            order_id=order_queued.id,
            studio_id=None,
            task_id=None,
            role_name="reviewer",
            billing_mode=BillingMode.MODE_A_API,
            provider="openrouter",
            model_preset="mode_a_api:openrouter/deepseek/deepseek-chat:med",
            cost_usd=Decimal("0.090000"),
            credit_delta=0,
            idempotency_key="cost-a-voided",
        )
        await uow.cost_ledger.void(e_voided.id)
        e_mode_b = await uow.cost_ledger.reserve(
            correlation_id="corr-4",
            client_id="lumen-social",
            order_id=order_queued.id,
            studio_id=None,
            task_id=None,
            role_name="director",
            billing_mode=BillingMode.MODE_B_SUB,
            provider="agy",
            model_preset="mode_b_sub:agy/default:high",
            cost_usd=Decimal("0.000000"),
            credit_delta=2,
            idempotency_key="cost-b-settled",
        )
        await uow.cost_ledger.settle(
            e_mode_b.id,
            input_tokens=800,
            output_tokens=200,
            reasoning_tokens=0,
            cost_usd=Decimal("0.000000"),
        )
        await uow.commit()

    # Register worker, lock it as nimby_locked, and park matching task in waiting_for_capability
    worker = await bus.farm.register_worker(
        name="gpu-node-01",
        token_hash="hash-1",
        os_platform="windows",
        capabilities=["gpu:render", "cpu"],
        slots_total={"gpu": 1, "cpu": 4},
    )
    await bus.farm.set_worker_status(worker.id, WorkerStatus.NIMBY_LOCKED)
    async with sessionmaker() as session, session.begin():
        waiting_task = (
            await session.execute(select(TaskRow).where(TaskRow.step_key == "script_step"))
        ).scalar_one()
        waiting_task.status = TaskStatus.WAITING_FOR_CAPABILITY.value

    app = create_app(pg_settings)
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client,
    ):
        # 1. Auth me
        assert (await client.get("/api/v1/auth/me")).status_code == 401
        me_human = await client.get("/api/v1/auth/me", headers=human_headers)
        assert me_human.status_code == 200
        assert me_human.json()["actor_id"] == "operator-1"
        assert me_human.json()["actor_kind"] == "human"
        assert HumanGateScope.APPROVE_SPEND.value in me_human.json()["human_gates"]

        me_agent = await client.get("/api/v1/auth/me", headers=agent_headers)
        assert me_agent.status_code == 200
        assert me_agent.json()["actor_kind"] == "agent"
        assert me_agent.json()["human_gates"] == []

        # 2. Orders list + filters + trace
        all_orders = await client.get("/api/v1/orders", headers=human_headers)
        assert all_orders.status_code == 200
        assert len(all_orders.json()) == 2

        filtered = await client.get(
            "/api/v1/orders",
            params={"status": "waiting_spend_approval", "client_id": "other-client", "limit": 10},
            headers=human_headers,
        )
        assert filtered.status_code == 200
        assert [o["id"] for o in filtered.json()] == [str(order_spend.id)]

        trace_res = await client.get(
            f"/api/v1/orders/{order_queued.id}/trace",
            headers=human_headers,
        )
        assert trace_res.status_code == 200
        trace = trace_res.json()
        assert trace["order"]["id"] == str(order_queued.id)
        assert len(trace["jobs"]) == 1
        assert len(trace["tasks"]) == 2
        assert len(trace["deliverables"]) == 1
        assert len(trace["qa_verdicts"]) == 1

        missing_trace = await client.get(
            f"/api/v1/orders/{uuid4()}/trace",
            headers=human_headers,
        )
        assert missing_trace.status_code == 404

        # 3. Agents routes & Costs summary
        routes_res = await client.get("/api/v1/agents/routes", headers=human_headers)
        assert routes_res.status_code == 200
        assert len(routes_res.json()) >= 1
        unknown_role = await client.get(
            "/api/v1/agents/routes",
            params={"role_name": "nonexistent_role"},
            headers=human_headers,
        )
        assert unknown_role.status_code == 404

        costs_res = await client.get("/api/v1/costs/summary", headers=human_headers)
        assert costs_res.status_code == 200
        costs = costs_res.json()
        assert costs["total_usd"] == "0.200000"
        assert costs["total_credit_delta"] == 2
        assert costs["by_billing_mode"]["mode_a_api"]["settled_usd"] == "0.150000"
        assert costs["by_billing_mode"]["mode_a_api"]["reserved_usd"] == "0.050000"
        assert costs["by_billing_mode"]["mode_a_api"]["voided_usd"] == "0.000000"
        assert costs["by_billing_mode"]["mode_b_sub"]["credit_delta"] == 2
        assert costs["by_reservation_state"]["settled"]["entry_count"] == 2
        assert costs["by_reservation_state"]["reserved"]["entry_count"] == 1
        assert costs["by_reservation_state"]["voided"]["entry_count"] == 1
        assert len(costs["entries"]) == 4

        # 4. Farm gates (human-only + strict bool)
        gate_agent = await client.post(
            "/api/farm/gates",
            headers=agent_headers,
            json={"capability": "global:pipeline", "paused": True, "reason": "agent attempt"},
        )
        assert gate_agent.status_code == 403

        gate_bad_bool = await client.post(
            "/api/farm/gates",
            headers=human_headers,
            json={"capability": "global:pipeline", "paused": "false", "reason": "coercion"},
        )
        assert gate_bad_bool.status_code == 422

        gate_pause = await client.post(
            "/api/farm/gates",
            headers=human_headers,
            json={"capability": "global:pipeline", "paused": True, "reason": "maintenance"},
        )
        assert gate_pause.status_code == 200
        assert gate_pause.json()["paused"] is True

        farm_status = (await client.get("/api/farm/status", headers=human_headers)).json()
        assert any(g["capability"] == "global:pipeline" for g in farm_status["resource_gates"])

        # 5. Worker override (human-only, wakes tasks when overriding nimby_locked -> awake)
        override_agent = await client.post(
            f"/api/farm/workers/{worker.id}/override",
            headers=agent_headers,
            json={"lazy_target_status": "awake"},
        )
        assert override_agent.status_code == 403

        override_human = await client.post(
            f"/api/farm/workers/{worker.id}/override",
            headers=human_headers,
            json={"lazy_target_status": "awake"},
        )
        assert override_human.status_code == 200
        assert override_human.json()["status"] == "awake"
        assert override_human.json()["lazy_target_status"] == "awake"

        override_missing = await client.post(
            f"/api/farm/workers/{uuid4()}/override",
            headers=human_headers,
            json={"lazy_target_status": "asleep"},
        )
        assert override_missing.status_code == 404

    async with sessionmaker() as session:
        woken_task = (
            await session.execute(select(TaskRow).where(TaskRow.step_key == "script_step"))
        ).scalar_one()
        assert woken_task.status == TaskStatus.QUEUED.value
        event_types = list((await session.execute(select(EventRow.event_type))).scalars().all())
        assert "resource_gate.updated" in event_types
        assert "farm.worker_override" in event_types


@pytest.mark.asyncio
async def test_social_proxy_boundaries_sse_and_spa_fallback(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
    pg_settings: Settings,
    tmp_path: Path,
) -> None:
    _ = pg_db
    tokens = TokenService(pg_settings.jwt_secret.get_secret_value())
    human_token = tokens.issue_human_token("operator-1", scopes=["orders:read"])
    agent_token = tokens.issue_agent_token("agent-1", scopes=["orders:read"])
    human_headers = {"Authorization": f"Bearer {human_token}"}
    agent_headers = {"Authorization": f"Bearer {agent_token}"}

    # 1. Unconfigured social_upstream_url -> 503
    unconfigured_app = create_app(pg_settings)
    async with (
        unconfigured_app.router.lifespan_context(unconfigured_app),
        AsyncClient(
            transport=ASGITransport(app=unconfigured_app),
            base_url="http://test",
        ) as client,
    ):
        res_503 = await client.get("/api/social/api/v1/posts", headers=human_headers)
        assert res_503.status_code == 503
        assert res_503.json() == {
            "status": "unconfigured",
            "detail": "LUMEN_SOCIAL_UPSTREAM_URL is not configured",
        }

    # 2. Configured proxy + SPA bundle
    dist_dir = _make_dist_dir(tmp_path)
    configured_settings = Settings(
        database_url=pg_settings.database_url,
        jwt_secret=pg_settings.jwt_secret,
        environment="test",
        social_upstream_url="http://social.upstream.local:8799",
        social_upstream_token=SecretStr("server-managed-social-secret-token"),
        web_dist_dir=dist_dir,
    )
    app = create_app(configured_settings)
    app.state.social_proxy_transport = ASGITransport(app=_make_fake_social_app())

    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client,
    ):
        # Unsafe paths -> 400
        for bad_path in (
            "/api/social/%2e%2e/secret",
            "/api/social/api/v1/foo%00bar",
            "/api/social/https://evil.example/steal",
            "/api/social//evil.example/steal",
            "/api/social/api/v1/echo/42%3finjected=1",
            "/api/social/api/v1/echo/42%23frag",
        ):
            bad_res = await client.get(bad_path, headers=human_headers)
            assert bad_res.status_code == 400, (bad_path, bad_res.status_code, bad_res.text)

        # Agent without X-Lumen-Social-Authorization -> 403 (no privilege escalation)
        agent_blocked = await client.get("/api/social/api/v1/echo/42", headers=agent_headers)
        assert agent_blocked.status_code == 403

        # Agent WITH caller header forwards caller header
        agent_ok = await client.post(
            "/api/social/api/v1/echo/42?mode=draft",
            headers={**agent_headers, "X-Lumen-Social-Authorization": "Bearer caller-agent-tok"},
            content=b'{"ok":true}',
        )
        assert agent_ok.status_code == 200
        assert agent_ok.json()["method"] == "POST"
        assert agent_ok.json()["query"] == "mode=draft"
        assert agent_ok.json()["authorization"] == "Bearer caller-agent-tok"
        assert agent_ok.json()["body"] == '{"ok":true}'

        # Human without caller header uses server social_upstream_token
        human_ok = await client.patch(
            "/api/social/api/v1/echo/99",
            headers=human_headers,
            content=b'{"title":"Updated"}',
        )
        assert human_ok.status_code == 200
        assert human_ok.json()["authorization"] == "Bearer server-managed-social-secret-token"
        assert human_token not in human_ok.text

        # Transparent SSE streaming
        async with client.stream(
            "GET",
            "/api/social/api/v1/events/stream",
            headers={**human_headers, "Accept": "text/event-stream"},
        ) as sse_resp:
            assert sse_resp.status_code == 200
            assert "text/event-stream" in sse_resp.headers.get("content-type", "")
            body = (await sse_resp.aread()).decode("utf-8")
            assert "event: post.booked" in body
            assert "event: slot.opened" in body
            assert "Bearer server-managed-social-secret-token" in body

        # SPA static + extensionless fallback vs API/missing asset 404
        root_html = await client.get("/")
        assert root_html.status_code == 200
        assert '<div id="root"></div>' in root_html.text

        dailies_html = await client.get("/dailies")
        assert dailies_html.status_code == 200
        assert '<div id="root"></div>' in dailies_html.text

        asset_js = await client.get("/assets/console.js")
        assert asset_js.status_code == 200
        assert "console.log('lumen');" in asset_js.text

        missing_js = await client.get("/assets/missing.js")
        assert missing_js.status_code == 404

        missing_api = await client.get("/api/missing", headers=human_headers)
        assert missing_api.status_code == 404
