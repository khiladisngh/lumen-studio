"""`lumen-node`: join the farm, inspect local node state, and run the pull loop."""

from __future__ import annotations

import asyncio
import json
import os
import sys
from pathlib import Path
from typing import Annotated
from uuid import UUID

import typer
from pydantic import BaseModel, ConfigDict, Field

from lumen_node.client import CycleResult, LumenNodeClient, run_cycle
from lumen_node.nimby import NimbyPolicy, NimbyWatcher, default_probe
from lumen_node.provisioner import Provisioner, ToolPack, ToolPackReport
from lumen_node.sandbox import TaskSandbox

TOKEN_ENV = "LUMEN_NODE_TOKEN"  # noqa: S105 - env var name, not a secret value


class NodeConfig(BaseModel):
    """Local node settings; the worker JWT is read from `LUMEN_NODE_TOKEN`, never stored."""

    model_config = ConfigDict(extra="forbid")

    server: str
    name: str
    capabilities: list[str] = Field(default_factory=list)
    slots: dict[str, int] = Field(default_factory=lambda: {"cpu": 1})
    tool_packs: list[ToolPack] = Field(default_factory=list)
    commands: dict[str, list[str]] = Field(default_factory=dict)
    nimby: NimbyPolicy = Field(default_factory=NimbyPolicy)
    lease_ttl_s: int = Field(default=60, gt=0)
    heartbeat_interval_s: float = Field(default=15.0, gt=0)
    poll_interval_s: float = Field(default=5.0, gt=0)
    task_timeout_s: float = Field(default=3600.0, gt=0)
    worker_id: UUID | None = None


app = typer.Typer(no_args_is_help=True, help="Pull-based Lumen farm worker node.")

ConfigOpt = Annotated[
    Path,
    typer.Option("--config", envvar="LUMEN_NODE_CONFIG", help="Path to the node JSON config."),
]
JsonOpt = Annotated[bool, typer.Option("--json/--human", help="Machine-readable JSON output.")]
_DEFAULT_CONFIG = Path.home() / ".lumen-node" / "node.json"


def _load(path: Path) -> NodeConfig:
    try:
        return NodeConfig.model_validate_json(path.read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise typer.BadParameter(f"Node config not found: {path}", param_hint="--config") from exc


def _token() -> str:
    token = os.environ.get(TOKEN_ENV, "").strip()
    if not token:
        raise typer.BadParameter(f"Set {TOKEN_ENV} to this node's worker token")
    return token


def _packs(reports: dict[str, ToolPackReport]) -> dict[str, dict[str, str]]:
    return {name: {"state": r.state.value, "hint": r.hint} for name, r in reports.items()}


def _emit(payload: dict[str, object], *, as_json: bool) -> None:
    if as_json:
        typer.echo(json.dumps(payload, default=str, sort_keys=True))
        return
    for key, value in payload.items():
        if isinstance(value, dict):
            typer.echo(f"{key}:")
            for sub_key, sub_value in value.items():
                shown = sub_value
                if isinstance(sub_value, dict):
                    shown = "  ".join(str(v) for v in sub_value.values() if v)
                typer.echo(f"  {sub_key}: {shown}")
        else:
            typer.echo(f"{key}: {value}")


async def _register(client: LumenNodeClient, cfg: NodeConfig, provisioner: Provisioner) -> UUID:
    provisioner.provision()
    return await client.register(
        name=cfg.name,
        os_platform=sys.platform,
        capabilities=[*cfg.capabilities, *provisioner.ready_capabilities()],
        slots_total=cfg.slots,
        tool_packs=[pack.name for pack in cfg.tool_packs],
    )


async def _join(cfg: NodeConfig, token: str, provisioner: Provisioner) -> UUID:
    async with LumenNodeClient(cfg.server, token) as client:
        return await _register(client, cfg, provisioner)


async def _run(cfg: NodeConfig, token: str, *, once: bool, as_json: bool) -> CycleResult:
    probe = default_probe()
    watcher = NimbyWatcher(probe, cfg.nimby) if probe is not None else None
    sandbox = TaskSandbox(timeout_s=cfg.task_timeout_s)
    async with LumenNodeClient(cfg.server, token) as client:
        await _register(client, cfg, Provisioner(cfg.tool_packs))
        while True:
            result = await run_cycle(
                client,
                commands=cfg.commands,
                sandbox=sandbox,
                watcher=watcher,
                lease_ttl_s=cfg.lease_ttl_s,
                heartbeat_interval_s=cfg.heartbeat_interval_s,
            )
            if once:
                return result
            if result.task_id is None:
                await asyncio.sleep(cfg.poll_interval_s)
            else:
                _emit(_cycle_payload(result), as_json=as_json)


def _cycle_payload(result: CycleResult) -> dict[str, object]:
    return {
        "status": result.status.value,
        "task_id": result.task_id,
        "outcome": result.outcome,
    }


@app.command()
def join(config: ConfigOpt = _DEFAULT_CONFIG, as_json: JsonOpt = False) -> None:
    """Provision tool packs, register with the farm and record the worker id."""
    cfg = _load(config)
    provisioner = Provisioner(cfg.tool_packs)
    worker_id = asyncio.run(_join(cfg, _token(), provisioner))
    cfg.worker_id = worker_id
    config.write_text(cfg.model_dump_json(indent=2), encoding="utf-8")
    payload: dict[str, object] = {
        "worker_id": worker_id,
        "capabilities": sorted({*cfg.capabilities, *provisioner.ready_capabilities()}),
        "tool_packs": _packs(provisioner.reports),
    }
    _emit(payload, as_json=as_json)


@app.command()
def status(config: ConfigOpt = _DEFAULT_CONFIG, as_json: JsonOpt = False) -> None:
    """Show local tool-pack readiness and NIMBY state without contacting the farm."""
    cfg = _load(config)
    probe = default_probe()
    watcher = NimbyWatcher(probe, cfg.nimby) if probe is not None else None
    nimby = watcher.poll(task_in_flight=False).value if watcher is not None else "not_applicable"
    payload: dict[str, object] = {
        "name": cfg.name,
        "server": cfg.server,
        "worker_id": cfg.worker_id,
        "nimby": nimby,
        "tool_packs": _packs(Provisioner(cfg.tool_packs).provision()),
    }
    _emit(payload, as_json=as_json)


@app.command()
def run(
    config: ConfigOpt = _DEFAULT_CONFIG,
    once: Annotated[bool, typer.Option("--once", help="Run a single pull cycle.")] = False,
    as_json: JsonOpt = False,
) -> None:
    """Pull tasks until interrupted (or one cycle with --once)."""
    cfg = _load(config)
    result = asyncio.run(_run(cfg, _token(), once=once, as_json=as_json))
    _emit(_cycle_payload(result), as_json=as_json)


if __name__ == "__main__":
    app()
