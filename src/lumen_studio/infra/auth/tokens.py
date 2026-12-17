from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime, timedelta

import jwt

from lumen_studio.domain.commands import VerifiedActor
from lumen_studio.domain.types import ActorKind, GateRejectedError, HumanGateScope

_HUMAN_SCOPE_VALUES = {scope.value for scope in HumanGateScope}


def _contains_human_scope(scopes: Sequence[str]) -> bool:
    return any(s in _HUMAN_SCOPE_VALUES or s.startswith("human:") for s in scopes)


class TokenService:
    """HS256 scoped JWT issuer/verifier that refuses human scopes for non-human actors."""

    def __init__(self, jwt_secret: str) -> None:
        if len(jwt_secret.strip()) < 32:
            raise ValueError("JWT secret must be at least 32 characters")
        self._secret = jwt_secret

    def issue_human_token(
        self,
        actor_id: str,
        *,
        scopes: Sequence[str],
        ttl_s: int = 3600,
    ) -> str:
        return self._mint(actor_id, actor_kind=ActorKind.HUMAN, scopes=scopes, ttl_s=ttl_s)

    def issue_agent_token(
        self,
        actor_id: str,
        *,
        scopes: Sequence[str],
        ttl_s: int = 3600,
    ) -> str:
        if _contains_human_scope(scopes):
            raise GateRejectedError("Agent tokens can never be issued with human gate scopes")
        return self._mint(actor_id, actor_kind=ActorKind.AGENT, scopes=scopes, ttl_s=ttl_s)

    def issue_worker_token(
        self,
        worker_name: str,
        *,
        scopes: Sequence[str] = ("farm:worker",),
        ttl_s: int = 3600,
    ) -> str:
        if _contains_human_scope(scopes):
            raise GateRejectedError("Worker tokens can never be issued with human gate scopes")
        return self._mint(worker_name, actor_kind=ActorKind.WORKER, scopes=scopes, ttl_s=ttl_s)

    def verify_token(self, raw_token: str) -> VerifiedActor:
        try:
            payload = jwt.decode(raw_token, self._secret, algorithms=["HS256"])
        except jwt.PyJWTError as exc:
            raise GateRejectedError(f"Invalid bearer token: {exc}") from exc

        sub = str(payload.get("sub", "")).strip()
        raw_kind = str(payload.get("actor_kind", "")).strip()
        raw_scopes = payload.get("scopes", [])
        if not sub or not isinstance(raw_scopes, list):
            raise GateRejectedError("Malformed bearer token claims")

        try:
            actor_kind = ActorKind(raw_kind)
        except ValueError as exc:
            raise GateRejectedError(f"Unknown actor_kind {raw_kind!r}") from exc

        scopes = [str(s) for s in raw_scopes]
        if actor_kind != ActorKind.HUMAN and _contains_human_scope(scopes):
            raise GateRejectedError(
                f"Non-human actor {actor_kind.value!r} rejected for holding human gate scopes"
            )

        return VerifiedActor(actor_id=sub, actor_kind=actor_kind, scopes=frozenset(scopes))

    def _mint(
        self,
        actor_id: str,
        *,
        actor_kind: ActorKind,
        scopes: Sequence[str],
        ttl_s: int,
    ) -> str:
        if ttl_s <= 0:
            raise ValueError("ttl_s must be positive")
        now = datetime.now(UTC)
        payload = {
            "sub": actor_id,
            "actor_kind": actor_kind.value,
            "scopes": list(dict.fromkeys(scopes)),
            "iat": int(now.timestamp()),
            "exp": int((now + timedelta(seconds=ttl_s)).timestamp()),
        }
        return jwt.encode(payload, self._secret, algorithm="HS256")
