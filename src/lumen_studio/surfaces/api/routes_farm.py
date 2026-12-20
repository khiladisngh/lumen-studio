from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field, StrictBool

from lumen_studio.domain.types import (
    ActorKind,
    FaultDomain,
    GateRejectedError,
    LeaseConflictError,
    WorkerStatus,
    require_strict_bool,
)
from lumen_studio.surfaces.api.deps import ActorDep, BusDep

router = APIRouter(prefix="/api/farm", tags=["farm"])


class RegisterWorkerRequest(BaseModel):
    name: str
    token_hash: str
    os_platform: str
    capabilities: list[str]
    slots_total: dict[str, int]
    assigned_tool_packs: list[str] = Field(default_factory=list)


class HeartbeatRequest(BaseModel):
    status: WorkerStatus
    active_task_epochs: dict[str, int] = Field(default_factory=dict)
    lease_ttl_s: int = 60


class ClaimTaskRequest(BaseModel):
    worker_id: UUID
    lease_ttl_s: int = 60


class CompleteTaskRequest(BaseModel):
    worker_id: UUID
    lease_epoch: int
    succeeded: bool
    output_refs: dict[str, Any] = Field(default_factory=dict)
    fault_domain: FaultDomain | None = None


class SetResourceGateRequest(BaseModel):
    capability: str = Field(default="global:pipeline", min_length=1)
    paused: StrictBool
    paused_until: datetime | None = None
    reason: str = ""


class WorkerOverrideRequest(BaseModel):
    lazy_target_status: WorkerStatus


@router.get("/status")
async def farm_status(
    _actor: ActorDep,
    bus: BusDep,
) -> dict[str, object]:
    return await bus.get_farm_status()


@router.post("/gates")
async def set_resource_gate(
    body: SetResourceGateRequest,
    actor: ActorDep,
    bus: BusDep,
) -> dict[str, object]:
    if actor.actor_kind != ActorKind.HUMAN:
        raise HTTPException(
            status_code=403,
            detail="Only a verified human actor may update farm resource gates",
        )
    paused_flag = require_strict_bool(body.paused, field="paused")
    await bus.set_resource_gate(
        actor,
        capability=body.capability,
        paused=paused_flag,
        paused_until=body.paused_until,
        reason=body.reason,
    )
    return {
        "capability": body.capability,
        "paused": paused_flag,
        "paused_until": body.paused_until.isoformat() if body.paused_until else None,
        "reason": body.reason,
        "updated_by": actor.actor_id,
    }


@router.post("/workers/{worker_id}/override")
async def override_worker(
    worker_id: UUID,
    body: WorkerOverrideRequest,
    actor: ActorDep,
    bus: BusDep,
) -> dict[str, object]:
    if actor.actor_kind != ActorKind.HUMAN:
        raise HTTPException(
            status_code=403,
            detail="Only a verified human actor may override worker status",
        )
    try:
        row = await bus.set_worker_override(
            actor,
            worker_id=worker_id,
            lazy_target_status=body.lazy_target_status,
        )
    except GateRejectedError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {
        "id": str(row.id),
        "name": row.name,
        "status": row.status,
        "lazy_target_status": row.lazy_target_status,
    }


@router.post("/workers/register", status_code=status.HTTP_201_CREATED)
async def register_worker(
    body: RegisterWorkerRequest,
    _actor: ActorDep,
    bus: BusDep,
) -> dict[str, object]:
    row = await bus.farm.register_worker(
        name=body.name,
        token_hash=body.token_hash,
        os_platform=body.os_platform,
        capabilities=body.capabilities,
        slots_total=body.slots_total,
        assigned_tool_packs=body.assigned_tool_packs,
    )
    return {"id": str(row.id), "name": row.name, "status": row.status}


@router.post("/workers/{worker_id}/heartbeat")
async def heartbeat_worker(
    worker_id: UUID,
    body: HeartbeatRequest,
    _actor: ActorDep,
    bus: BusDep,
) -> dict[str, object]:
    try:
        ack = await bus.farm.heartbeat_worker(
            worker_id,
            status=body.status,
            active_task_epochs={UUID(k): int(v) for k, v in body.active_task_epochs.items()},
            lease_ttl_s=body.lease_ttl_s,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {
        "worker_id": str(ack.worker_id),
        "status": ack.status,
        "lazy_target_status": ack.lazy_target_status,
        "preempt_task_ids": [str(tid) for tid in ack.preempt_task_ids],
    }


@router.post("/tasks/claim")
async def claim_task(
    body: ClaimTaskRequest,
    _actor: ActorDep,
    bus: BusDep,
) -> dict[str, object]:
    claimed = await bus.farm.claim_task(body.worker_id, lease_ttl_s=body.lease_ttl_s)
    if claimed is None:
        return {"task": None}
    return {
        "task": {
            "id": str(claimed.id),
            "job_id": str(claimed.job_id),
            "step_key": claimed.step_key,
            "stage_key": claimed.stage_key,
            "task_type": claimed.task_type,
            "lease_epoch": claimed.lease_epoch,
            "attempt": claimed.attempt,
            "input_refs": claimed.input_refs,
            "slot_cost": claimed.slot_cost,
        }
    }


@router.post("/tasks/{task_id}/complete")
async def complete_task(
    task_id: UUID,
    body: CompleteTaskRequest,
    _actor: ActorDep,
    bus: BusDep,
) -> dict[str, object]:
    try:
        res = await bus.farm.complete_task(
            task_id=task_id,
            worker_id=body.worker_id,
            lease_epoch=body.lease_epoch,
            succeeded=body.succeeded,
            output_refs=body.output_refs,
            fault_domain=body.fault_domain,
        )
    except LeaseConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {
        "task_id": str(res.task_id),
        "status": res.status,
        "promoted_task_ids": [str(tid) for tid in res.promoted_task_ids],
        "blocklisted": res.blocklisted,
    }
