from __future__ import annotations

from collections.abc import Callable
from decimal import Decimal
from typing import Any
from uuid import UUID

from fastmcp import FastMCP
from fastmcp.server.auth import AccessToken, TokenVerifier, require_scopes
from fastmcp.server.dependencies import get_access_token
from fastmcp.server.providers import Provider

from lumen_studio.app.bus import CommandBus
from lumen_studio.domain.commands import (
    ApproveSpendCmd,
    SubmitOrderCmd,
    SubmitOrderStepInput,
    SubmitReworkCmd,
    VerifiedActor,
)
from lumen_studio.domain.types import (
    ActorKind,
    GateRejectedError,
    HumanGateScope,
    OrderPriority,
    require_strict_bool,
)
from lumen_studio.infra.auth.tokens import TokenService


class JwtTokenVerifier(TokenVerifier):
    """Verifies HS256 Lumen JWTs and projects non-human-gated scopes to FastMCP."""

    def __init__(self, tokens: TokenService) -> None:
        super().__init__()
        self._tokens = tokens

    async def verify_token(self, token: str) -> AccessToken | None:
        try:
            actor = self._tokens.verify_token(token)
        except GateRejectedError:
            return None
        return AccessToken(
            token=token,
            client_id=actor.actor_id,
            scopes=list(actor.scopes),
            subject=actor.actor_id,
            claims={"actor_kind": actor.actor_kind.value},
        )


def _actor_from_access_token(token: AccessToken | None) -> VerifiedActor:
    if token is None:
        raise GateRejectedError("Authentication required")
    raw_kind = str(token.claims.get("actor_kind", ActorKind.AGENT.value))
    return VerifiedActor(
        actor_id=token.client_id,
        actor_kind=ActorKind(raw_kind),
        scopes=frozenset(token.scopes),
    )


def create_mcp_server(
    bus_getter: Callable[[], CommandBus],
    tokens: TokenService,
) -> FastMCP:
    """Create the mounted FastMCP server enforcing server-side HumanGateScope filtering."""
    mcp = FastMCP(
        name="lumen-studio-mcp",
        version="0.1.0",
        auth=JwtTokenVerifier(tokens),
        mask_error_details=False,
    )

    @mcp.tool()
    async def list_studios() -> list[dict[str, object]]:
        """List registered Production House studios."""
        rows = await bus_getter().list_studios()
        return [
            {
                "id": str(row.id),
                "slug": row.slug,
                "display_name": row.display_name,
                "studio_role": row.studio_role,
                "status": row.status,
            }
            for row in rows
        ]

    @mcp.tool()
    async def get_order(order_id: str) -> dict[str, object]:
        """Inspect status and metadata for an existing production order."""
        row = await bus_getter().get_order(UUID(order_id))
        if row is None:
            raise ValueError(f"Unknown order {order_id}")
        return {
            "id": str(row.id),
            "client_id": row.client_id,
            "status": row.status,
            "priority": row.priority,
        }

    @mcp.tool()
    async def submit_order(
        idempotency_key: str,
        client_id: str,
        steps: list[dict[str, Any]],
        client_inputs: list[str] | None = None,
        requires_paid_spend: bool = False,
        max_usd: str = "0",
    ) -> dict[str, object]:
        """Commission an atomic or composite multi-studio ProductionOrder."""
        actor = _actor_from_access_token(get_access_token())
        paid = require_strict_bool(requires_paid_spend, field="requires_paid_spend")
        cmd = SubmitOrderCmd(
            idempotency_key=idempotency_key,
            client_id=client_id,
            client_inputs=list(client_inputs or []),
            priority=OrderPriority.P2,
            requires_paid_spend=paid,
            max_usd=Decimal(max_usd),
            steps=[SubmitOrderStepInput(**step) for step in steps],
        )
        row = await bus_getter().submit_order(actor, cmd)
        return {"id": str(row.id), "status": row.status}

    @mcp.tool()
    async def submit_rework(
        order_id: str,
        target_step_key: str,
        note: str,
        idempotency_key: str,
    ) -> dict[str, object]:
        """Request P0 surgical rework for a specific step key."""
        actor = _actor_from_access_token(get_access_token())
        rewound = await bus_getter().submit_rework(
            actor,
            SubmitReworkCmd(
                order_id=UUID(order_id),
                target_step_key=target_step_key,
                note=note,
                idempotency_key=idempotency_key,
            ),
        )
        return {"order_id": order_id, "rewound_task_ids": [str(tid) for tid in rewound]}

    @mcp.tool(auth=require_scopes(HumanGateScope.APPROVE_SPEND.value))
    async def approve_spend(order_id: str, approved: bool, note: str = "") -> dict[str, object]:
        """Human-only gate to approve or reject paid order spend (hidden from agent tools/list)."""
        actor = _actor_from_access_token(get_access_token())
        strict_approved = require_strict_bool(approved, field="approved")
        row = await bus_getter().approve_spend(
            actor,
            ApproveSpendCmd(order_id=UUID(order_id), approved=strict_approved, note=note),
        )
        return {
            "id": str(row.id),
            "status": row.status,
            "spend_approved_by_actor": row.spend_approved_by_actor,
        }

    return mcp


async def export_mcp_tool_contracts(mcp: FastMCP) -> list[dict[str, object]]:
    """Export all declared MCP tool contracts synchronously/offline for schema snapshots."""
    tools = await Provider.list_tools(mcp)
    return [
        {
            "name": tool.name,
            "description": tool.description or "",
            "parameters": tool.parameters,
        }
        for tool in sorted(tools, key=lambda item: item.name)
    ]
