from __future__ import annotations

from fastapi import APIRouter, HTTPException, status

from lumen_studio.domain.commands import CreateStudioCmd, CreateStudioRevisionCmd
from lumen_studio.surfaces.api.deps import ActorDep, BusDep

router = APIRouter(prefix="/api/v1/studios", tags=["studios"])


@router.get("")
async def list_studios(
    _actor: ActorDep,
    bus: BusDep,
) -> list[dict[str, object]]:
    rows = await bus.list_studios()
    return [
        {
            "id": str(row.id),
            "slug": row.slug,
            "display_name": row.display_name,
            "engine_plugin": row.engine_plugin,
            "studio_role": row.studio_role,
            "active_revision_id": str(row.active_revision_id) if row.active_revision_id else None,
            "status": row.status,
        }
        for row in rows
    ]


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_studio(
    cmd: CreateStudioCmd,
    actor: ActorDep,
    bus: BusDep,
) -> dict[str, object]:
    try:
        row = await bus.create_studio(actor, cmd)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {
        "id": str(row.id),
        "slug": row.slug,
        "display_name": row.display_name,
        "studio_role": row.studio_role,
        "active_revision_id": str(row.active_revision_id) if row.active_revision_id else None,
        "status": row.status,
    }


@router.post("/{slug}/revisions", status_code=status.HTTP_201_CREATED)
async def create_studio_revision(
    slug: str,
    cmd: CreateStudioRevisionCmd,
    actor: ActorDep,
    bus: BusDep,
) -> dict[str, object]:
    if cmd.studio_slug != slug:
        raise HTTPException(status_code=422, detail="Path slug mismatch with payload studio_slug")
    try:
        rev = await bus.create_studio_revision(actor, cmd)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {
        "id": str(rev.id),
        "studio_id": str(rev.studio_id),
        "rev_num": rev.rev_num,
        "consumes_products": rev.consumes_products,
        "produces_products": rev.produces_products,
        "config_sha256": rev.config_sha256,
    }
