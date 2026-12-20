from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel

from lumen_studio.domain.commands import (
    ApproveSpendCmd,
    MarkOrderDeliveredCmd,
    SubmitOrderCmd,
    SubmitReworkCmd,
)
from lumen_studio.domain.types import (
    GateRejectedError,
    HumanGateScope,
    RecipeValidationError,
    require_strict_bool,
)
from lumen_studio.infra.db.models import OrderRow
from lumen_studio.surfaces.api.deps import ActorDep, BusDep

router = APIRouter(prefix="/api/v1/orders", tags=["orders"])


class ApproveSpendRequest(BaseModel):
    approved: bool
    note: str = ""


class SubmitReworkRequest(BaseModel):
    target_step_key: str
    note: str
    idempotency_key: str


def _serialize_order(row: OrderRow) -> dict[str, object]:
    return {
        "id": str(row.id),
        "idempotency_key": row.idempotency_key,
        "client_id": row.client_id,
        "external_ref": row.external_ref,
        "priority": row.priority,
        "deadline_at": row.deadline_at.isoformat() if row.deadline_at else None,
        "status": row.status,
        "active_deliverable_id": (
            str(row.active_deliverable_id) if row.active_deliverable_id else None
        ),
        "spend_approved_by_actor": row.spend_approved_by_actor,
        "budget_cap_json": dict(row.budget_cap_json),
        "created_at": row.created_at.isoformat(),
    }


@router.get("")
async def list_orders(
    _actor: ActorDep,
    bus: BusDep,
    order_status: Annotated[str | None, Query(alias="status")] = None,
    client_id: Annotated[str | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> list[dict[str, object]]:
    rows = await bus.list_orders(status=order_status, client_id=client_id, limit=limit)
    return [_serialize_order(row) for row in rows]


@router.post("", status_code=status.HTTP_201_CREATED)
async def submit_order(
    cmd: SubmitOrderCmd,
    actor: ActorDep,
    bus: BusDep,
) -> dict[str, object]:
    try:
        row = await bus.submit_order(actor, cmd)
    except RecipeValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return _serialize_order(row)


@router.get("/{order_id}")
async def get_order(
    order_id: UUID,
    _actor: ActorDep,
    bus: BusDep,
) -> dict[str, object]:
    row = await bus.get_order(order_id)
    if row is None:
        raise HTTPException(status_code=404, detail=f"Order {order_id} not found")
    return _serialize_order(row)


@router.get("/{order_id}/trace")
async def get_order_trace(
    order_id: UUID,
    _actor: ActorDep,
    bus: BusDep,
) -> dict[str, object]:
    try:
        return await bus.get_order_trace(order_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.get("/{order_id}/costs")
async def get_order_costs(
    order_id: UUID,
    _actor: ActorDep,
    bus: BusDep,
) -> dict[str, object]:
    try:
        return await bus.get_order_costs(order_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/{order_id}/approve-spend")
async def approve_spend(
    order_id: UUID,
    body: ApproveSpendRequest,
    actor: ActorDep,
    bus: BusDep,
) -> dict[str, object]:
    if not actor.has_human_scope(HumanGateScope.APPROVE_SPEND):
        raise HTTPException(
            status_code=403,
            detail="Human gate human:approve_spend required",
        )
    try:
        approved_flag = require_strict_bool(body.approved, field="approved")
        row = await bus.approve_spend(
            actor,
            ApproveSpendCmd(order_id=order_id, approved=approved_flag, note=body.note),
        )
    except TypeError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except GateRejectedError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return _serialize_order(row)


@router.post("/{order_id}/rework")
async def submit_rework(
    order_id: UUID,
    body: SubmitReworkRequest,
    actor: ActorDep,
    bus: BusDep,
) -> dict[str, object]:
    try:
        rewound = await bus.submit_rework(
            actor,
            SubmitReworkCmd(
                order_id=order_id,
                target_step_key=body.target_step_key,
                note=body.note,
                idempotency_key=body.idempotency_key,
            ),
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"order_id": str(order_id), "rewound_task_ids": [str(tid) for tid in rewound]}


@router.post("/{order_id}/deliver")
async def deliver_order(
    order_id: UUID,
    cmd: MarkOrderDeliveredCmd,
    actor: ActorDep,
    bus: BusDep,
) -> dict[str, object]:
    if cmd.order_id != order_id:
        raise HTTPException(status_code=422, detail="Path order_id mismatch")
    try:
        deliverable = await bus.mark_order_delivered(actor, cmd)
    except GateRejectedError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {
        "deliverable_id": str(deliverable.id),
        "order_id": str(deliverable.order_id),
        "version_num": deliverable.version_num,
        "content_digest_sha256": deliverable.content_digest_sha256,
    }
