from __future__ import annotations

import asyncio
import json
import sys
from collections.abc import Coroutine
from pathlib import Path
from typing import Annotated, Any
from uuid import UUID

import typer

from lumen_studio.domain.commands import ApproveSpendCmd
from lumen_studio.domain.types import GateRejectedError, HumanGateScope
from lumen_studio.infra.auth.tokens import TokenService
from lumen_studio.infra.config import Settings, load_settings
from lumen_studio.infra.db.engine import create_engine_and_sessionmaker
from lumen_studio.sdk import PluginKind, PluginRegistry
from lumen_studio.surfaces.api.main import create_app
from lumen_studio.surfaces.mcp.server import export_mcp_tool_contracts

app = typer.Typer(name="lumen", help="Lumen Studio v2 Production House CLI")
studios_app = typer.Typer(help="Manage Production House studios")
orders_app = typer.Typer(help="Commission and inspect production orders")
plugins_app = typer.Typer(help="Inspect installed Studio plugins")
app.add_typer(studios_app, name="studios")
app.add_typer(orders_app, name="orders")
app.add_typer(plugins_app, name="plugins")


def _run_async[T](coro: Coroutine[Any, Any, T]) -> T:
    loop_factory = asyncio.SelectorEventLoop if sys.platform == "win32" else None
    return asyncio.run(coro, loop_factory=loop_factory)


@studios_app.command("list")
def list_studios_cmd() -> None:
    """List registered Production House studios as JSON."""
    settings = load_settings()

    async def _run() -> list[dict[str, object]]:
        engine, sessionmaker = create_engine_and_sessionmaker(settings)
        try:
            from lumen_studio.app.bus import CommandBus

            bus = CommandBus(sessionmaker)
            rows = await bus.list_studios()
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
        finally:
            await engine.dispose()

    payload = _run_async(_run())
    typer.echo(json.dumps(payload, indent=2))


@orders_app.command("approve-spend")
def approve_spend_cmd(
    order_id: UUID,
    approved: Annotated[bool, typer.Option("--approved/--rejected")],
    token: Annotated[str, typer.Option(envvar="LUMEN_AUTH_TOKEN")],
    jwt_secret: Annotated[str | None, typer.Option(envvar="LUMEN_JWT_SECRET")] = None,
    note: Annotated[str, typer.Option()] = "",
) -> None:
    """Execute the human-only spend approval gate, failing closed for non-human tokens."""
    secret = jwt_secret or load_settings().jwt_secret.get_secret_value()
    tokens = TokenService(secret)
    try:
        actor = tokens.verify_token(token)
        if not actor.has_human_scope(HumanGateScope.APPROVE_SPEND):
            raise GateRejectedError("Human actor with human:approve_spend scope required")
    except GateRejectedError as exc:
        typer.echo(json.dumps({"error": str(exc)}), err=True)
        raise typer.Exit(code=1) from exc

    settings = load_settings()

    async def _run() -> dict[str, object]:
        engine, sessionmaker = create_engine_and_sessionmaker(settings)
        try:
            from lumen_studio.app.bus import CommandBus

            bus = CommandBus(sessionmaker)
            row = await bus.approve_spend(
                actor,
                ApproveSpendCmd(order_id=order_id, approved=approved, note=note),
            )
            return {
                "id": str(row.id),
                "status": row.status,
                "spend_approved_by_actor": row.spend_approved_by_actor,
            }
        finally:
            await engine.dispose()

    typer.echo(json.dumps(_run_async(_run()), indent=2))


@plugins_app.command("list")
def list_plugins_cmd(
    kind: Annotated[PluginKind | None, typer.Option("--kind", help="Filter by plugin kind")] = None,
) -> None:
    """List discovered Studio plugins and manifests as JSON."""
    registry = PluginRegistry.discover()
    manifests = registry.list_by_kind(kind) if kind is not None else registry.list_all()
    typer.echo(json.dumps([manifest.model_dump(mode="json") for manifest in manifests], indent=2))


@app.command("gen-contracts")
def gen_contracts_cmd(
    out: Annotated[Path, typer.Option("--out", help="Output directory for schemas")] = Path(
        "contracts"
    ),
) -> None:
    """Export REST OpenAPI 3.1 JSON and FastMCP tool schema snapshots."""
    settings: Settings = load_settings()
    api_app = create_app(settings)
    openapi_schema = api_app.openapi()
    tools_manifest = _run_async(export_mcp_tool_contracts(api_app.state.mcp))

    out.mkdir(parents=True, exist_ok=True)
    (out / "openapi.json").write_text(json.dumps(openapi_schema, indent=2), encoding="utf-8")
    (out / "mcp_tools.json").write_text(
        json.dumps({"tools": tools_manifest}, indent=2), encoding="utf-8"
    )
    typer.echo(json.dumps({"written": [str(out / "openapi.json"), str(out / "mcp_tools.json")]}))
