from __future__ import annotations

from collections.abc import Mapping

from lumen_studio.domain.types import WorkerStatus

BLOCKLIST_THRESHOLD = 3


def can_fit_slots(
    slots_total: Mapping[str, int],
    slots_used: Mapping[str, int],
    slot_cost: Mapping[str, int],
) -> bool:
    """Return True if remaining worker resource slots satisfy task slot_cost."""
    for resource, needed in slot_cost.items():
        if needed < 0:
            raise ValueError(f"Negative slot cost forbidden for {resource!r}")
        total = int(slots_total.get(resource, 0))
        used = int(slots_used.get(resource, 0))
        if used + needed > total:
            return False
    return True


def add_slots(
    slots_used: Mapping[str, int],
    delta: Mapping[str, int],
) -> dict[str, int]:
    """Return updated slot usage after claiming a task."""
    updated = {str(k): int(v) for k, v in slots_used.items()}
    for resource, amount in delta.items():
        updated[resource] = max(0, updated.get(resource, 0) + int(amount))
    return updated


def subtract_slots(
    slots_used: Mapping[str, int],
    delta: Mapping[str, int],
) -> dict[str, int]:
    """Return updated slot usage after releasing a finished/failed task."""
    updated = {str(k): int(v) for k, v in slots_used.items()}
    for resource, amount in delta.items():
        updated[resource] = max(0, updated.get(resource, 0) - int(amount))
    return updated


def worker_accepts_task(
    *,
    worker_status: WorkerStatus,
    worker_capabilities: set[str] | frozenset[str],
    required_capabilities: set[str] | frozenset[str],
    slots_total: Mapping[str, int],
    slots_used: Mapping[str, int],
    slot_cost: Mapping[str, int],
    blocked: bool = False,
) -> bool:
    """Pure eligibility check mirroring PG19 worker claim predicates."""
    if worker_status != WorkerStatus.AWAKE or blocked:
        return False
    if not required_capabilities.issubset(worker_capabilities):
        return False
    return can_fit_slots(slots_total, slots_used, slot_cost)
