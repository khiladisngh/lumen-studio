from __future__ import annotations

from fastapi import APIRouter

from lumen_studio.domain.types import HumanGateScope
from lumen_studio.surfaces.api.deps import ActorDep

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])


@router.get("/me")
async def get_auth_me(actor: ActorDep) -> dict[str, object]:
    human_gates = sorted(scope.value for scope in HumanGateScope if actor.has_human_scope(scope))
    return {
        "actor_id": actor.actor_id,
        "actor_kind": actor.actor_kind.value,
        "scopes": sorted(actor.scopes),
        "human_gates": human_gates,
    }
