from __future__ import annotations

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, JSONResponse

from lumen_studio.app.bus import CommandBus
from lumen_studio.infra.auth.tokens import TokenService
from lumen_studio.infra.config import Settings, load_settings
from lumen_studio.infra.db.engine import create_engine_and_sessionmaker, ping_database
from lumen_studio.infra.logging import configure_logging, get_logger
from lumen_studio.infra.storage.cas import LocalCasBlobStore
from lumen_studio.surfaces.api.routes_agents import router as agents_router
from lumen_studio.surfaces.api.routes_auth import router as auth_router
from lumen_studio.surfaces.api.routes_blobs import router as blobs_router
from lumen_studio.surfaces.api.routes_events import router as events_router
from lumen_studio.surfaces.api.routes_farm import router as farm_router
from lumen_studio.surfaces.api.routes_orders import router as orders_router
from lumen_studio.surfaces.api.routes_social_proxy import router as social_proxy_router
from lumen_studio.surfaces.api.routes_studios import router as studios_router
from lumen_studio.surfaces.mcp.server import create_mcp_server

_RESERVED_PREFIXES = frozenset({"api", "mcp", "healthz", "readyz"})


def _resolve_web_dist_dir(explicit: Path | None) -> Path | None:
    """Resolve the built console SPA directory if an index.html bundle exists."""
    candidates: list[Path] = []
    if explicit is not None:
        candidates.append(explicit)
    candidates.append(Path("/app/web/dist"))
    repo_root = Path(__file__).resolve().parents[4]
    candidates.append(repo_root / "web" / "apps" / "console" / "dist")
    for candidate in candidates:
        if (candidate / "index.html").is_file():
            return candidate.resolve()
    return None


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build the FastAPI + FastMCP application with fail-closed DB readiness probes."""
    resolved = settings if settings is not None else load_settings()
    configure_logging(resolved.log_level)
    log = get_logger("lumen_studio.api")

    tokens = TokenService(resolved.jwt_secret.get_secret_value())
    cas = LocalCasBlobStore(resolved.blob_root)
    holder: dict[str, CommandBus] = {}

    mcp = create_mcp_server(lambda: holder["bus"], tokens)
    mcp_app = mcp.http_app(path="/", stateless_http=True, json_response=True)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncGenerator[None]:
        engine, sessionmaker = create_engine_and_sessionmaker(resolved)
        bus = CommandBus(sessionmaker)
        holder["bus"] = bus
        app.state.settings = resolved
        app.state.engine = engine
        app.state.sessionmaker = sessionmaker
        app.state.bus = bus
        app.state.tokens = tokens
        app.state.cas = cas
        app.state.mcp = mcp
        log.info("studio_api_started", environment=resolved.environment)
        try:
            async with mcp_app.lifespan(app):
                yield
        finally:
            await engine.dispose()
            log.info("studio_api_stopped")

    app = FastAPI(title="Lumen Studio v2", version="0.1.0", lifespan=lifespan)
    app.state.settings = resolved
    app.state.tokens = tokens
    app.state.cas = cas
    app.state.mcp = mcp

    app.include_router(auth_router)
    app.include_router(studios_router)
    app.include_router(orders_router)
    app.include_router(agents_router)
    app.include_router(farm_router)
    app.include_router(blobs_router)
    app.include_router(events_router)
    app.include_router(social_proxy_router)
    app.mount("/mcp", mcp_app)

    @app.get("/healthz")
    async def healthz() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/readyz", response_model=None)
    async def readyz() -> dict[str, int | str] | JSONResponse:
        try:
            info = await ping_database(app.state.engine)
        except Exception as exc:
            detail = str(exc).strip() or exc.__class__.__name__
            log.error("readiness_check_failed", detail=detail)
            return JSONResponse(
                status_code=503,
                content={"status": "not_ready", "detail": detail},
            )
        return {"status": "ready", **info}

    web_dist = _resolve_web_dist_dir(resolved.web_dist_dir)
    if web_dist is not None:
        index_html = web_dist / "index.html"

        @app.api_route("/{full_path:path}", methods=["GET", "HEAD"], include_in_schema=False)
        async def serve_spa(full_path: str) -> FileResponse:
            cleaned = full_path.lstrip("/")
            first_segment = cleaned.split("/", 1)[0]
            if first_segment in _RESERVED_PREFIXES:
                raise HTTPException(status_code=404, detail="Not found")
            if ".." in cleaned or "\\" in cleaned or "\x00" in cleaned:
                raise HTTPException(status_code=400, detail="Invalid asset path")

            if cleaned:
                candidate = (web_dist / cleaned).resolve()
                if not candidate.is_relative_to(web_dist):
                    raise HTTPException(status_code=400, detail="Invalid asset path")
                if candidate.is_file():
                    headers = (
                        {"Cache-Control": "public, max-age=31536000, immutable"}
                        if cleaned.startswith("assets/")
                        else None
                    )
                    return FileResponse(candidate, headers=headers)
                if Path(cleaned).suffix:
                    raise HTTPException(status_code=404, detail="Asset not found")

            return FileResponse(
                index_html,
                media_type="text/html",
                headers={"Cache-Control": "no-cache"},
            )

    return app
