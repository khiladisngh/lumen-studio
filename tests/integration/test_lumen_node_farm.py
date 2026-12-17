from __future__ import annotations

import hashlib
import sys
from collections import deque
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from decimal import Decimal
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI
from httpx import ASGITransport
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from lumen_node.client import BlobIntegrityError, LeaseLostError, LumenNodeClient, run_cycle
from lumen_node.nimby import NimbyPolicy, NimbyWatcher
from lumen_node.provisioner import Provisioner, ToolPack
from lumen_node.sandbox import TaskSandbox
from lumen_studio.domain.types import (
    JobKind,
    OrderPriority,
    OrderStatus,
    TaskStatus,
    ToolPackState,
    WorkerStatus,
)
from lumen_studio.infra.auth.tokens import TokenService
from lumen_studio.infra.config import Settings
from lumen_studio.infra.db.models import OrderRow, TaskRow, WorkerRow
from lumen_studio.infra.farm.orchestrator import PgFarmOrchestrator, TaskSpec
from lumen_studio.surfaces.api.main import create_app

ACTIVE_S = 0.0
IDLE_S = 3600.0
POLICY = NimbyPolicy(idle_threshold_s=300.0, blocking_processes=frozenset({"Blender.exe"}))
UPPERCASE_SCRIPT = (
    "import pathlib; "
    "src = pathlib.Path('in/brief.txt').read_text(); "
    "pathlib.Path('out/result.txt').write_text(src.upper())"
)
SLOW_SCRIPT = "import pathlib, time; time.sleep(0.6); pathlib.Path('out/done.txt').write_text('ok')"


class FakeProbe:
    """Replays idle readings; the last one repeats forever."""

    def __init__(self, *idle_s: float, processes: frozenset[str] = frozenset()) -> None:
        self._idle = deque(idle_s)
        self._processes = processes

    def idle_seconds(self) -> float:
        return self._idle.popleft() if len(self._idle) > 1 else self._idle[0]

    def running_processes(self) -> frozenset[str]:
        return self._processes


@dataclass
class Farm:
    app: FastAPI
    orch: PgFarmOrchestrator
    sessionmaker: async_sessionmaker[AsyncSession]
    order_id: UUID
    tokens: TokenService

    def running(self) -> AbstractAsyncContextManager[object]:
        """App lifespan; entered inside each test body so setup and teardown share a task."""
        return self.app.router.lifespan_context(self.app)

    def node(self, name: str) -> LumenNodeClient:
        token = self.tokens.issue_worker_token(name)
        return LumenNodeClient("http://test", token, transport=ASGITransport(app=self.app))


@pytest.fixture
async def farm(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
    pg_settings: Settings,
    tmp_path: Path,
) -> Farm:
    _engine, sessionmaker = pg_db
    settings = pg_settings.model_copy(update={"blob_root": tmp_path / "cas"})
    order_id = uuid4()
    async with sessionmaker() as session:
        session.add(
            OrderRow(
                id=order_id,
                idempotency_key=f"ord-{order_id}",
                client_id="lumen-social",
                priority=OrderPriority.P2.value,
                context_snapshot_json={},
                recipe_snapshot_json={},
                budget_cap_json={"max_usd": str(Decimal("0.00"))},
                status=OrderStatus.RUNNING.value,
            )
        )
        await session.commit()
    return Farm(
        app=create_app(settings),
        orch=PgFarmOrchestrator(sessionmaker),
        sessionmaker=sessionmaker,
        order_id=order_id,
        tokens=TokenService(settings.jwt_secret.get_secret_value()),
    )


async def _enqueue(
    farm: Farm,
    *,
    capabilities: list[str],
    task_type: str = "render_text",
    input_refs: dict[str, object] | None = None,
) -> UUID:
    task_id = uuid4()
    await farm.orch.enqueue_job(
        order_id=farm.order_id,
        job_kind=JobKind.PRODUCE,
        priority=OrderPriority.P2,
        correlation_id=f"corr-{task_id}",
        tasks=[
            TaskSpec(
                id=task_id,
                step_key="render",
                stage_key="render",
                task_type=task_type,
                required_capabilities=capabilities,
                slot_cost={"cpu": 1},
                idempotency_key=f"t-{task_id}",
                input_refs=input_refs or {},
            )
        ],
        deps=[],
    )
    return task_id


async def _task(farm: Farm, task_id: UUID) -> TaskRow:
    async with farm.sessionmaker() as session:
        row = await session.get(TaskRow, task_id)
    assert row is not None
    return row


async def _worker_status(farm: Farm, worker_id: UUID) -> str:
    async with farm.sessionmaker() as session:
        row = await session.get(WorkerRow, worker_id)
    assert row is not None
    return row.status


async def _register(node: LumenNodeClient, name: str, capabilities: list[str]) -> UUID:
    return await node.register(
        name=name,
        os_platform="windows",
        capabilities=capabilities,
        slots_total={"cpu": 2},
    )


def test_nimby_watcher_transitions_and_blocking_processes() -> None:
    watcher = NimbyWatcher(FakeProbe(IDLE_S, ACTIVE_S, ACTIVE_S, IDLE_S), POLICY)
    assert watcher.poll(task_in_flight=False) == WorkerStatus.AWAKE
    assert watcher.poll(task_in_flight=True) == WorkerStatus.DRAINING
    assert watcher.poll(task_in_flight=False) == WorkerStatus.NIMBY_LOCKED
    assert watcher.poll(task_in_flight=False) == WorkerStatus.AWAKE

    gaming = NimbyWatcher(FakeProbe(IDLE_S, processes=frozenset({"blender.exe"})), POLICY)
    assert gaming.poll(task_in_flight=False) == WorkerStatus.NIMBY_LOCKED
    with pytest.raises(TypeError):
        gaming.poll(task_in_flight=1)  # ty: ignore[invalid-argument-type]


@pytest.mark.asyncio
async def test_registration_and_nimby_lock_keeps_tasks_queued(farm: Farm) -> None:
    async with farm.running(), farm.node("andromeda") as node:
        worker_id = await _register(node, "andromeda", ["cpu"])
        assert node.worker_id == worker_id
        assert await _worker_status(farm, worker_id) == WorkerStatus.AWAKE.value

        brief = await node.upload_blob(b"quiet render", mime="text/plain")
        task_id = await _enqueue(
            farm, capabilities=["cpu"], input_refs={"blobs": {"brief.txt": brief.sha256}}
        )
        commands = {"render_text": [sys.executable, "-c", UPPERCASE_SCRIPT]}
        watcher = NimbyWatcher(FakeProbe(ACTIVE_S, ACTIVE_S, IDLE_S), POLICY)
        sandbox = TaskSandbox(timeout_s=30)

        locked = await run_cycle(node, commands=commands, sandbox=sandbox, watcher=watcher)
        assert locked.status == WorkerStatus.NIMBY_LOCKED
        assert locked.task_id is None
        assert await _worker_status(farm, worker_id) == WorkerStatus.NIMBY_LOCKED.value
        assert await node.claim() is None
        assert (await _task(farm, task_id)).status == TaskStatus.QUEUED.value

        still_locked = await run_cycle(node, commands=commands, sandbox=sandbox, watcher=watcher)
        assert still_locked.status == WorkerStatus.NIMBY_LOCKED
        assert (await _task(farm, task_id)).status == TaskStatus.QUEUED.value

        awake = await run_cycle(node, commands=commands, sandbox=sandbox, watcher=watcher)
        assert awake.status == WorkerStatus.AWAKE
        assert awake.task_id == task_id
        assert awake.outcome == TaskStatus.SUCCEEDED.value
        assert await _worker_status(farm, worker_id) == WorkerStatus.AWAKE.value


@pytest.mark.asyncio
async def test_user_return_mid_task_drains_then_locks(farm: Farm) -> None:
    async with farm.running(), farm.node("andromeda") as node:
        worker_id = await _register(node, "andromeda", ["cpu"])
        task_id = await _enqueue(farm, capabilities=["cpu"])
        commands = {"render_text": [sys.executable, "-c", SLOW_SCRIPT]}
        watcher = NimbyWatcher(FakeProbe(IDLE_S, ACTIVE_S), POLICY)
        sandbox = TaskSandbox(timeout_s=30)

        drained = await run_cycle(
            node,
            commands=commands,
            sandbox=sandbox,
            watcher=watcher,
            heartbeat_interval_s=0.05,
        )
        assert drained.task_id == task_id
        assert drained.status == WorkerStatus.DRAINING
        assert drained.outcome == TaskStatus.SUCCEEDED.value
        assert await _worker_status(farm, worker_id) == WorkerStatus.DRAINING.value
        assert node.leases == {}

        locked = await run_cycle(node, commands=commands, sandbox=sandbox, watcher=watcher)
        assert locked.status == WorkerStatus.NIMBY_LOCKED
        assert await _worker_status(farm, worker_id) == WorkerStatus.NIMBY_LOCKED.value


@pytest.mark.asyncio
async def test_tool_pack_ready_vs_needs_prereq_gates_capabilities(farm: Farm) -> None:
    packs = [
        ToolPack(name="python", binaries=("python",), capabilities=("pack:python",)),
        ToolPack(
            name="blender",
            binaries=("blender",),
            capabilities=("pack:blender",),
            install_hint="install Blender 5.2 LTS",
        ),
        ToolPack(name="flow", auth_env=("LUMEN_FLOW_TOKEN",), capabilities=("pack:flow",)),
    ]
    provisioner = Provisioner(
        packs,
        which=lambda binary: f"/opt/bin/{binary}" if binary == "python" else None,
        environ={},
    )
    assert {r.state for r in provisioner.reports.values()} == {ToolPackState.PROVISIONING}

    reports = provisioner.provision()
    assert reports["python"].state == ToolPackState.READY
    assert reports["blender"].state == ToolPackState.NEEDS_PREREQ
    assert "blender" in reports["blender"].hint and "Blender 5.2" in reports["blender"].hint
    assert reports["flow"].state == ToolPackState.NEEDS_AUTH
    assert "LUMEN_FLOW_TOKEN" in reports["flow"].hint
    assert provisioner.ready_capabilities() == {"pack:python"}

    async with farm.running(), farm.node("andromeda") as node:
        await node.register(
            name="andromeda",
            os_platform="windows",
            capabilities=["cpu", *provisioner.ready_capabilities()],
            slots_total={"cpu": 2},
            tool_packs=[pack.name for pack in packs],
        )
        blender_task = await _enqueue(farm, capabilities=["pack:blender"])
        python_task = await _enqueue(farm, capabilities=["pack:python"])

        claimed = await node.claim()
        assert claimed is not None and claimed.id == python_task
        assert node.leases == {python_task: claimed.lease_epoch}
        assert await node.claim() is None
        assert (await _task(farm, blender_task)).status == TaskStatus.QUEUED.value


@pytest.mark.asyncio
async def test_claim_sandbox_cas_upload_and_complete(farm: Farm) -> None:
    async with farm.running(), farm.node("andromeda") as node:
        await _register(node, "andromeda", ["cpu"])
        brief = await node.upload_blob(b"lumen node render", mime="text/plain")
        assert brief.sha256 == hashlib.sha256(b"lumen node render").hexdigest()
        task_id = await _enqueue(
            farm, capabilities=["cpu"], input_refs={"blobs": {"brief.txt": brief.sha256}}
        )

        result = await run_cycle(
            node,
            commands={"render_text": [sys.executable, "-c", UPPERCASE_SCRIPT]},
            sandbox=TaskSandbox(timeout_s=30),
        )
        assert result.task_id == task_id
        assert result.outcome == TaskStatus.SUCCEEDED.value
        assert node.leases == {}

        row = await _task(farm, task_id)
        assert row.status == TaskStatus.SUCCEEDED.value
        assert row.lease_epoch == 1
        out_ref = row.output_refs["blobs"]["result.txt"]
        expected = b"LUMEN NODE RENDER"
        assert out_ref == {
            "sha256": hashlib.sha256(expected).hexdigest(),
            "bytes_size": len(expected),
            "mime": "text/plain",
        }
        assert await node.download_blob(out_ref["sha256"]) == expected


@pytest.mark.asyncio
async def test_failed_command_reports_episode_fault_and_requeues(farm: Farm) -> None:
    async with farm.running(), farm.node("andromeda") as node:
        await _register(node, "andromeda", ["cpu"])
        task_id = await _enqueue(farm, capabilities=["cpu"])
        result = await run_cycle(
            node,
            commands={"render_text": [sys.executable, "-c", "raise SystemExit(3)"]},
            sandbox=TaskSandbox(timeout_s=30),
        )
        assert result.outcome == TaskStatus.QUEUED.value
        row = await _task(farm, task_id)
        assert row.fault_domain == "episode"
        assert row.attempt == 1


@pytest.mark.asyncio
async def test_stale_lease_epoch_completion_is_rejected_409(farm: Farm) -> None:
    async with (
        farm.running(),
        farm.node("andromeda-zombie") as zombie,
        farm.node("pinwheel") as healthy,
    ):
        await _register(zombie, "andromeda-zombie", ["cpu"])
        await _register(healthy, "pinwheel", ["cpu"])
        task_id = await _enqueue(farm, capabilities=["cpu"])

        stale = await zombie.claim()
        assert stale is not None and stale.id == task_id and stale.lease_epoch == 1
        await farm.orch.rewind_from_stage(job_id=stale.job_id, stage_key="render")

        fresh = await healthy.claim()
        assert fresh is not None and fresh.id == task_id and fresh.lease_epoch == 2

        with pytest.raises(LeaseLostError):
            await zombie.complete(stale, succeeded=True, output_refs={"rogue": "overwrite"})
        assert zombie.leases == {}

        status = await healthy.complete(fresh, succeeded=True, output_refs={"ok": True})
        assert status == TaskStatus.SUCCEEDED.value
        row = await _task(farm, task_id)
        assert row.output_refs == {"ok": True}


@pytest.mark.asyncio
async def test_download_rejects_tampered_blob_bytes() -> None:
    digest = hashlib.sha256(b"original").hexdigest()

    def tampering(request: httpx.Request) -> httpx.Response:
        assert request.url.path == f"/api/blobs/{digest}"
        return httpx.Response(200, content=b"tampered")

    async with LumenNodeClient(
        "http://test", "worker-token", transport=httpx.MockTransport(tampering)
    ) as node:
        with pytest.raises(BlobIntegrityError):
            await node.download_blob(digest)
        with pytest.raises(BlobIntegrityError):
            await node.download_blob("../etc/passwd")
