from __future__ import annotations

import asyncio
import json
import shutil
import sys
from collections.abc import Callable, Coroutine
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Annotated, Any, NoReturn
from uuid import UUID

import typer
from pydantic import BaseModel, ValidationError

from lumen_studio.domain.commands import (
    ApproveSpendCmd,
    CreateStudioCmd,
    CreateStudioRevisionCmd,
    MarkOrderDeliveredCmd,
    SubmitOrderCmd,
    SubmitReworkCmd,
    VerifiedActor,
)
from lumen_studio.domain.types import (
    GateRejectedError,
    HumanGateScope,
    RecipeValidationError,
)
from lumen_studio.infra.agents import VIDEO_EXTENSIONS, measure_attachments
from lumen_studio.infra.auth.tokens import TokenService
from lumen_studio.infra.config import Settings, load_settings
from lumen_studio.infra.db.engine import create_engine_and_sessionmaker
from lumen_studio.infra.db.models import OrderRow
from lumen_studio.sdk import PluginKind, PluginRegistry
from lumen_studio.surfaces.api.main import create_app
from lumen_studio.surfaces.mcp.server import export_mcp_tool_contracts

if TYPE_CHECKING:
    from lumen_studio.app.bus import CommandBus

app = typer.Typer(name="lumen", help="Lumen Studio v2 Production House CLI")
studios_app = typer.Typer(help="Manage Production House studios")
orders_app = typer.Typer(help="Commission and inspect production orders")
farm_app = typer.Typer(help="Inspect farm state and manage resource gates")
agents_app = typer.Typer(help="Inspect agent routing policies and live fallbacks")
plugins_app = typer.Typer(help="Inspect installed Studio plugins")
app.add_typer(studios_app, name="studios")
app.add_typer(orders_app, name="orders")
app.add_typer(farm_app, name="farm")
app.add_typer(agents_app, name="agents")
app.add_typer(plugins_app, name="plugins")


def _run_async[T](coro: Coroutine[Any, Any, T]) -> T:
    loop_factory = asyncio.SelectorEventLoop if sys.platform == "win32" else None
    return asyncio.run(coro, loop_factory=loop_factory)


def _fail_json(message: str, *, cause: BaseException | None = None) -> NoReturn:
    typer.echo(json.dumps({"error": message}), err=True)
    raise typer.Exit(code=1) from cause


def _verify_actor(
    token: str,
    jwt_secret: str | None = None,
    *,
    required_human_scope: HumanGateScope | None = None,
) -> VerifiedActor:
    secret = jwt_secret or load_settings().jwt_secret.get_secret_value()
    tokens = TokenService(secret)
    try:
        actor = tokens.verify_token(token)
        if required_human_scope is not None and not actor.has_human_scope(required_human_scope):
            raise GateRejectedError(f"Human actor with {required_human_scope.value} scope required")
    except GateRejectedError as exc:
        _fail_json(str(exc), cause=exc)
    return actor


def _read_json_input(spec_file: Path | None, spec_json: str | None) -> dict[str, Any]:
    if (spec_file is None) == (spec_json is None):
        _fail_json("Provide exactly one of --spec-file or --spec-json")
    try:
        raw_text = (
            spec_file.read_text(encoding="utf-8") if spec_file is not None else (spec_json or "")
        )
        parsed = json.loads(raw_text)
    except (OSError, json.JSONDecodeError) as exc:
        _fail_json(f"Invalid JSON spec input: {exc}", cause=exc)
    if not isinstance(parsed, dict):
        _fail_json("JSON spec payload must be a JSON object")
    return parsed


def _validate_model[ModelT: BaseModel](model_cls: type[ModelT], payload: dict[str, Any]) -> ModelT:
    try:
        return model_cls.model_validate(payload)
    except (ValidationError, TypeError, ValueError) as exc:
        _fail_json(str(exc), cause=exc)


def _run_with_bus[T](fn: Callable[[CommandBus], Coroutine[Any, Any, T]]) -> T:
    settings = load_settings()

    async def _runner() -> T:
        engine, sessionmaker = create_engine_and_sessionmaker(settings)
        try:
            from lumen_studio.app.bus import CommandBus

            return await fn(CommandBus(sessionmaker))
        finally:
            await engine.dispose()

    try:
        return _run_async(_runner())
    except (
        GateRejectedError,
        RecipeValidationError,
        LookupError,
        ValueError,
        ValidationError,
        TypeError,
    ) as exc:
        _fail_json(str(exc), cause=exc)


def _serialize_order(row: OrderRow) -> dict[str, object]:
    return {
        "id": str(row.id),
        "idempotency_key": row.idempotency_key,
        "client_id": row.client_id,
        "external_ref": row.external_ref,
        "priority": row.priority,
        "status": row.status,
        "active_deliverable_id": (
            str(row.active_deliverable_id) if row.active_deliverable_id else None
        ),
        "spend_approved_by_actor": row.spend_approved_by_actor,
    }


@studios_app.command("list")
def list_studios_cmd() -> None:
    """List registered Production House studios as JSON."""
    rows = _run_with_bus(lambda bus: bus.list_studios())
    payload = [
        {
            "id": str(row.id),
            "slug": row.slug,
            "display_name": row.display_name,
            "engine_plugin": row.engine_plugin,
            "studio_role": row.studio_role,
            "active_revision_id": (str(row.active_revision_id) if row.active_revision_id else None),
            "status": row.status,
        }
        for row in rows
    ]
    typer.echo(json.dumps(payload, indent=2))


@studios_app.command("create")
def create_studio_cmd(
    token: Annotated[str, typer.Option("--token", envvar="LUMEN_AUTH_TOKEN")],
    jwt_secret: Annotated[str | None, typer.Option("--jwt-secret", envvar="LUMEN_JWT_SECRET")] = (
        None
    ),
    spec_file: Annotated[Path | None, typer.Option("--spec-file")] = None,
    spec_json: Annotated[str | None, typer.Option("--spec-json")] = None,
) -> None:
    """Register a new Production House studio and initial revision."""
    actor = _verify_actor(token, jwt_secret)
    cmd = _validate_model(CreateStudioCmd, _read_json_input(spec_file, spec_json))
    row = _run_with_bus(lambda bus: bus.create_studio(actor, cmd))
    typer.echo(
        json.dumps(
            {
                "id": str(row.id),
                "slug": row.slug,
                "display_name": row.display_name,
                "engine_plugin": row.engine_plugin,
                "studio_role": row.studio_role,
                "active_revision_id": (
                    str(row.active_revision_id) if row.active_revision_id else None
                ),
                "status": row.status,
            },
            indent=2,
        )
    )


@studios_app.command("revise")
def revise_studio_cmd(
    slug: Annotated[str, typer.Argument(help="Target studio slug")],
    token: Annotated[str, typer.Option("--token", envvar="LUMEN_AUTH_TOKEN")],
    jwt_secret: Annotated[str | None, typer.Option("--jwt-secret", envvar="LUMEN_JWT_SECRET")] = (
        None
    ),
    spec_file: Annotated[Path | None, typer.Option("--spec-file")] = None,
    spec_json: Annotated[str | None, typer.Option("--spec-json")] = None,
) -> None:
    """Create and activate a new immutable revision for an existing studio."""
    actor = _verify_actor(token, jwt_secret)
    payload = dict(_read_json_input(spec_file, spec_json))
    if "studio_slug" in payload:
        if payload["studio_slug"] != slug:
            _fail_json("Payload studio_slug does not match argument slug")
    else:
        payload["studio_slug"] = slug
    if isinstance(payload.get("revision"), dict) and "studio_slug" not in payload["revision"]:
        payload["revision"] = {**payload["revision"], "studio_slug": slug}

    cmd = _validate_model(CreateStudioRevisionCmd, payload)
    rev = _run_with_bus(lambda bus: bus.create_studio_revision(actor, cmd))
    typer.echo(
        json.dumps(
            {
                "id": str(rev.id),
                "studio_id": str(rev.studio_id),
                "rev_num": rev.rev_num,
                "consumes_products": rev.consumes_products,
                "produces_products": rev.produces_products,
                "config_sha256": rev.config_sha256,
            },
            indent=2,
        )
    )


@orders_app.command("submit")
def submit_order_cmd(
    token: Annotated[str, typer.Option("--token", envvar="LUMEN_AUTH_TOKEN")],
    jwt_secret: Annotated[str | None, typer.Option("--jwt-secret", envvar="LUMEN_JWT_SECRET")] = (
        None
    ),
    spec_file: Annotated[Path | None, typer.Option("--spec-file")] = None,
    spec_json: Annotated[str | None, typer.Option("--spec-json")] = None,
) -> None:
    """Submit a single- or multi-studio production order."""
    actor = _verify_actor(token, jwt_secret)
    cmd = _validate_model(SubmitOrderCmd, _read_json_input(spec_file, spec_json))
    row = _run_with_bus(lambda bus: bus.submit_order(actor, cmd))
    typer.echo(json.dumps(_serialize_order(row), indent=2))


@orders_app.command("get")
def get_order_cmd(
    order_id: Annotated[UUID, typer.Argument(help="Order UUID")],
) -> None:
    """Fetch order state and metadata by UUID."""
    row = _run_with_bus(lambda bus: bus.get_order(order_id))
    if row is None:
        _fail_json(f"Order {order_id} not found")
    typer.echo(json.dumps(_serialize_order(row), indent=2))


@orders_app.command("costs")
def get_order_costs_cmd(
    order_id: Annotated[UUID, typer.Argument(help="Order UUID")],
) -> None:
    """Inspect itemized cost ledger entries and total USD reserved/settled for an order."""
    payload = _run_with_bus(lambda bus: bus.get_order_costs(order_id))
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
    actor = _verify_actor(
        token,
        jwt_secret,
        required_human_scope=HumanGateScope.APPROVE_SPEND,
    )
    row = _run_with_bus(
        lambda bus: bus.approve_spend(
            actor,
            ApproveSpendCmd(order_id=order_id, approved=approved, note=note),
        )
    )
    typer.echo(
        json.dumps(
            {
                "id": str(row.id),
                "status": row.status,
                "spend_approved_by_actor": row.spend_approved_by_actor,
            },
            indent=2,
        )
    )


@orders_app.command("rework")
def rework_order_cmd(
    order_id: Annotated[UUID, typer.Argument(help="Order UUID")],
    step: Annotated[str, typer.Option("--step", help="Target step_key to rewind from")],
    note: Annotated[str, typer.Option("--note", help="Surgical rework instruction")],
    idempotency_key: Annotated[str, typer.Option("--idempotency-key", help="Idempotency key")],
    token: Annotated[str, typer.Option("--token", envvar="LUMEN_AUTH_TOKEN")],
    jwt_secret: Annotated[str | None, typer.Option("--jwt-secret", envvar="LUMEN_JWT_SECRET")] = (
        None
    ),
) -> None:
    """Request P0 surgical rework from a target recipe step while keeping upstream assets."""
    actor = _verify_actor(token, jwt_secret)
    cmd = _validate_model(
        SubmitReworkCmd,
        {
            "order_id": str(order_id),
            "target_step_key": step,
            "note": note,
            "idempotency_key": idempotency_key,
        },
    )
    rewound = _run_with_bus(lambda bus: bus.submit_rework(actor, cmd))
    typer.echo(
        json.dumps(
            {"order_id": str(order_id), "rewound_task_ids": [str(tid) for tid in rewound]},
            indent=2,
        )
    )


@orders_app.command("deliver")
def deliver_order_cmd(
    order_id: Annotated[UUID, typer.Argument(help="Order UUID")],
    token: Annotated[str, typer.Option("--token", envvar="LUMEN_AUTH_TOKEN")],
    jwt_secret: Annotated[str | None, typer.Option("--jwt-secret", envvar="LUMEN_JWT_SECRET")] = (
        None
    ),
    spec_file: Annotated[Path | None, typer.Option("--spec-file")] = None,
    spec_json: Annotated[str | None, typer.Option("--spec-json")] = None,
) -> None:
    """Mark an order delivered after validating QA verdict hash binding and clean copy."""
    actor = _verify_actor(token, jwt_secret)
    payload = dict(_read_json_input(spec_file, spec_json))
    if "order_id" in payload:
        try:
            payload_oid = UUID(str(payload["order_id"]))
        except ValueError as exc:
            _fail_json(f"Invalid payload order_id: {exc}", cause=exc)
        if payload_oid != order_id:
            _fail_json("Payload order_id does not match argument order_id")
    payload["order_id"] = str(order_id)

    cmd = _validate_model(MarkOrderDeliveredCmd, payload)
    deliverable = _run_with_bus(lambda bus: bus.mark_order_delivered(actor, cmd))
    typer.echo(
        json.dumps(
            {
                "deliverable_id": str(deliverable.id),
                "order_id": str(deliverable.order_id),
                "version_num": deliverable.version_num,
                "content_digest_sha256": deliverable.content_digest_sha256,
            },
            indent=2,
        )
    )


@farm_app.command("status")
def farm_status_cmd() -> None:
    """Inspect workers, active resource gates, and queued/running task counts."""
    payload = _run_with_bus(lambda bus: bus.get_farm_status())
    typer.echo(json.dumps(payload, indent=2))


@farm_app.command("gate")
def farm_gate_cmd(
    capability: Annotated[str, typer.Argument(help="Target capability gate key")],
    paused: Annotated[bool, typer.Option("--paused/--resumed")],
    token: Annotated[str, typer.Option("--token", envvar="LUMEN_AUTH_TOKEN")],
    jwt_secret: Annotated[str | None, typer.Option("--jwt-secret", envvar="LUMEN_JWT_SECRET")] = (
        None
    ),
    reason: Annotated[str, typer.Option("--reason")] = "",
    paused_until: Annotated[str | None, typer.Option("--paused-until")] = None,
) -> None:
    """Pause or resume scheduling for a specific farm capability gate."""
    actor = _verify_actor(token, jwt_secret)
    parsed_until: datetime | None = None
    if paused_until is not None:
        try:
            parsed_until = datetime.fromisoformat(paused_until)
        except ValueError as exc:
            _fail_json(f"Invalid --paused-until ISO-8601 timestamp: {exc}", cause=exc)
        if parsed_until.tzinfo is None:
            parsed_until = parsed_until.replace(tzinfo=UTC)

    _run_with_bus(
        lambda bus: bus.set_resource_gate(
            actor,
            capability=capability,
            paused=paused,
            paused_until=parsed_until,
            reason=reason,
        )
    )
    typer.echo(
        json.dumps(
            {
                "capability": capability,
                "paused": paused,
                "paused_until": parsed_until.isoformat() if parsed_until else None,
                "reason": reason,
            },
            indent=2,
        )
    )


@agents_app.command("routes")
def agent_routes_cmd(
    role: Annotated[str | None, typer.Option("--role", help="Inspect a single role")] = None,
) -> None:
    """Resolve live primary/fallback agent routes against active PG19 resource gates."""
    payload = _run_with_bus(lambda bus: bus.get_agent_routes(role_name=role))
    typer.echo(json.dumps(payload, indent=2))


@agents_app.command("media-check")
def media_check_cmd(
    files: Annotated[list[Path], typer.Argument(help="Media and reference files to measure")],
    budget_mb: Annotated[
        float, typer.Option("--budget-mb", help="Inline media budget in MiB")
    ] = 16.0,
) -> None:
    """Measure combined byte budget across media and ref attachments before Mode B runs."""
    if budget_mb <= 0:
        _fail_json("--budget-mb must be > 0")
    try:
        measured = measure_attachments(files)
    except FileNotFoundError as exc:
        _fail_json(str(exc), cause=exc)

    budget_bytes = int(budget_mb * 1024 * 1024)
    total_bytes = sum(size for _, size in measured)
    payload = {
        "budget_bytes": budget_bytes,
        "total_bytes": total_bytes,
        "needs_proxy": total_bytes > budget_bytes,
        "ffmpeg_available": shutil.which("ffmpeg") is not None,
        "files": [
            {
                "path": str(path),
                "bytes": size,
                "is_video": path.suffix.lower() in VIDEO_EXTENSIONS,
            }
            for path, size in measured
        ],
    }
    typer.echo(json.dumps(payload, indent=2))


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
