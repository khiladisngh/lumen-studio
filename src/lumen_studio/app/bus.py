from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from decimal import Decimal
from typing import TYPE_CHECKING, Any
from uuid import UUID, uuid4

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from lumen_studio.domain.agents import GateVerdict
from lumen_studio.domain.commands import (
    ApproveSpendCmd,
    CreateStudioCmd,
    CreateStudioRevisionCmd,
    MarkOrderDeliveredCmd,
    SubmitOrderCmd,
    SubmitReworkCmd,
    VerifiedActor,
)
from lumen_studio.domain.orders import DeliverableSpec, verify_deliverable_qa_gate
from lumen_studio.domain.studio import (
    RecipeStepSpec,
    StudioRevisionSpec,
    validate_multi_studio_recipe,
)
from lumen_studio.domain.types import (
    ActorKind,
    BillingBoundaryError,
    BillingMode,
    GateRejectedError,
    HumanGateScope,
    JobKind,
    JudgeLayer,
    JudgeScope,
    OrderPriority,
    OrderStatus,
    RecipeValidationError,
    ReservationState,
    StudioRole,
    VerdictOutcome,
    WorkerStatus,
    require_strict_bool,
)
from lumen_studio.infra.agents import (
    AgentRouter,
    HeadlessCliExecutor,
    ModeAExecutor,
    RoutePausedError,
)
from lumen_studio.infra.db.models import (
    CostLedgerRow,
    EventRow,
    JobRow,
    OrderDeliverableRow,
    OrderRow,
    QaVerdictRow,
    ResourceGateRow,
    StudioRevisionRow,
    StudioRow,
    TaskRow,
    WorkerRow,
)
from lumen_studio.infra.db.repositories import UnitOfWork
from lumen_studio.infra.farm.orchestrator import PgFarmOrchestrator, TaskSpec
from lumen_studio.infra.judging import FunnelResult, JudgingFunnel, JudgingRequest

if TYPE_CHECKING:
    from pydantic_ai.models import Model


def _canonical_sha256(data: dict[str, Any]) -> str:
    encoded = json.dumps(data, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


class CommandBus:
    """Single transactional entrypoint backing REST, FastMCP /mcp, and CLI surfaces."""

    def __init__(self, sessionmaker: async_sessionmaker[AsyncSession]) -> None:
        self._sessionmaker = sessionmaker
        self.farm = PgFarmOrchestrator(sessionmaker)

    async def list_studios(self) -> list[StudioRow]:
        async with UnitOfWork(self._sessionmaker) as uow:
            return await uow.studios.list_studios()

    async def get_order(self, order_id: UUID) -> OrderRow | None:
        async with UnitOfWork(self._sessionmaker) as uow:
            return await uow.orders.get(order_id)

    async def list_orders(
        self,
        *,
        status: str | None = None,
        client_id: str | None = None,
        limit: int = 50,
    ) -> list[OrderRow]:
        async with self._sessionmaker() as session:
            stmt = select(OrderRow)
            if status is not None:
                stmt = stmt.where(OrderRow.status == status)
            if client_id is not None:
                stmt = stmt.where(OrderRow.client_id == client_id)
            stmt = stmt.order_by(OrderRow.created_at.desc(), OrderRow.id.desc()).limit(limit)
            return list((await session.execute(stmt)).scalars().all())

    async def get_order_trace(self, order_id: UUID) -> dict[str, object]:
        async with self._sessionmaker() as session:
            order = await session.get(OrderRow, order_id)
            if order is None:
                raise LookupError(f"Unknown order {order_id}")

            jobs = list(
                (
                    await session.execute(
                        select(JobRow)
                        .where(JobRow.order_id == order_id)
                        .order_by(JobRow.created_at.asc(), JobRow.id.asc())
                    )
                )
                .scalars()
                .all()
            )
            tasks = list(
                (
                    await session.execute(
                        select(TaskRow)
                        .join(JobRow, TaskRow.job_id == JobRow.id)
                        .where(JobRow.order_id == order_id)
                        .order_by(TaskRow.created_at.asc(), TaskRow.id.asc())
                    )
                )
                .scalars()
                .all()
            )
            deliverables = list(
                (
                    await session.execute(
                        select(OrderDeliverableRow)
                        .where(OrderDeliverableRow.order_id == order_id)
                        .order_by(OrderDeliverableRow.version_num.asc())
                    )
                )
                .scalars()
                .all()
            )
            qa_verdicts = list(
                (
                    await session.execute(
                        select(QaVerdictRow)
                        .where(QaVerdictRow.order_id == order_id)
                        .order_by(QaVerdictRow.created_at.asc(), QaVerdictRow.id.asc())
                    )
                )
                .scalars()
                .all()
            )
            return {
                "order": {
                    "id": str(order.id),
                    "idempotency_key": order.idempotency_key,
                    "client_id": order.client_id,
                    "external_ref": order.external_ref,
                    "priority": order.priority,
                    "deadline_at": order.deadline_at.isoformat() if order.deadline_at else None,
                    "status": order.status,
                    "active_deliverable_id": (
                        str(order.active_deliverable_id) if order.active_deliverable_id else None
                    ),
                    "spend_approved_by_actor": order.spend_approved_by_actor,
                    "spend_approved_by_human_at": (
                        order.spend_approved_by_human_at.isoformat()
                        if order.spend_approved_by_human_at
                        else None
                    ),
                    "budget_cap_json": dict(order.budget_cap_json),
                    "recipe_snapshot_json": dict(order.recipe_snapshot_json),
                    "context_snapshot_json": dict(order.context_snapshot_json),
                    "webhook_url": order.webhook_url,
                    "created_at": order.created_at.isoformat(),
                },
                "jobs": [
                    {
                        "id": str(j.id),
                        "order_id": str(j.order_id),
                        "job_kind": j.job_kind,
                        "priority": j.priority,
                        "status": j.status,
                        "deadline_at": j.deadline_at.isoformat() if j.deadline_at else None,
                        "correlation_id": j.correlation_id,
                        "created_at": j.created_at.isoformat(),
                    }
                    for j in jobs
                ],
                "tasks": [
                    {
                        "id": str(t.id),
                        "job_id": str(t.job_id),
                        "step_key": t.step_key,
                        "stage_key": t.stage_key,
                        "studio_rev_id": str(t.studio_rev_id) if t.studio_rev_id else None,
                        "task_type": t.task_type,
                        "status": t.status,
                        "priority": t.priority,
                        "required_capabilities": list(t.required_capabilities),
                        "slot_cost": dict(t.slot_cost),
                        "available_at": t.available_at.isoformat(),
                        "lease_owner": str(t.lease_owner) if t.lease_owner else None,
                        "lease_epoch": t.lease_epoch,
                        "lease_expires_at": (
                            t.lease_expires_at.isoformat() if t.lease_expires_at else None
                        ),
                        "preempt_requested_at": (
                            t.preempt_requested_at.isoformat() if t.preempt_requested_at else None
                        ),
                        "attempt": t.attempt,
                        "max_attempts": t.max_attempts,
                        "fault_domain": t.fault_domain,
                        "input_refs": dict(t.input_refs),
                        "output_refs": dict(t.output_refs),
                        "operations_log": list(t.operations_log),
                        "idempotency_key": t.idempotency_key,
                        "created_at": t.created_at.isoformat(),
                    }
                    for t in tasks
                ],
                "deliverables": [
                    {
                        "id": str(d.id),
                        "order_id": str(d.order_id),
                        "version_num": d.version_num,
                        "title": d.title,
                        "caption": d.caption,
                        "assets": list(d.assets_json),
                        "content_digest_sha256": d.content_digest_sha256,
                        "qa_verdict_id": str(d.qa_verdict_id) if d.qa_verdict_id else None,
                        "cost_receipt": dict(d.cost_receipt_json),
                        "created_at": d.created_at.isoformat(),
                    }
                    for d in deliverables
                ],
                "qa_verdicts": [
                    {
                        "id": str(v.id),
                        "order_id": str(v.order_id),
                        "deliverable_id": str(v.deliverable_id) if v.deliverable_id else None,
                        "package_digest_sha256": v.package_digest_sha256,
                        "layer": v.layer,
                        "scope": v.scope,
                        "verdict": v.verdict,
                        "defects": list(v.defects_json),
                        "model_preset": v.model_preset,
                        "cost_usd": str(v.cost_usd),
                        "proxy_total_bytes": v.proxy_total_bytes,
                        "created_at": v.created_at.isoformat(),
                    }
                    for v in qa_verdicts
                ],
            }

    async def get_costs_summary(self, *, limit: int = 100) -> dict[str, object]:
        zero = Decimal("0.000000")
        async with self._sessionmaker() as session:
            agg_rows = (
                await session.execute(
                    select(
                        CostLedgerRow.billing_mode,
                        CostLedgerRow.reservation_state,
                        func.coalesce(func.sum(CostLedgerRow.cost_usd), Decimal("0")),
                        func.coalesce(func.sum(CostLedgerRow.credit_delta), 0),
                        func.count(CostLedgerRow.id),
                    ).group_by(CostLedgerRow.billing_mode, CostLedgerRow.reservation_state)
                )
            ).all()

            mode_buckets: dict[str, dict[str, Decimal | int]] = {
                mode.value: {
                    "settled_usd": zero,
                    "reserved_usd": zero,
                    "voided_usd": zero,
                    "credit_delta": 0,
                    "entry_count": 0,
                }
                for mode in BillingMode
            }
            state_buckets: dict[str, dict[str, Decimal | int]] = {
                state.value: {
                    "total_usd": zero,
                    "credit_delta": 0,
                    "entry_count": 0,
                }
                for state in ReservationState
            }

            total_active_usd = zero
            total_active_credits = 0
            for raw_mode, raw_state, raw_usd, raw_credits, raw_count in agg_rows:
                mode_key = str(raw_mode)
                state_key = str(raw_state)
                usd_val = Decimal(raw_usd).quantize(zero)
                credits_val = int(raw_credits)
                count_val = int(raw_count)

                mode_entry = mode_buckets.setdefault(
                    mode_key,
                    {
                        "settled_usd": zero,
                        "reserved_usd": zero,
                        "voided_usd": zero,
                        "credit_delta": 0,
                        "entry_count": 0,
                    },
                )
                state_entry = state_buckets.setdefault(
                    state_key,
                    {"total_usd": zero, "credit_delta": 0, "entry_count": 0},
                )

                state_entry["total_usd"] = (Decimal(state_entry["total_usd"]) + usd_val).quantize(
                    zero
                )
                state_entry["credit_delta"] = int(state_entry["credit_delta"]) + credits_val
                state_entry["entry_count"] = int(state_entry["entry_count"]) + count_val

                if state_key == ReservationState.SETTLED.value:
                    mode_entry["settled_usd"] = (
                        Decimal(mode_entry["settled_usd"]) + usd_val
                    ).quantize(zero)
                elif state_key == ReservationState.RESERVED.value:
                    mode_entry["reserved_usd"] = (
                        Decimal(mode_entry["reserved_usd"]) + usd_val
                    ).quantize(zero)
                elif state_key == ReservationState.VOIDED.value:
                    mode_entry["voided_usd"] = (
                        Decimal(mode_entry["voided_usd"]) + usd_val
                    ).quantize(zero)

                mode_entry["entry_count"] = int(mode_entry["entry_count"]) + count_val
                if state_key in (ReservationState.SETTLED.value, ReservationState.RESERVED.value):
                    mode_entry["credit_delta"] = int(mode_entry["credit_delta"]) + credits_val
                    total_active_usd = (total_active_usd + usd_val).quantize(zero)
                    total_active_credits += credits_val

            recent_rows = list(
                (
                    await session.execute(
                        select(CostLedgerRow)
                        .order_by(CostLedgerRow.created_at.desc(), CostLedgerRow.id.desc())
                        .limit(limit)
                    )
                )
                .scalars()
                .all()
            )

            by_billing_mode: dict[str, dict[str, object]] = {}
            for mode_key, bucket in mode_buckets.items():
                settled = Decimal(bucket["settled_usd"]).quantize(zero)
                reserved = Decimal(bucket["reserved_usd"]).quantize(zero)
                voided = Decimal(bucket["voided_usd"]).quantize(zero)
                by_billing_mode[mode_key] = {
                    "total_usd": str((settled + reserved).quantize(zero)),
                    "settled_usd": str(settled),
                    "reserved_usd": str(reserved),
                    "voided_usd": str(voided),
                    "credit_delta": int(bucket["credit_delta"]),
                    "entry_count": int(bucket["entry_count"]),
                }

            by_reservation_state: dict[str, dict[str, object]] = {
                state_key: {
                    "total_usd": str(Decimal(bucket["total_usd"]).quantize(zero)),
                    "credit_delta": int(bucket["credit_delta"]),
                    "entry_count": int(bucket["entry_count"]),
                }
                for state_key, bucket in state_buckets.items()
            }

            return {
                "total_usd": str(total_active_usd),
                "total_credit_delta": total_active_credits,
                "by_billing_mode": by_billing_mode,
                "by_reservation_state": by_reservation_state,
                "entries": [
                    {
                        "id": str(row.id),
                        "correlation_id": row.correlation_id,
                        "client_id": row.client_id,
                        "order_id": str(row.order_id),
                        "studio_id": str(row.studio_id) if row.studio_id else None,
                        "task_id": str(row.task_id) if row.task_id else None,
                        "role_name": row.role_name,
                        "billing_mode": row.billing_mode,
                        "provider": row.provider,
                        "model_preset": row.model_preset,
                        "resolved_model_is_fallback": row.resolved_model_is_fallback,
                        "input_tokens": row.input_tokens,
                        "output_tokens": row.output_tokens,
                        "reasoning_tokens": row.reasoning_tokens,
                        "cost_usd": str(row.cost_usd),
                        "credit_delta": row.credit_delta,
                        "reservation_state": row.reservation_state,
                        "idempotency_key": row.idempotency_key,
                        "created_at": row.created_at.isoformat(),
                    }
                    for row in recent_rows
                ],
            }

    async def get_order_costs(self, order_id: UUID) -> dict[str, object]:
        async with UnitOfWork(self._sessionmaker) as uow:
            order = await uow.orders.get(order_id)
            if order is None:
                raise LookupError(f"Unknown order {order_id}")
            rows = await uow.cost_ledger.list_for_order(order_id)
            total_usd = await uow.cost_ledger.sum_order_spend_usd(order_id)
            return {
                "order_id": str(order_id),
                "total_usd": str(total_usd),
                "entries": [
                    {
                        "id": str(row.id),
                        "role_name": row.role_name,
                        "billing_mode": row.billing_mode,
                        "provider": row.provider,
                        "model_preset": row.model_preset,
                        "resolved_model_is_fallback": row.resolved_model_is_fallback,
                        "input_tokens": row.input_tokens,
                        "output_tokens": row.output_tokens,
                        "reasoning_tokens": row.reasoning_tokens,
                        "cost_usd": str(row.cost_usd),
                        "credit_delta": row.credit_delta,
                        "reservation_state": row.reservation_state,
                        "idempotency_key": row.idempotency_key,
                        "created_at": row.created_at.isoformat(),
                    }
                    for row in rows
                ],
            }

    async def list_events(self, *, since_seq: int = 0, limit: int = 50) -> list[EventRow]:
        async with self._sessionmaker() as session:
            stmt = (
                select(EventRow)
                .where(EventRow.seq > since_seq)
                .order_by(EventRow.seq.asc())
                .limit(limit)
            )
            return list((await session.execute(stmt)).scalars().all())

    async def get_farm_status(self) -> dict[str, object]:
        async with self._sessionmaker() as session:
            workers = list(
                (await session.execute(select(WorkerRow).order_by(WorkerRow.name.asc())))
                .scalars()
                .all()
            )
            gates = list(
                (
                    await session.execute(
                        select(ResourceGateRow).order_by(ResourceGateRow.capability.asc())
                    )
                )
                .scalars()
                .all()
            )
            counts_rows = (
                await session.execute(
                    select(TaskRow.status, func.count(TaskRow.id)).group_by(TaskRow.status)
                )
            ).all()
            return {
                "workers": [
                    {
                        "id": str(w.id),
                        "name": w.name,
                        "status": w.status,
                        "lazy_target_status": w.lazy_target_status,
                        "os_platform": w.os_platform,
                        "capabilities": list(w.capabilities),
                        "slots_total": dict(w.slots_total),
                        "slots_used": dict(w.slots_used),
                        "last_heartbeat_at": w.last_heartbeat_at.isoformat(),
                    }
                    for w in workers
                ],
                "resource_gates": [
                    {
                        "capability": g.capability,
                        "paused_until": g.paused_until.isoformat() if g.paused_until else None,
                        "reason": g.reason,
                        "updated_by": g.updated_by,
                        "updated_at": g.updated_at.isoformat(),
                    }
                    for g in gates
                ],
                "task_counts": {str(status): int(count) for status, count in counts_rows},
            }

    async def get_agent_routes(self, *, role_name: str | None = None) -> list[dict[str, object]]:
        router = AgentRouter(sessionmaker=self._sessionmaker)
        paused = await router.active_paused_capabilities()
        policies = [router.get_policy(role_name)] if role_name else router.list_policies()
        report: list[dict[str, object]] = []
        for policy in policies:
            try:
                route = router.resolve(policy.role_name, paused_capabilities=paused)
                report.append(
                    {
                        "role_name": policy.role_name,
                        "status": "ready",
                        "allow_cross_mode_fallback": policy.allow_cross_mode_fallback,
                        "max_usd": str(policy.max_usd) if policy.max_usd is not None else None,
                        "resolved": route.model_dump(mode="json"),
                    }
                )
            except BillingBoundaryError as exc:
                report.append(
                    {
                        "role_name": policy.role_name,
                        "status": "billing_boundary_blocked",
                        "error": str(exc),
                        "resolved": None,
                    }
                )
            except RoutePausedError as exc:
                report.append(
                    {
                        "role_name": policy.role_name,
                        "status": "paused",
                        "blocked_gates": list(exc.blocked_gates),
                        "resolved": None,
                    }
                )
        return report

    async def create_studio(
        self,
        actor: VerifiedActor,
        cmd: CreateStudioCmd,
        *,
        correlation_id: str | None = None,
    ) -> StudioRow:
        corr = correlation_id or str(uuid4())
        async with UnitOfWork(self._sessionmaker) as uow:
            existing = await uow.studios.get_by_slug(cmd.slug)
            if existing is not None:
                raise ValueError(f"Studio slug {cmd.slug!r} already exists")
            studio = await uow.studios.create_studio(
                slug=cmd.slug,
                display_name=cmd.display_name,
                engine_plugin=cmd.engine_plugin,
                studio_role=cmd.studio_role,
            )
            rev = await uow.studios.create_revision(
                studio_id=studio.id,
                rev_num=cmd.initial_revision.rev_num,
                consumes_products=cmd.initial_revision.consumes_products,
                produces_products=cmd.initial_revision.produces_products,
                config_json=cmd.initial_revision.config_json,
                config_sha256=_canonical_sha256(cmd.initial_revision.config_json),
                changelog="Initial revision",
                created_by_actor=actor.actor_id,
            )
            await uow.studios.set_active_revision(studio.id, rev.id)
            await uow.events.append(
                correlation_id=corr,
                actor_kind=actor.actor_kind,
                actor_id=actor.actor_id,
                event_type="studio.created",
                entity_type="studio",
                entity_id=studio.id,
                payload_json={"slug": studio.slug, "rev_num": rev.rev_num},
            )
            await self._notify_outbox(uow.session, "studio.created", studio.id)
            await uow.commit()
            return studio

    async def create_studio_revision(
        self,
        actor: VerifiedActor,
        cmd: CreateStudioRevisionCmd,
        *,
        correlation_id: str | None = None,
    ) -> StudioRevisionRow:
        corr = correlation_id or str(uuid4())
        async with UnitOfWork(self._sessionmaker) as uow:
            studio = await uow.studios.get_by_slug(cmd.studio_slug)
            if studio is None:
                raise LookupError(f"Unknown studio {cmd.studio_slug!r}")
            next_num = await uow.studios.next_revision_num(studio.id)
            rev = await uow.studios.create_revision(
                studio_id=studio.id,
                rev_num=max(next_num, cmd.revision.rev_num),
                consumes_products=cmd.revision.consumes_products,
                produces_products=cmd.revision.produces_products,
                config_json=cmd.revision.config_json,
                config_sha256=_canonical_sha256(cmd.revision.config_json),
                changelog=cmd.changelog,
                created_by_actor=actor.actor_id,
            )
            await uow.studios.set_active_revision(studio.id, rev.id)
            await uow.events.append(
                correlation_id=corr,
                actor_kind=actor.actor_kind,
                actor_id=actor.actor_id,
                event_type="studio.revision_created",
                entity_type="studio",
                entity_id=studio.id,
                payload_json={"slug": studio.slug, "rev_num": rev.rev_num},
            )
            await self._notify_outbox(uow.session, "studio.revision_created", studio.id)
            await uow.commit()
            return rev

    async def submit_order(
        self,
        actor: VerifiedActor,
        cmd: SubmitOrderCmd,
        *,
        correlation_id: str | None = None,
    ) -> OrderRow:
        corr = correlation_id or str(uuid4())
        requires_paid = require_strict_bool(cmd.requires_paid_spend, field="requires_paid_spend")
        async with UnitOfWork(self._sessionmaker) as uow:
            existing = await uow.orders.get_by_idempotency_key(cmd.idempotency_key)
            if existing is not None:
                return existing

            resolved_steps: list[RecipeStepSpec] = []
            rev_id_by_step: dict[str, UUID] = {}
            step_meta_by_key: dict[str, dict[str, Any]] = {}
            for step_in in cmd.steps:
                studio = await uow.studios.get_by_slug(step_in.studio_slug)
                if studio is None:
                    raise RecipeValidationError(
                        f"Unknown studio {step_in.studio_slug!r} in step {step_in.step_key!r}"
                    )
                rev = await uow.studios.get_revision(studio.id, step_in.studio_rev_num)
                if rev is None:
                    raise RecipeValidationError(
                        f"No matching revision for studio {step_in.studio_slug!r}"
                    )
                rev_spec = StudioRevisionSpec(
                    studio_slug=studio.slug,
                    rev_num=rev.rev_num,
                    studio_role=StudioRole(studio.studio_role),
                    consumes_products=list(rev.consumes_products),
                    produces_products=list(rev.produces_products),
                    config_json=dict(rev.config_json),
                )
                resolved_steps.append(
                    RecipeStepSpec(
                        step_key=step_in.step_key,
                        revision=rev_spec,
                        depends_on=list(step_in.depends_on),
                    )
                )
                rev_id_by_step[step_in.step_key] = rev.id
                step_meta_by_key[step_in.step_key] = {
                    "studio_slug": studio.slug,
                    "studio_rev_id": str(rev.id),
                    "studio_rev_num": rev.rev_num,
                    "depends_on": list(step_in.depends_on),
                    "required_capabilities": list(step_in.required_capabilities),
                    "slot_cost": dict(step_in.slot_cost),
                }

            ordered = validate_multi_studio_recipe(
                resolved_steps, client_inputs=set(cmd.client_inputs)
            )
            snapshot = {
                "client_inputs": list(cmd.client_inputs),
                "ordered_steps": [
                    {**step_meta_by_key[step.step_key], "step_key": step.step_key}
                    for step in ordered
                ],
            }
            initial_status = (
                OrderStatus.WAITING_SPEND_APPROVAL.value
                if requires_paid
                else OrderStatus.QUEUED.value
            )
            order = OrderRow(
                id=uuid4(),
                idempotency_key=cmd.idempotency_key,
                client_id=cmd.client_id,
                external_ref=cmd.external_ref,
                priority=int(cmd.priority),
                deadline_at=cmd.deadline_at,
                context_snapshot_json=dict(cmd.context_snapshot),
                recipe_snapshot_json=snapshot,
                budget_cap_json={
                    "requires_paid_spend": requires_paid,
                    "max_usd": str(cmd.max_usd),
                },
                status=initial_status,
                webhook_url=cmd.webhook_url,
            )
            uow.session.add(order)
            await uow.session.flush()

            if not requires_paid:
                await self._expand_order_to_job(uow.session, order, snapshot, corr)

            await uow.events.append(
                correlation_id=corr,
                actor_kind=actor.actor_kind,
                actor_id=actor.actor_id,
                event_type="order.submitted",
                entity_type="order",
                entity_id=order.id,
                payload_json={
                    "client_id": order.client_id,
                    "status": order.status,
                    "step_count": len(ordered),
                },
            )
            await self._notify_outbox(uow.session, "order.submitted", order.id)
            await uow.commit()
            return order

    async def approve_spend(
        self,
        actor: VerifiedActor,
        cmd: ApproveSpendCmd,
        *,
        correlation_id: str | None = None,
    ) -> OrderRow:
        approved = require_strict_bool(cmd.approved, field="approved")
        if not actor.has_human_scope(HumanGateScope.APPROVE_SPEND):
            raise GateRejectedError("Only a verified human holding human:approve_spend may approve")

        corr = correlation_id or str(uuid4())
        async with UnitOfWork(self._sessionmaker) as uow:
            order = await uow.session.get(OrderRow, cmd.order_id, with_for_update=True)
            if order is None:
                raise LookupError(f"Unknown order {cmd.order_id}")
            if order.status != OrderStatus.WAITING_SPEND_APPROVAL.value:
                raise GateRejectedError(
                    f"Order {order.id} is in status {order.status!r}, not waiting spend approval"
                )

            if approved:
                order.spend_approved_by_human_at = datetime.now(UTC)
                order.spend_approved_by_actor = actor.actor_id
                order.status = OrderStatus.QUEUED.value
                existing_job = (
                    await uow.session.execute(
                        select(JobRow.id).where(JobRow.order_id == order.id).limit(1)
                    )
                ).scalar_one_or_none()
                if existing_job is None:
                    await self._expand_order_to_job(
                        uow.session, order, order.recipe_snapshot_json, corr
                    )
                event_type = "order.spend_approved"
            else:
                order.status = OrderStatus.CANCELED.value
                event_type = "order.spend_rejected"

            await uow.events.append(
                correlation_id=corr,
                actor_kind=actor.actor_kind,
                actor_id=actor.actor_id,
                event_type=event_type,
                entity_type="order",
                entity_id=order.id,
                payload_json={"approved": approved, "note": cmd.note},
            )
            await self._notify_outbox(uow.session, event_type, order.id)
            await uow.commit()
            return order

    async def submit_rework(
        self,
        actor: VerifiedActor,
        cmd: SubmitReworkCmd,
        *,
        correlation_id: str | None = None,
    ) -> list[UUID]:
        corr = correlation_id or str(uuid4())
        async with UnitOfWork(self._sessionmaker) as uow:
            order = await uow.session.get(OrderRow, cmd.order_id, with_for_update=True)
            if order is None:
                raise LookupError(f"Unknown order {cmd.order_id}")

            job = (
                await uow.session.execute(
                    select(JobRow)
                    .where(JobRow.order_id == order.id)
                    .order_by(JobRow.created_at.desc())
                    .limit(1)
                )
            ).scalar_one_or_none()
            if job is None:
                raise LookupError(f"Order {order.id} has no farm job to rewind")

            target_task = (
                await uow.session.execute(
                    select(TaskRow).where(
                        TaskRow.job_id == job.id,
                        TaskRow.step_key == cmd.target_step_key,
                    )
                )
            ).scalar_one_or_none()
            if target_task is None:
                raise LookupError(
                    f"Unknown step {cmd.target_step_key!r} on job {job.id} for order {order.id}"
                )

            rewound = await self.farm.rewind_from_stage_in_session(
                uow.session,
                job_id=job.id,
                stage_key=target_task.stage_key,
                step_key=cmd.target_step_key,
                new_priority=OrderPriority.P0,
            )
            order.status = OrderStatus.REWORKING.value
            await uow.events.append(
                correlation_id=corr,
                actor_kind=actor.actor_kind,
                actor_id=actor.actor_id,
                event_type="order.rework_requested",
                entity_type="order",
                entity_id=order.id,
                payload_json={
                    "target_step_key": cmd.target_step_key,
                    "note": cmd.note,
                    "rewound_tasks": [str(tid) for tid in rewound],
                    "idempotency_key": cmd.idempotency_key,
                },
            )
            await self._notify_outbox(uow.session, "order.rework_requested", order.id)
            await uow.commit()
            return rewound

    async def mark_order_delivered(
        self,
        actor: VerifiedActor,
        cmd: MarkOrderDeliveredCmd,
        *,
        correlation_id: str | None = None,
    ) -> OrderDeliverableRow:
        corr = correlation_id or str(uuid4())
        async with UnitOfWork(self._sessionmaker) as uow:
            order = await uow.session.get(OrderRow, cmd.order_id, with_for_update=True)
            if order is None:
                raise LookupError(f"Unknown order {cmd.order_id}")

            qa_row = await uow.session.get(QaVerdictRow, cmd.qa_verdict_id)
            if qa_row is None or qa_row.order_id != order.id:
                raise GateRejectedError(
                    f"QA verdict {cmd.qa_verdict_id} missing or belongs to another order"
                )

            pkg = DeliverableSpec(title=cmd.title, caption=cmd.caption, assets=cmd.assets)
            verdict = GateVerdict(
                layer=JudgeLayer(qa_row.layer),
                scope=JudgeScope(qa_row.scope),
                outcome=VerdictOutcome(qa_row.verdict),
                package_digest_sha256=qa_row.package_digest_sha256,
                proxy_total_bytes=qa_row.proxy_total_bytes,
                cost_usd=qa_row.cost_usd,
            )
            digest = verify_deliverable_qa_gate(pkg, verdict)

            next_ver = (
                int(
                    (
                        await uow.session.execute(
                            select(
                                func.coalesce(func.max(OrderDeliverableRow.version_num), 0)
                            ).where(OrderDeliverableRow.order_id == order.id)
                        )
                    ).scalar_one()
                )
                + 1
            )

            deliverable = OrderDeliverableRow(
                id=uuid4(),
                order_id=order.id,
                version_num=next_ver,
                title=cmd.title,
                caption=cmd.caption,
                assets_json=[
                    {
                        "slot_role": a.slot_role,
                        "asset_version_id": str(a.asset_version_id),
                        "sha256": a.sha256,
                    }
                    for a in cmd.assets
                ],
                content_digest_sha256=digest,
                qa_verdict_id=qa_row.id,
                cost_receipt_json=dict(cmd.cost_receipt),
            )
            uow.session.add(deliverable)
            await uow.session.flush()

            order.active_deliverable_id = deliverable.id
            order.status = OrderStatus.DELIVERED.value
            await uow.events.append(
                correlation_id=corr,
                actor_kind=actor.actor_kind,
                actor_id=actor.actor_id,
                event_type="order.delivered",
                entity_type="order",
                entity_id=order.id,
                payload_json={
                    "deliverable_id": str(deliverable.id),
                    "version_num": deliverable.version_num,
                    "content_digest_sha256": digest,
                },
            )
            await self._notify_outbox(uow.session, "order.delivered", order.id)
            await uow.commit()
            return deliverable

    async def evaluate_order_qa(
        self,
        actor: VerifiedActor,
        req: JudgingRequest,
        *,
        router: AgentRouter | None = None,
        mode_a: ModeAExecutor | None = None,
        mode_b: HeadlessCliExecutor | None = None,
        l2_model_override: Model | str | None = None,
        correlation_id: str | None = None,
    ) -> FunnelResult:
        corr = correlation_id or req.correlation_id

        async def _rework(
            order_id: UUID,
            target_step_key: str,
            note: str,
            idempotency_key: str,
        ) -> list[UUID]:
            return await self.submit_rework(
                actor,
                SubmitReworkCmd(
                    order_id=order_id,
                    target_step_key=target_step_key,
                    note=note,
                    idempotency_key=idempotency_key,
                ),
                correlation_id=corr,
            )

        funnel = JudgingFunnel(
            self._sessionmaker,
            router=router,
            mode_a=mode_a,
            mode_b=mode_b,
            rework_handler=_rework,
        )
        return await funnel.evaluate(req, l2_model_override=l2_model_override)

    async def set_worker_override(
        self,
        actor: VerifiedActor,
        *,
        worker_id: UUID,
        lazy_target_status: WorkerStatus,
        correlation_id: str | None = None,
    ) -> WorkerRow:
        if actor.actor_kind != ActorKind.HUMAN:
            raise GateRejectedError("Only a verified human actor may override worker status")
        corr = correlation_id or str(uuid4())
        async with UnitOfWork(self._sessionmaker) as uow:
            worker = await uow.session.get(WorkerRow, worker_id, with_for_update=True)
            if worker is None:
                raise LookupError(f"Unknown worker {worker_id}")
            previous_status = worker.status
            previous_target = worker.lazy_target_status
            worker.lazy_target_status = lazy_target_status.value
            woken_tasks = 0
            if (
                previous_status == WorkerStatus.NIMBY_LOCKED.value
                and lazy_target_status == WorkerStatus.AWAKE
            ):
                worker.status = WorkerStatus.AWAKE.value
                woken_tasks = await self.farm.wake_matching_waiting_tasks_in_session(
                    uow.session, set(worker.capabilities)
                )
            await uow.events.append(
                correlation_id=corr,
                actor_kind=actor.actor_kind,
                actor_id=actor.actor_id,
                event_type="farm.worker_override",
                entity_type="worker",
                entity_id=worker.id,
                payload_json={
                    "worker_name": worker.name,
                    "previous_status": previous_status,
                    "status": worker.status,
                    "previous_target_status": previous_target,
                    "lazy_target_status": worker.lazy_target_status,
                    "woken_tasks": woken_tasks,
                },
            )
            await self._notify_outbox(uow.session, "farm.worker_override", worker.id)
            await uow.commit()
            return worker

    async def set_resource_gate(
        self,
        actor: VerifiedActor,
        *,
        capability: str,
        paused: bool,
        paused_until: datetime | None,
        reason: str,
        correlation_id: str | None = None,
    ) -> None:
        is_paused = require_strict_bool(paused, field="paused")
        corr = correlation_id or str(uuid4())
        async with UnitOfWork(self._sessionmaker) as uow:
            await self.farm.set_resource_gate_in_session(
                uow.session,
                capability=capability,
                paused=is_paused,
                paused_until=paused_until,
                reason=reason,
                actor=actor.actor_id,
            )
            event_id = uuid4()
            await uow.events.append(
                correlation_id=corr,
                actor_kind=ActorKind(actor.actor_kind),
                actor_id=actor.actor_id,
                event_type="resource_gate.updated",
                entity_type="order",
                entity_id=event_id,
                payload_json={"capability": capability, "paused": is_paused, "reason": reason},
            )
            await self._notify_outbox(uow.session, "resource_gate.updated", event_id)
            await uow.commit()

    async def _expand_order_to_job(
        self,
        session: AsyncSession,
        order: OrderRow,
        snapshot: dict[str, Any],
        correlation_id: str,
    ) -> UUID:
        ordered_steps: list[dict[str, Any]] = list(snapshot.get("ordered_steps", []))
        task_id_by_step: dict[str, UUID] = {}
        task_specs: list[TaskSpec] = []
        deps: list[tuple[UUID, UUID]] = []

        for step in ordered_steps:
            tid = uuid4()
            step_key = str(step["step_key"])
            task_id_by_step[step_key] = tid
            caps = list(step.get("required_capabilities", [])) or ["cpu"]
            slot_cost = dict(step.get("slot_cost", {})) or {"cpu": 1}
            task_specs.append(
                TaskSpec(
                    id=tid,
                    step_key=step_key,
                    stage_key=step_key,
                    studio_rev_id=UUID(str(step["studio_rev_id"])),
                    task_type=f"studio:{step['studio_slug']}",
                    required_capabilities=caps,
                    slot_cost=slot_cost,
                    idempotency_key=f"{order.idempotency_key}:{step_key}",
                    input_refs={"client_inputs": list(snapshot.get("client_inputs", []))},
                )
            )

        for step in ordered_steps:
            tid = task_id_by_step[str(step["step_key"])]
            for dep_step in step.get("depends_on", []):
                deps.append((tid, task_id_by_step[str(dep_step)]))

        return await self.farm.enqueue_job_in_session(
            session,
            order_id=order.id,
            job_kind=JobKind.PRODUCE,
            priority=OrderPriority(order.priority),
            correlation_id=correlation_id,
            tasks=task_specs,
            deps=deps,
            deadline_at=order.deadline_at,
        )

    async def _notify_outbox(self, session: AsyncSession, event_type: str, entity_id: UUID) -> None:
        payload = json.dumps(
            {"event_type": event_type, "entity_id": str(entity_id)},
            separators=(",", ":"),
        )
        await session.execute(
            text("SELECT pg_notify('lumen_events', :payload)"), {"payload": payload}
        )
