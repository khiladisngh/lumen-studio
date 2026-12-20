from __future__ import annotations

from typing import Annotated

from fastapi import Depends, Header, HTTPException, Request

from lumen_studio.app.bus import CommandBus
from lumen_studio.domain.commands import VerifiedActor
from lumen_studio.domain.types import GateRejectedError
from lumen_studio.infra.auth.tokens import TokenService
from lumen_studio.infra.config import Settings
from lumen_studio.infra.storage.cas import LocalCasBlobStore


def get_bus(request: Request) -> CommandBus:
    return request.app.state.bus  # type: ignore[no-any-return]


def get_cas(request: Request) -> LocalCasBlobStore:
    return request.app.state.cas  # type: ignore[no-any-return]


def get_tokens(request: Request) -> TokenService:
    return request.app.state.tokens  # type: ignore[no-any-return]


def get_settings(request: Request) -> Settings:
    return request.app.state.settings  # type: ignore[no-any-return]


def get_current_actor(
    tokens: Annotated[TokenService, Depends(get_tokens)],
    authorization: Annotated[str | None, Header()] = None,
) -> VerifiedActor:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Missing bearer token")
    raw_token = authorization.split(" ", 1)[1].strip()
    if not raw_token:
        raise HTTPException(status_code=401, detail="Empty bearer token")
    try:
        return tokens.verify_token(raw_token)
    except GateRejectedError as exc:
        msg = str(exc)
        status = 403 if "human gate scopes" in msg else 401
        raise HTTPException(status_code=status, detail=msg) from exc


ActorDep = Annotated[VerifiedActor, Depends(get_current_actor)]
BusDep = Annotated[CommandBus, Depends(get_bus)]
CasDep = Annotated[LocalCasBlobStore, Depends(get_cas)]
SettingsDep = Annotated[Settings, Depends(get_settings)]
