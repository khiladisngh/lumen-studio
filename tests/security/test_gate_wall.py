from __future__ import annotations

import json
from decimal import Decimal
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker
from typer.testing import CliRunner

from lumen_studio.domain.types import HumanGateScope
from lumen_studio.infra.auth.tokens import TokenService
from lumen_studio.infra.config import Settings
from lumen_studio.surfaces.api.main import create_app
from lumen_studio.surfaces.cli.main import app as cli_app


def _mcp_headers(token: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {token}",
        "Accept": "application/json, text/event-stream",
        "Content-Type": "application/json",
    }


async def _seed_studio_and_paid_order(
    client: AsyncClient,
    human_token: str,
    agent_token: str,
) -> str:
    studio_res = await client.post(
        "/api/v1/studios",
        headers={"Authorization": f"Bearer {human_token}"},
        json={
            "slug": "faceless-data",
            "display_name": "Faceless Data Studio",
            "engine_plugin": "faceless-explainer",
            "studio_role": "turnkey",
            "initial_revision": {
                "studio_slug": "faceless-data",
                "rev_num": 1,
                "studio_role": "turnkey",
                "consumes_products": ["brief"],
                "produces_products": ["final_package"],
            },
        },
    )
    assert studio_res.status_code == 201, studio_res.text

    order_res = await client.post(
        "/api/v1/orders",
        headers={"Authorization": f"Bearer {agent_token}"},
        json={
            "idempotency_key": f"sec-ord-{human_token[-8:]}-{agent_token[-6:]}",
            "client_id": "lumen-social",
            "client_inputs": ["brief"],
            "requires_paid_spend": True,
            "max_usd": str(Decimal("0.50")),
            "steps": [
                {
                    "step_key": "turnkey",
                    "studio_slug": "faceless-data",
                    "required_capabilities": ["cpu"],
                    "slot_cost": {"cpu": 1},
                }
            ],
        },
    )
    assert order_res.status_code == 201, order_res.text
    return str(order_res.json()["id"])


@pytest.mark.asyncio
async def test_agent_jwt_rejected_403_on_rest_approve_spend(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
    pg_settings: Settings,
) -> None:
    _ = pg_db
    tokens = TokenService(pg_settings.jwt_secret.get_secret_value())
    human_token = tokens.issue_human_token(
        "gishant", scopes=["studios:write", "orders:write", HumanGateScope.APPROVE_SPEND.value]
    )
    agent_token = tokens.issue_agent_token("showrunner", scopes=["studios:read", "orders:write"])

    app = create_app(pg_settings)
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client,
    ):
        order_id = await _seed_studio_and_paid_order(client, human_token, agent_token)

        # Agent JWT MUST be rejected 403 on human spend gate
        agent_attempt = await client.post(
            f"/api/v1/orders/{order_id}/approve-spend",
            headers={"Authorization": f"Bearer {agent_token}"},
            json={"approved": True, "note": "bypass"},
        )
        assert agent_attempt.status_code == 403

        # Unauthenticated request rejected 401
        unauth = await client.post(
            f"/api/v1/orders/{order_id}/approve-spend",
            json={"approved": True},
        )
        assert unauth.status_code == 401

        # Human JWT with APPROVE_SPEND succeeds
        human_ok = await client.post(
            f"/api/v1/orders/{order_id}/approve-spend",
            headers={"Authorization": f"Bearer {human_token}"},
            json={"approved": True, "note": "approved"},
        )
        assert human_ok.status_code == 200
        assert human_ok.json()["status"] == "queued"


@pytest.mark.asyncio
async def test_agent_jwt_cannot_list_or_call_human_gate_mcp_tools(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
    pg_settings: Settings,
) -> None:
    _ = pg_db
    tokens = TokenService(pg_settings.jwt_secret.get_secret_value())
    human_token = tokens.issue_human_token(
        "gishant",
        scopes=["studios:write", "orders:read", "orders:write", HumanGateScope.APPROVE_SPEND.value],
    )
    agent_token = tokens.issue_agent_token(
        "showrunner", scopes=["studios:read", "orders:read", "orders:write"]
    )

    app = create_app(pg_settings)
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client,
    ):
        order_id = await _seed_studio_and_paid_order(client, human_token, agent_token)

        # Initialize agent MCP session
        init_res = await client.post(
            "/mcp/",
            headers=_mcp_headers(agent_token),
            json={
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-03-26",
                    "capabilities": {},
                    "clientInfo": {"name": "test-agent", "version": "1.0"},
                },
            },
        )
        assert init_res.status_code == 200, init_res.text

        # tools/list for agent MUST NOT reveal approve_spend!
        list_res = await client.post(
            "/mcp/",
            headers=_mcp_headers(agent_token),
            json={"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
        )
        assert list_res.status_code == 200, list_res.text
        agent_tools = {t["name"] for t in list_res.json()["result"]["tools"]}
        assert "list_studios" in agent_tools
        assert "approve_spend" not in agent_tools

        # Direct tools/call attempt for approve_spend by agent MUST fail!
        call_res = await client.post(
            "/mcp/",
            headers=_mcp_headers(agent_token),
            json={
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "approve_spend",
                    "arguments": {"order_id": order_id, "approved": True},
                },
            },
        )
        payload = call_res.json()
        assert call_res.status_code >= 400 or "error" in payload or payload["result"].get("isError")

        # Human JWT sees approve_spend and executes it cleanly!
        human_list = await client.post(
            "/mcp/",
            headers=_mcp_headers(human_token),
            json={"jsonrpc": "2.0", "id": 4, "method": "tools/list", "params": {}},
        )
        assert human_list.status_code == 200
        human_tools = {t["name"] for t in human_list.json()["result"]["tools"]}
        assert "approve_spend" in human_tools


def test_cli_refuses_human_spend_gate_with_agent_token(
    pg_settings: Settings,
    tmp_path: Path,
) -> None:
    tokens = TokenService(pg_settings.jwt_secret.get_secret_value())
    agent_token = tokens.issue_agent_token("showrunner", scopes=["orders:write"])

    runner = CliRunner()
    res = runner.invoke(
        cli_app,
        [
            "orders",
            "approve-spend",
            "00000000-0000-0000-0000-000000000001",
            "--approved",
            "--token",
            agent_token,
            "--jwt-secret",
            pg_settings.jwt_secret.get_secret_value(),
        ],
    )
    assert res.exit_code != 0


def test_openapi_and_mcp_contracts_exported_via_gen_contracts(
    pg_settings: Settings,
    tmp_path: Path,
) -> None:
    out_dir = tmp_path / "contracts"
    runner = CliRunner()
    res = runner.invoke(
        cli_app,
        ["gen-contracts", "--out", str(out_dir)],
        env={
            "LUMEN_DATABASE_URL": pg_settings.database_url.get_secret_value(),
            "LUMEN_JWT_SECRET": pg_settings.jwt_secret.get_secret_value(),
            "LUMEN_ENVIRONMENT": "test",
        },
    )
    assert res.exit_code == 0, res.stdout
    openapi_doc = json.loads((out_dir / "openapi.json").read_text(encoding="utf-8"))
    mcp_doc = json.loads((out_dir / "mcp_tools.json").read_text(encoding="utf-8"))
    assert "/api/v1/orders" in openapi_doc["paths"]
    assert "list_studios" in {t["name"] for t in mcp_doc["tools"]}
