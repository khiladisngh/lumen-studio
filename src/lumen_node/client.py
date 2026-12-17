"""Pull-based farm client and the node's claim -> sandbox -> CAS -> complete work cycle."""

from __future__ import annotations

import asyncio
import hashlib
import json
import mimetypes
import re
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass
from types import TracebackType
from typing import Any, Self
from uuid import UUID

import httpx

from lumen_node.nimby import NimbyWatcher
from lumen_node.sandbox import TaskSandbox
from lumen_studio.domain.types import FaultDomain, WorkerStatus

_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
TASK_SPEC_NAME = "task.json"


class LeaseLostError(Exception):
    """The server fenced this completion off (`409`): another worker holds a newer lease_epoch."""


class BlobIntegrityError(Exception):
    """CAS bytes or server echo did not match the expected SHA-256 digest."""


@dataclass(frozen=True)
class NodeTask:
    id: UUID
    job_id: UUID
    step_key: str
    stage_key: str
    task_type: str
    lease_epoch: int
    attempt: int
    input_refs: dict[str, Any]
    slot_cost: dict[str, int]


@dataclass(frozen=True)
class BlobRef:
    sha256: str
    bytes_size: int
    mime: str


@dataclass(frozen=True)
class CycleResult:
    status: WorkerStatus
    task_id: UUID | None = None
    outcome: str | None = None


def _require_digest(sha256: str) -> str:
    if _SHA256_RE.fullmatch(sha256) is None:
        raise BlobIntegrityError(f"Invalid SHA-256 digest: {sha256!r}")
    return sha256


class LumenNodeClient:
    """Worker-JWT HTTP client that tracks the lease_epoch of every task it holds."""

    def __init__(
        self,
        base_url: str,
        token: str,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        timeout_s: float = 30.0,
    ) -> None:
        self._token_hash = hashlib.sha256(token.encode()).hexdigest()
        self._http = httpx.AsyncClient(
            base_url=base_url,
            transport=transport,
            headers={"Authorization": f"Bearer {token}"},
            timeout=timeout_s,
        )
        self.worker_id: UUID | None = None
        self.leases: dict[UUID, int] = {}

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        await self._http.aclose()

    def _require_worker(self) -> UUID:
        if self.worker_id is None:
            raise RuntimeError("Node is not registered; call register() first")
        return self.worker_id

    async def register(
        self,
        *,
        name: str,
        os_platform: str,
        capabilities: Sequence[str],
        slots_total: Mapping[str, int],
        tool_packs: Sequence[str] = (),
    ) -> UUID:
        res = await self._http.post(
            "/api/farm/workers/register",
            json={
                "name": name,
                "token_hash": self._token_hash,
                "os_platform": os_platform,
                "capabilities": sorted(set(capabilities)),
                "slots_total": dict(slots_total),
                "assigned_tool_packs": list(tool_packs),
            },
        )
        res.raise_for_status()
        self.worker_id = UUID(res.json()["id"])
        return self.worker_id

    async def heartbeat(self, status: WorkerStatus, *, lease_ttl_s: int = 60) -> None:
        """Report NIMBY status and renew the lease of every task still held."""
        res = await self._http.post(
            f"/api/farm/workers/{self._require_worker()}/heartbeat",
            json={
                "status": status.value,
                "active_task_epochs": {str(tid): epoch for tid, epoch in self.leases.items()},
                "lease_ttl_s": lease_ttl_s,
            },
        )
        res.raise_for_status()

    async def claim(self, *, lease_ttl_s: int = 60) -> NodeTask | None:
        res = await self._http.post(
            "/api/farm/tasks/claim",
            json={"worker_id": str(self._require_worker()), "lease_ttl_s": lease_ttl_s},
        )
        res.raise_for_status()
        raw = res.json()["task"]
        if raw is None:
            return None
        task = NodeTask(
            id=UUID(raw["id"]),
            job_id=UUID(raw["job_id"]),
            step_key=raw["step_key"],
            stage_key=raw["stage_key"],
            task_type=raw["task_type"],
            lease_epoch=int(raw["lease_epoch"]),
            attempt=int(raw["attempt"]),
            input_refs=dict(raw["input_refs"]),
            slot_cost={str(k): int(v) for k, v in raw["slot_cost"].items()},
        )
        self.leases[task.id] = task.lease_epoch
        return task

    async def complete(
        self,
        task: NodeTask,
        *,
        succeeded: bool,
        output_refs: Mapping[str, Any],
        fault_domain: FaultDomain | None = None,
    ) -> str:
        """Fenced completion; raises `LeaseLostError` when the server answers `409`."""
        try:
            res = await self._http.post(
                f"/api/farm/tasks/{task.id}/complete",
                json={
                    "worker_id": str(self._require_worker()),
                    "lease_epoch": task.lease_epoch,
                    "succeeded": succeeded,
                    "output_refs": dict(output_refs),
                    "fault_domain": fault_domain.value if fault_domain is not None else None,
                },
            )
        finally:
            self.leases.pop(task.id, None)
        if res.status_code == httpx.codes.CONFLICT:
            raise LeaseLostError(res.json().get("detail", f"Stale lease for task {task.id}"))
        res.raise_for_status()
        return str(res.json()["status"])

    async def upload_blob(self, data: bytes, *, mime: str = "application/octet-stream") -> BlobRef:
        digest = hashlib.sha256(data).hexdigest()
        res = await self._http.post(
            "/api/blobs",
            params={"mime": mime, "expected_sha256": digest},
            content=data,
        )
        res.raise_for_status()
        body = res.json()
        if body.get("sha256") != digest:
            raise BlobIntegrityError(f"CAS stored {body.get('sha256')!r}, expected {digest}")
        return BlobRef(sha256=digest, bytes_size=int(body["bytes_size"]), mime=str(body["mime"]))

    async def download_blob(self, sha256: str) -> bytes:
        digest = _require_digest(sha256)
        res = await self._http.get(f"/api/blobs/{digest}")
        res.raise_for_status()
        if hashlib.sha256(res.content).hexdigest() != digest:
            raise BlobIntegrityError(f"Downloaded bytes do not hash to {digest}")
        return res.content


def _poll(watcher: NimbyWatcher | None, *, task_in_flight: bool) -> WorkerStatus:
    if watcher is None:
        return WorkerStatus.AWAKE
    return watcher.poll(task_in_flight=task_in_flight)


async def _materialize_inputs(client: LumenNodeClient, task: NodeTask) -> dict[str, bytes]:
    blobs: Mapping[str, str] = task.input_refs.get("blobs", {})
    if TASK_SPEC_NAME in blobs:
        raise ValueError(f"Input blob name {TASK_SPEC_NAME!r} is reserved")
    inputs = {name: await client.download_blob(digest) for name, digest in blobs.items()}
    inputs[TASK_SPEC_NAME] = json.dumps(asdict(task), default=str, sort_keys=True).encode()
    return inputs


async def run_cycle(
    client: LumenNodeClient,
    *,
    commands: Mapping[str, Sequence[str]],
    sandbox: TaskSandbox,
    watcher: NimbyWatcher | None = None,
    lease_ttl_s: int = 60,
    heartbeat_interval_s: float = 15.0,
) -> CycleResult:
    """One pull cycle: heartbeat, claim if AWAKE, run in the sandbox, upload, complete."""
    status = _poll(watcher, task_in_flight=False)
    await client.heartbeat(status, lease_ttl_s=lease_ttl_s)
    if status != WorkerStatus.AWAKE:
        return CycleResult(status=status)
    task = await client.claim(lease_ttl_s=lease_ttl_s)
    if task is None:
        return CycleResult(status=status)

    output_refs: dict[str, Any]
    fault: FaultDomain | None
    try:
        output_refs, fault = await _execute(
            client,
            task,
            argv=commands.get(task.task_type),
            sandbox=sandbox,
            watcher=watcher,
            lease_ttl_s=lease_ttl_s,
            heartbeat_interval_s=heartbeat_interval_s,
        )
    except (BlobIntegrityError, OSError, httpx.HTTPError) as exc:
        output_refs, fault = {"error": str(exc)}, FaultDomain.INFRA
    except ValueError as exc:
        output_refs, fault = {"error": str(exc)}, FaultDomain.EPISODE

    status = watcher.status if watcher is not None else WorkerStatus.AWAKE
    try:
        outcome = await client.complete(
            task, succeeded=fault is None, output_refs=output_refs, fault_domain=fault
        )
    except LeaseLostError:
        return CycleResult(status=status, task_id=task.id, outcome="lease_lost")
    return CycleResult(status=status, task_id=task.id, outcome=outcome)


async def _execute(
    client: LumenNodeClient,
    task: NodeTask,
    *,
    argv: Sequence[str] | None,
    sandbox: TaskSandbox,
    watcher: NimbyWatcher | None,
    lease_ttl_s: int,
    heartbeat_interval_s: float,
) -> tuple[dict[str, Any], FaultDomain | None]:
    """Run the task, heartbeating (and so renewing its lease) until the sandbox returns."""
    if argv is None:
        return {"error": f"No local command for task_type {task.task_type!r}"}, FaultDomain.INFRA
    inputs = await _materialize_inputs(client, task)
    job = asyncio.ensure_future(asyncio.to_thread(sandbox.run, argv, inputs=inputs))
    while not (await asyncio.wait({job}, timeout=heartbeat_interval_s))[0]:
        await client.heartbeat(_poll(watcher, task_in_flight=True), lease_ttl_s=lease_ttl_s)
    result = job.result()
    if not result.succeeded:
        fault = FaultDomain.INFRA if result.timed_out else FaultDomain.EPISODE
        refs = {"returncode": result.returncode, "timed_out": result.timed_out}
        return {**refs, "stderr_tail": result.stderr}, fault
    return {"blobs": await _upload_outputs(client, result.outputs)}, None


async def _upload_outputs(
    client: LumenNodeClient, outputs: Mapping[str, bytes]
) -> dict[str, dict[str, Any]]:
    refs: dict[str, dict[str, Any]] = {}
    for name, data in outputs.items():
        mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
        refs[name] = asdict(await client.upload_blob(data, mime=mime))
    return refs
