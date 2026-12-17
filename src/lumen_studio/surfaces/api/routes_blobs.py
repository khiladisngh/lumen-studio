from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Request, status
from fastapi.responses import StreamingResponse

from lumen_studio.infra.storage.cas import BlobDigestMismatchError, BlobNotFoundError
from lumen_studio.surfaces.api.deps import ActorDep, CasDep

router = APIRouter(prefix="/api/blobs", tags=["blobs"])


@router.post("", status_code=status.HTTP_201_CREATED)
async def upload_blob(
    request: Request,
    _actor: ActorDep,
    cas: CasDep,
    mime: Annotated[str, Query()] = "application/octet-stream",
    expected_sha256: Annotated[str | None, Query()] = None,
) -> dict[str, object]:
    payload = await request.body()
    try:
        ref = await cas.put_bytes(payload, mime=mime, expected_sha256=expected_sha256)
    except (BlobDigestMismatchError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return ref.model_dump()


@router.get("/{sha256}")
async def download_blob(
    sha256: str,
    _actor: ActorDep,
    cas: CasDep,
) -> StreamingResponse:
    try:
        stat = await cas.stat(sha256)
    except BlobNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return StreamingResponse(cas.open_stream(sha256), media_type=stat.mime)
