from __future__ import annotations

import json
from collections import deque
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import delete, or_, select, text
from sqlalchemy.dialects.postgresql import ARRAY as PG_ARRAY
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker
from sqlalchemy.sql import cast
from sqlalchemy.types import Text

from lumen_studio.domain.farm import BLOCKLIST_THRESHOLD, add_slots, can_fit_slots, subtract_slots
from lumen_studio.domain.types import (
    FaultDomain,
    JobKind,
    LeaseConflictError,
    OrderPriority,
    TaskStatus,
    WorkerStatus,
    require_strict_bool,
)
from lumen_studio.infra.db.models import (
    JobRow,
    JobWorkerBlocklistRow,
    ResourceGateRow,
    TaskDepRow,
    TaskRow,
    WorkerRow,
)


@dataclass(frozen=True)
class TaskSpec:
    id: UUID
    step_key: str
    stage_key: str
    task_type: str
    required_capabilities: list[str]
    slot_cost: dict[str, int]
    idempotency_key: str
    studio_rev_id: UUID | None = None
    input_refs: dict[str, Any] = field(default_factory=dict)
    max_attempts: int = 3


@dataclass(frozen=True)
class ClaimedTask:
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
class HeartbeatAck:
    worker_id: UUID
    status: str
    lazy_target_status: str
    preempt_task_ids: list[UUID]


@dataclass(frozen=True)
class TaskCompletionResult:
    task_id: UUID
    status: str
    promoted_task_ids: list[UUID]
    blocklisted: bool


@dataclass(frozen=True)
class ReaperReport:
    offline_workers: int
    requeued_tasks: int
    parked_tasks: int
    woken_tasks: int


class PgFarmOrchestrator:
    """Single-engine PostgreSQL 19 job/task dispatcher with fenced leases & capability routing."""

    def __init__(self, sessionmaker: async_sessionmaker[AsyncSession]) -> None:
        self._sessionmaker = sessionmaker

    async def register_worker(
        self,
        *,
        name: str,
        token_hash: str,
        os_platform: str,
        capabilities: Sequence[str],
        slots_total: dict[str, int],
        assigned_tool_packs: list[str] | None = None,
    ) -> WorkerRow:
        now = datetime.now(UTC)
        async with self._sessionmaker() as session, session.begin():
            existing = (
                await session.execute(select(WorkerRow).where(WorkerRow.name == name))
            ).scalar_one_or_none()
            if existing is None:
                worker = WorkerRow(
                    id=uuid4(),
                    name=name,
                    token_hash=token_hash,
                    os_platform=os_platform,
                    status=WorkerStatus.AWAKE.value,
                    lazy_target_status=WorkerStatus.AWAKE.value,
                    assigned_tool_packs=list(assigned_tool_packs or []),
                    tool_pack_states={},
                    capabilities=list(capabilities),
                    slots_total=dict(slots_total),
                    slots_used={},
                    last_heartbeat_at=now,
                )
                session.add(worker)
            else:
                worker = existing
                worker.token_hash = token_hash
                worker.os_platform = os_platform
                worker.status = WorkerStatus.AWAKE.value
                worker.lazy_target_status = WorkerStatus.AWAKE.value
                worker.capabilities = list(capabilities)
                worker.slots_total = dict(slots_total)
                worker.slots_used = {}
                worker.last_heartbeat_at = now
            await session.flush()
            await self._wake_matching_waiting_tasks(session, set(worker.capabilities))
            return worker

    async def set_worker_status(self, worker_id: UUID, status: WorkerStatus) -> None:
        async with self._sessionmaker() as session, session.begin():
            worker = await session.get(WorkerRow, worker_id, with_for_update=True)
            if worker is None:
                raise LookupError(f"Unknown worker {worker_id}")
            worker.status = status.value
            worker.lazy_target_status = status.value
            worker.last_heartbeat_at = datetime.now(UTC)
            if status == WorkerStatus.AWAKE:
                await self._wake_matching_waiting_tasks(session, set(worker.capabilities))

    async def enqueue_job(
        self,
        *,
        order_id: UUID,
        job_kind: JobKind,
        priority: OrderPriority,
        correlation_id: str,
        tasks: Sequence[TaskSpec],
        deps: Sequence[tuple[UUID, UUID]],
        deadline_at: datetime | None = None,
    ) -> UUID:
        async with self._sessionmaker() as session, session.begin():
            return await self.enqueue_job_in_session(
                session,
                order_id=order_id,
                job_kind=job_kind,
                priority=priority,
                correlation_id=correlation_id,
                tasks=tasks,
                deps=deps,
                deadline_at=deadline_at,
            )

    async def enqueue_job_in_session(
        self,
        session: AsyncSession,
        *,
        order_id: UUID,
        job_kind: JobKind,
        priority: OrderPriority,
        correlation_id: str,
        tasks: Sequence[TaskSpec],
        deps: Sequence[tuple[UUID, UUID]],
        deadline_at: datetime | None = None,
    ) -> UUID:
        now = datetime.now(UTC)
        job = JobRow(
            id=uuid4(),
            order_id=order_id,
            job_kind=job_kind.value,
            priority=int(priority),
            status=TaskStatus.QUEUED.value,
            deadline_at=deadline_at,
            correlation_id=correlation_id,
        )
        session.add(job)
        await session.flush()

        dependent_ids = {task_id for task_id, _dep_id in deps}
        needed_caps_union: set[str] = set()
        for spec in tasks:
            needed_caps_union.update(spec.required_capabilities)
            initial_status = (
                TaskStatus.PENDING.value if spec.id in dependent_ids else TaskStatus.QUEUED.value
            )
            session.add(
                TaskRow(
                    id=spec.id,
                    job_id=job.id,
                    step_key=spec.step_key,
                    stage_key=spec.stage_key,
                    studio_rev_id=spec.studio_rev_id,
                    task_type=spec.task_type,
                    status=initial_status,
                    priority=int(priority),
                    required_capabilities=list(spec.required_capabilities),
                    slot_cost=dict(spec.slot_cost),
                    available_at=now,
                    input_refs=dict(spec.input_refs),
                    max_attempts=spec.max_attempts,
                    idempotency_key=spec.idempotency_key,
                )
            )
        await session.flush()

        for task_id, depends_on_id in deps:
            session.add(TaskDepRow(task_id=task_id, depends_on_task_id=depends_on_id))

        await self._flag_preemption_candidates(session, int(priority), needed_caps_union, now)
        await self._emit_notify(session, {"event": "job_enqueued", "job_id": str(job.id)})
        return job.id

    async def claim_task(
        self,
        worker_id: UUID,
        *,
        lease_ttl_s: int = 60,
        now: datetime | None = None,
    ) -> ClaimedTask | None:
        ts = now or datetime.now(UTC)
        async with self._sessionmaker() as session, session.begin():
            worker = await session.get(WorkerRow, worker_id, with_for_update=True)
            if worker is None or worker.status != WorkerStatus.AWAKE.value:
                return None

            paused_caps = await self._active_paused_capabilities(session, ts)
            if "global:pipeline" in paused_caps:
                return None

            worker_caps_param = cast(list(worker.capabilities), PG_ARRAY(Text))
            paused_caps_param = cast(list(paused_caps), PG_ARRAY(Text))

            blk_subq = select(JobWorkerBlocklistRow.job_id).where(
                JobWorkerBlocklistRow.job_id == TaskRow.job_id,
                JobWorkerBlocklistRow.task_type == TaskRow.task_type,
                JobWorkerBlocklistRow.worker_id == worker.id,
                JobWorkerBlocklistRow.blocked_at.is_not(None),
            )

            stmt = (
                select(TaskRow)
                .where(
                    TaskRow.status == TaskStatus.QUEUED.value,
                    TaskRow.available_at <= ts,
                    TaskRow.required_capabilities.contained_by(worker_caps_param),
                    ~blk_subq.exists(),
                )
                .order_by(TaskRow.priority.asc(), TaskRow.available_at.asc(), TaskRow.id.asc())
                .limit(25)
                .with_for_update(skip_locked=True)
            )
            if paused_caps:
                stmt = stmt.where(~TaskRow.required_capabilities.overlap(paused_caps_param))

            candidates = (await session.execute(stmt)).scalars().all()
            chosen: TaskRow | None = None
            for candidate in candidates:
                if can_fit_slots(worker.slots_total, worker.slots_used, candidate.slot_cost):
                    chosen = candidate
                    break

            if chosen is None:
                return None

            chosen.lease_epoch += 1
            chosen.status = TaskStatus.RUNNING.value
            chosen.lease_owner = worker.id
            chosen.lease_expires_at = ts + timedelta(seconds=lease_ttl_s)
            chosen.preempt_requested_at = None
            worker.slots_used = add_slots(worker.slots_used, chosen.slot_cost)
            await session.flush()
            return ClaimedTask(
                id=chosen.id,
                job_id=chosen.job_id,
                step_key=chosen.step_key,
                stage_key=chosen.stage_key,
                task_type=chosen.task_type,
                lease_epoch=chosen.lease_epoch,
                attempt=chosen.attempt,
                input_refs=dict(chosen.input_refs),
                slot_cost=dict(chosen.slot_cost),
            )

    async def heartbeat_worker(
        self,
        worker_id: UUID,
        *,
        status: WorkerStatus,
        active_task_epochs: dict[UUID, int],
        lease_ttl_s: int = 60,
        now: datetime | None = None,
    ) -> HeartbeatAck:
        ts = now or datetime.now(UTC)
        async with self._sessionmaker() as session, session.begin():
            worker = await session.get(WorkerRow, worker_id, with_for_update=True)
            if worker is None:
                raise LookupError(f"Unknown worker {worker_id}")
            worker.status = status.value
            worker.last_heartbeat_at = ts

            preempt_ids: list[UUID] = []
            for task_id, expected_epoch in active_task_epochs.items():
                task = await session.get(TaskRow, task_id, with_for_update=True)
                if (
                    task is not None
                    and task.status == TaskStatus.RUNNING.value
                    and task.lease_owner == worker_id
                    and task.lease_epoch == expected_epoch
                ):
                    task.lease_expires_at = ts + timedelta(seconds=lease_ttl_s)
                    if task.preempt_requested_at is not None:
                        preempt_ids.append(task.id)

            if status == WorkerStatus.AWAKE:
                await self._wake_matching_waiting_tasks(session, set(worker.capabilities))

            return HeartbeatAck(
                worker_id=worker.id,
                status=worker.status,
                lazy_target_status=worker.lazy_target_status,
                preempt_task_ids=preempt_ids,
            )

    async def complete_task(
        self,
        *,
        task_id: UUID,
        worker_id: UUID,
        lease_epoch: int,
        succeeded: bool,
        output_refs: dict[str, Any] | None = None,
        fault_domain: FaultDomain | None = None,
        now: datetime | None = None,
    ) -> TaskCompletionResult:
        ts = now or datetime.now(UTC)
        async with self._sessionmaker() as session, session.begin():
            task = await session.get(TaskRow, task_id, with_for_update=True)
            if task is None:
                raise LookupError(f"Unknown task {task_id}")
            if (
                task.lease_owner != worker_id
                or task.lease_epoch != lease_epoch
                or task.status != TaskStatus.RUNNING.value
            ):
                raise LeaseConflictError(
                    f"Stale lease for task {task_id}: expected owner={task.lease_owner} "
                    f"epoch={task.lease_epoch}, got worker={worker_id} epoch={lease_epoch}"
                )

            worker = await session.get(WorkerRow, worker_id, with_for_update=True)
            if worker is not None:
                worker.slots_used = subtract_slots(worker.slots_used, task.slot_cost)

            task.lease_owner = None
            task.lease_expires_at = None
            task.preempt_requested_at = None

            promoted: list[UUID] = []
            blocklisted = False

            if succeeded:
                task.status = TaskStatus.SUCCEEDED.value
                task.fault_domain = FaultDomain.NONE.value
                if output_refs is not None:
                    task.output_refs = dict(output_refs)
                promoted = await self._promote_ready_downstream(session, task.id)
                await self._sync_job_completion(session, task.job_id)
            else:
                resolved_fault = fault_domain if fault_domain is not None else FaultDomain.INFRA
                task.fault_domain = resolved_fault.value
                if resolved_fault == FaultDomain.INFRA:
                    blocklisted = await self._record_worker_infra_fail(
                        session,
                        job_id=task.job_id,
                        task_type=task.task_type,
                        worker_id=worker_id,
                        now=ts,
                    )
                    task.status = TaskStatus.QUEUED.value
                    task.available_at = ts
                else:
                    task.attempt += 1
                    if task.attempt >= task.max_attempts:
                        task.status = TaskStatus.FAILED.value
                        await self._sync_job_completion(session, task.job_id)
                    else:
                        task.status = TaskStatus.QUEUED.value
                        task.available_at = ts

            return TaskCompletionResult(
                task_id=task.id,
                status=task.status,
                promoted_task_ids=promoted,
                blocklisted=blocklisted,
            )

    async def rewind_from_stage(
        self,
        *,
        job_id: UUID,
        stage_key: str,
        step_key: str | None = None,
    ) -> list[UUID]:
        async with self._sessionmaker() as session, session.begin():
            return await self.rewind_from_stage_in_session(
                session,
                job_id=job_id,
                stage_key=stage_key,
                step_key=step_key,
            )

    async def rewind_from_stage_in_session(
        self,
        session: AsyncSession,
        *,
        job_id: UUID,
        stage_key: str,
        step_key: str | None = None,
        new_priority: OrderPriority | None = None,
    ) -> list[UUID]:
        tasks = list(
            (
                await session.execute(
                    select(TaskRow).where(TaskRow.job_id == job_id).with_for_update()
                )
            )
            .scalars()
            .all()
        )
        by_id = {t.id: t for t in tasks}
        task_ids = set(by_id.keys())
        if not task_ids:
            return []

        deps = list(
            (await session.execute(select(TaskDepRow).where(TaskDepRow.task_id.in_(task_ids))))
            .scalars()
            .all()
        )
        children_map: dict[UUID, list[UUID]] = {tid: [] for tid in task_ids}
        parents_map: dict[UUID, list[UUID]] = {tid: [] for tid in task_ids}
        for dep in deps:
            children_map.setdefault(dep.depends_on_task_id, []).append(dep.task_id)
            parents_map.setdefault(dep.task_id, []).append(dep.depends_on_task_id)

        roots = {
            t.id
            for t in tasks
            if t.stage_key == stage_key and (step_key is None or t.step_key == step_key)
        }
        to_reset: set[UUID] = set(roots)
        queue: deque[UUID] = deque(roots)
        while queue:
            cur = queue.popleft()
            for child_id in children_map.get(cur, ()):
                if child_id not in to_reset:
                    to_reset.add(child_id)
                    queue.append(child_id)

        now = datetime.now(UTC)
        for tid in to_reset:
            row = by_id[tid]
            row.lease_owner = None
            row.lease_expires_at = None
            row.preempt_requested_at = None
            row.output_refs = {}
            parents = parents_map.get(tid, ())
            parents_ready = all(
                p not in to_reset and by_id[p].status == TaskStatus.SUCCEEDED.value for p in parents
            )
            row.status = TaskStatus.QUEUED.value if parents_ready else TaskStatus.PENDING.value
            row.available_at = now
            if new_priority is not None:
                row.priority = int(new_priority)

        job = await session.get(JobRow, job_id)
        if job is not None and to_reset:
            job.status = TaskStatus.QUEUED.value
            if new_priority is not None:
                job.priority = int(new_priority)

        return sorted(to_reset, key=str)

    async def reap_stale_leases_and_park_offline(
        self,
        *,
        now: datetime,
        heartbeat_timeout_s: int = 30,
    ) -> ReaperReport:
        cutoff = now - timedelta(seconds=heartbeat_timeout_s)
        async with self._sessionmaker() as session, session.begin():
            stale_workers = list(
                (
                    await session.execute(
                        select(WorkerRow)
                        .where(
                            WorkerRow.status != WorkerStatus.OFFLINE.value,
                            WorkerRow.last_heartbeat_at < cutoff,
                        )
                        .with_for_update()
                    )
                )
                .scalars()
                .all()
            )
            for worker in stale_workers:
                worker.status = WorkerStatus.OFFLINE.value
                worker.slots_used = {}

            expired_tasks = list(
                (
                    await session.execute(
                        select(TaskRow)
                        .where(
                            TaskRow.status == TaskStatus.RUNNING.value,
                            TaskRow.lease_expires_at.is_not(None),
                            TaskRow.lease_expires_at < now,
                        )
                        .with_for_update()
                    )
                )
                .scalars()
                .all()
            )
            for task in expired_tasks:
                if task.lease_owner is not None:
                    owner = await session.get(WorkerRow, task.lease_owner, with_for_update=True)
                    if owner is not None:
                        owner.slots_used = subtract_slots(owner.slots_used, task.slot_cost)
                task.status = TaskStatus.QUEUED.value
                task.lease_owner = None
                task.lease_expires_at = None
                task.preempt_requested_at = None
                task.available_at = now

            awake_caps_sets = [
                set(caps)
                for caps in (
                    await session.execute(
                        select(WorkerRow.capabilities).where(
                            WorkerRow.status == WorkerStatus.AWAKE.value
                        )
                    )
                )
                .scalars()
                .all()
            ]

            queued_tasks = list(
                (
                    await session.execute(
                        select(TaskRow)
                        .where(TaskRow.status == TaskStatus.QUEUED.value)
                        .with_for_update()
                    )
                )
                .scalars()
                .all()
            )
            parked = 0
            for task in queued_tasks:
                req = set(task.required_capabilities)
                if not any(req.issubset(wcaps) for wcaps in awake_caps_sets):
                    task.status = TaskStatus.WAITING_FOR_CAPABILITY.value
                    parked += 1

            woken = 0
            if awake_caps_sets:
                waiting_tasks = list(
                    (
                        await session.execute(
                            select(TaskRow)
                            .where(TaskRow.status == TaskStatus.WAITING_FOR_CAPABILITY.value)
                            .with_for_update()
                        )
                    )
                    .scalars()
                    .all()
                )
                for task in waiting_tasks:
                    req = set(task.required_capabilities)
                    if any(req.issubset(wcaps) for wcaps in awake_caps_sets):
                        task.status = TaskStatus.QUEUED.value
                        task.available_at = now
                        woken += 1

            return ReaperReport(
                offline_workers=len(stale_workers),
                requeued_tasks=len(expired_tasks),
                parked_tasks=parked,
                woken_tasks=woken,
            )

    async def set_resource_gate(
        self,
        *,
        capability: str,
        paused: bool,
        paused_until: datetime | None,
        reason: str,
        actor: str,
    ) -> None:
        is_paused = require_strict_bool(paused, field="paused")
        now = datetime.now(UTC)
        async with self._sessionmaker() as session, session.begin():
            await self.set_resource_gate_in_session(
                session,
                capability=capability,
                paused=is_paused,
                paused_until=paused_until,
                reason=reason,
                actor=actor,
                now=now,
            )

    async def set_resource_gate_in_session(
        self,
        session: AsyncSession,
        *,
        capability: str,
        paused: bool,
        paused_until: datetime | None,
        reason: str,
        actor: str,
        now: datetime | None = None,
    ) -> None:
        ts = now or datetime.now(UTC)
        if not paused:
            await session.execute(
                delete(ResourceGateRow).where(ResourceGateRow.capability == capability)
            )
            return
        stmt = (
            pg_insert(ResourceGateRow)
            .values(
                capability=capability,
                paused_until=paused_until,
                reason=reason,
                updated_by=actor,
                updated_at=ts,
            )
            .on_conflict_do_update(
                index_elements=[ResourceGateRow.capability],
                set_={
                    "paused_until": paused_until,
                    "reason": reason,
                    "updated_by": actor,
                    "updated_at": ts,
                },
            )
        )
        await session.execute(stmt)

    async def repack_queue_tables(self, engine: AsyncEngine) -> None:
        """Run PG19 native REPACK (CONCURRENTLY) outside any transaction block."""
        async with engine.connect() as conn:
            autocommit_conn = await conn.execution_options(isolation_level="AUTOCOMMIT")
            await autocommit_conn.execute(text("REPACK (CONCURRENTLY) tasks"))

    async def _active_paused_capabilities(self, session: AsyncSession, now: datetime) -> set[str]:
        rows = (
            await session.execute(
                select(ResourceGateRow.capability).where(
                    or_(
                        ResourceGateRow.paused_until.is_(None),
                        ResourceGateRow.paused_until > now,
                    )
                )
            )
        ).scalars()
        return set(rows.all())

    async def wake_matching_waiting_tasks_in_session(
        self, session: AsyncSession, worker_caps: set[str]
    ) -> int:
        return await self._wake_matching_waiting_tasks(session, worker_caps)

    async def _wake_matching_waiting_tasks(
        self, session: AsyncSession, worker_caps: set[str]
    ) -> int:
        waiting = list(
            (
                await session.execute(
                    select(TaskRow)
                    .where(TaskRow.status == TaskStatus.WAITING_FOR_CAPABILITY.value)
                    .with_for_update()
                )
            )
            .scalars()
            .all()
        )
        woken = 0
        now = datetime.now(UTC)
        for task in waiting:
            if set(task.required_capabilities).issubset(worker_caps):
                task.status = TaskStatus.QUEUED.value
                task.available_at = now
                woken += 1
        return woken

    async def _flag_preemption_candidates(
        self,
        session: AsyncSession,
        new_priority: int,
        needed_caps: Iterable[str],
        now: datetime,
    ) -> None:
        caps_list = list(needed_caps)
        if not caps_list:
            return
        running = list(
            (
                await session.execute(
                    select(TaskRow)
                    .where(
                        TaskRow.status == TaskStatus.RUNNING.value,
                        TaskRow.priority > new_priority,
                        TaskRow.required_capabilities.overlap(cast(caps_list, PG_ARRAY(Text))),
                    )
                    .with_for_update()
                )
            )
            .scalars()
            .all()
        )
        for task in running:
            task.preempt_requested_at = now

    async def _promote_ready_downstream(
        self, session: AsyncSession, completed_task_id: UUID
    ) -> list[UUID]:
        child_ids = list(
            (
                await session.execute(
                    select(TaskDepRow.task_id).where(
                        TaskDepRow.depends_on_task_id == completed_task_id
                    )
                )
            )
            .scalars()
            .all()
        )
        promoted: list[UUID] = []
        now = datetime.now(UTC)
        for child_id in child_ids:
            child = await session.get(TaskRow, child_id, with_for_update=True)
            if child is None or child.status != TaskStatus.PENDING.value:
                continue
            parent_statuses = list(
                (
                    await session.execute(
                        select(TaskRow.status)
                        .join(TaskDepRow, TaskDepRow.depends_on_task_id == TaskRow.id)
                        .where(TaskDepRow.task_id == child_id)
                    )
                )
                .scalars()
                .all()
            )
            if all(st == TaskStatus.SUCCEEDED.value for st in parent_statuses):
                child.status = TaskStatus.QUEUED.value
                child.available_at = now
                promoted.append(child.id)
                await self._emit_notify(
                    session, {"event": "task_promoted", "task_id": str(child.id)}
                )
        return promoted

    async def _record_worker_infra_fail(
        self,
        session: AsyncSession,
        *,
        job_id: UUID,
        task_type: str,
        worker_id: UUID,
        now: datetime,
    ) -> bool:
        row = await session.get(
            JobWorkerBlocklistRow,
            (job_id, task_type, worker_id),
            with_for_update=True,
        )
        if row is None:
            row = JobWorkerBlocklistRow(
                job_id=job_id,
                task_type=task_type,
                worker_id=worker_id,
                fail_count=1,
                blocked_at=None,
            )
            session.add(row)
        else:
            row.fail_count += 1
        if row.fail_count >= BLOCKLIST_THRESHOLD and row.blocked_at is None:
            row.blocked_at = now
            return True
        return row.blocked_at is not None

    async def _sync_job_completion(self, session: AsyncSession, job_id: UUID) -> None:
        statuses = list(
            (await session.execute(select(TaskRow.status).where(TaskRow.job_id == job_id)))
            .scalars()
            .all()
        )
        job = await session.get(JobRow, job_id)
        if job is None or not statuses:
            return
        if all(st == TaskStatus.SUCCEEDED.value for st in statuses):
            job.status = TaskStatus.SUCCEEDED.value
        elif any(st == TaskStatus.FAILED.value for st in statuses):
            job.status = TaskStatus.FAILED.value

    async def _emit_notify(self, session: AsyncSession, payload: dict[str, str]) -> None:
        encoded = json.dumps(payload, separators=(",", ":"))
        await session.execute(
            text("SELECT pg_notify('lumen_events', :payload)"), {"payload": encoded}
        )
