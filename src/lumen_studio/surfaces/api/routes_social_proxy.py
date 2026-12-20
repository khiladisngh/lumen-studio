from __future__ import annotations

from collections.abc import AsyncGenerator
from urllib.parse import unquote, urlsplit

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse

from lumen_studio.domain.types import ActorKind
from lumen_studio.surfaces.api.deps import ActorDep, SettingsDep

router = APIRouter(prefix="/api/social", tags=["social-proxy"])

_FORWARD_REQUEST_HEADERS = frozenset(
    {
        "accept",
        "cache-control",
        "content-type",
        "idempotency-key",
        "last-event-id",
        "x-correlation-id",
    }
)
_HOP_BY_HOP_RESPONSE_HEADERS = frozenset(
    {
        "connection",
        "content-encoding",
        "content-length",
        "keep-alive",
        "proxy-authenticate",
        "proxy-authorization",
        "te",
        "trailer",
        "transfer-encoding",
        "upgrade",
    }
)


def _validate_and_build_upstream_url(
    base_url: str,
    path: str,
    raw_path: bytes | None,
    query: str,
) -> str:
    if raw_path is not None:
        raw_text = raw_path.decode("latin-1")
        prefix = "/api/social"
        raw_suffix = raw_text[len(prefix) :] if raw_text.startswith(prefix) else raw_text
        raw_lower = raw_suffix.lower()
        if (
            "%00" in raw_lower
            or "\x00" in raw_suffix
            or ".." in raw_suffix
            or "%2e%2e" in raw_lower
            or "%2e." in raw_lower
            or ".%2e" in raw_lower
            or "%5c" in raw_lower
            or "\\" in raw_suffix
            or "://" in raw_suffix
            or "%3a%2f%2f" in raw_lower
            or "?" in raw_suffix
            or "%3f" in raw_lower
            or "#" in raw_suffix
            or "%23" in raw_lower
            or raw_suffix.startswith("//")
        ):
            raise ValueError("Rejected unsafe proxy path")

    decoded = unquote(path)
    for candidate in (path, decoded):
        if "\x00" in candidate or "\\" in candidate or ".." in candidate:
            raise ValueError("Rejected unsafe proxy path")
        if "?" in candidate or "#" in candidate:
            raise ValueError("Query or fragment smuggling forbidden in proxy path")
        if "://" in candidate or candidate.startswith("//"):
            raise ValueError("Scheme override forbidden in proxy path")
        if any(ord(ch) < 32 or ch.isspace() for ch in candidate):
            raise ValueError("Control characters or whitespace forbidden in proxy path")

    cleaned = path.lstrip("/")
    decoded_cleaned = decoded.lstrip("/")
    if cleaned.startswith("@") or decoded_cleaned.startswith("@"):
        raise ValueError("Authority override forbidden in proxy path")

    base_clean = base_url.rstrip("/")
    target = f"{base_clean}/{cleaned}" if cleaned else base_clean
    if query:
        target = f"{target}?{query}"

    base_parts = urlsplit(base_clean)
    target_parts = urlsplit(target)
    if (
        target_parts.scheme != base_parts.scheme
        or target_parts.hostname != base_parts.hostname
        or target_parts.port != base_parts.port
        or target_parts.username is not None
        or target_parts.password is not None
        or target_parts.fragment != ""
        or target_parts.query != query
    ):
        raise ValueError("Upstream origin mismatch rejected")

    return target


def _filter_response_headers(headers: httpx.Headers) -> dict[str, str]:
    return {
        k: v
        for k, v in headers.items()
        if k.lower() not in _HOP_BY_HOP_RESPONSE_HEADERS and k.lower() != "content-type"
    }


@router.api_route(
    "/{path:path}",
    methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    response_model=None,
)
async def proxy_social(
    path: str,
    request: Request,
    actor: ActorDep,
    settings: SettingsDep,
) -> Response:
    if not settings.social_upstream_url:
        return JSONResponse(
            status_code=503,
            content={
                "status": "unconfigured",
                "detail": "LUMEN_SOCIAL_UPSTREAM_URL is not configured",
            },
        )

    raw_path_obj = request.scope.get("raw_path")
    raw_path = raw_path_obj if isinstance(raw_path_obj, bytes) else None
    try:
        target_url = _validate_and_build_upstream_url(
            settings.social_upstream_url,
            path,
            raw_path,
            request.url.query,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    upstream_headers: dict[str, str] = {}
    for key, value in request.headers.items():
        if key.lower() in _FORWARD_REQUEST_HEADERS:
            upstream_headers[key] = value

    caller_social_auth = (request.headers.get("x-lumen-social-authorization") or "").strip()
    if caller_social_auth:
        upstream_headers["Authorization"] = caller_social_auth
    else:
        if actor.actor_kind != ActorKind.HUMAN:
            raise HTTPException(
                status_code=403,
                detail=(
                    "Non-human actors cannot use the server social upstream token; "
                    "supply X-Lumen-Social-Authorization"
                ),
            )
        if settings.social_upstream_token is not None:
            secret_token = settings.social_upstream_token.get_secret_value().strip()
            if secret_token:
                upstream_headers["Authorization"] = (
                    secret_token
                    if secret_token.lower().startswith("bearer ")
                    else f"Bearer {secret_token}"
                )

    accept_lower = request.headers.get("accept", "").lower()
    wants_sse = (
        "text/event-stream" in accept_lower
        or path.rstrip("/").endswith("/stream")
        or path.strip("/") == "stream"
    )
    timeout = (
        httpx.Timeout(connect=10.0, read=None, write=10.0, pool=10.0)
        if wants_sse
        else httpx.Timeout(30.0)
    )
    transport = getattr(request.app.state, "social_proxy_transport", None)
    body = await request.body()

    client = httpx.AsyncClient(transport=transport, timeout=timeout, follow_redirects=False)
    try:
        upstream_req = client.build_request(
            method=request.method,
            url=target_url,
            headers=upstream_headers,
            content=body if body else None,
        )
        upstream_resp = await client.send(upstream_req, stream=True)
    except httpx.RequestError:
        await client.aclose()
        return JSONResponse(
            status_code=502,
            content={
                "status": "bad_gateway",
                "detail": "Social upstream service is unreachable",
            },
        )

    content_type = upstream_resp.headers.get("content-type", "")
    resp_headers = _filter_response_headers(upstream_resp.headers)
    if "text/event-stream" in content_type.lower():
        resp_headers.setdefault("Cache-Control", "no-cache")
        resp_headers.setdefault("X-Accel-Buffering", "no")

        async def _stream_sse() -> AsyncGenerator[bytes]:
            try:
                async for chunk in upstream_resp.aiter_bytes():
                    yield chunk
            finally:
                await upstream_resp.aclose()
                await client.aclose()

        return StreamingResponse(
            _stream_sse(),
            status_code=upstream_resp.status_code,
            headers=resp_headers,
            media_type="text/event-stream",
        )

    try:
        payload = await upstream_resp.aread()
        status_code = upstream_resp.status_code
    finally:
        await upstream_resp.aclose()
        await client.aclose()

    return Response(
        content=payload,
        status_code=status_code,
        headers=resp_headers,
        media_type=content_type or None,
    )
