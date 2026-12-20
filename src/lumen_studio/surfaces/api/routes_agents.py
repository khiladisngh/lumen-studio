from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, HTTPException, Query

from lumen_studio.surfaces.api.deps import ActorDep, BusDep

router = APIRouter(prefix="/api/v1", tags=["agents", "costs"])


@router.get("/agents/routes")
async def get_agent_routes(
    _actor: ActorDep,
    bus: BusDep,
    role_name: Annotated[str | None, Query()] = None,
) -> list[dict[str, object]]:
    try:
        return await bus.get_agent_routes(role_name=role_name)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=f"Unknown role {role_name!r}") from exc


@router.get("/costs/summary")
async def get_costs_summary(
    _actor: ActorDep,
    bus: BusDep,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
) -> dict[str, object]:
    return await bus.get_costs_summary(limit=limit)
