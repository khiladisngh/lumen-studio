from __future__ import annotations

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.responses import JSONResponse

from lumen_studio.app.bus import CommandBus
from lumen_studio.infra.auth.tokens import TokenService
from lumen_studio.infra.config import Settings, load_settings
from lumen_studio.infra.db.engine import create_engine_and_sessionmaker, ping_database
from lumen_studio.infra.logging import configure_logging, get_logger
from lumen_studio.infra.storage.cas import LocalCasBlobStore
from lumen_studio.surfaces.api.routes_blobs import router as blobs_router
from lumen_studio.surfaces.api.routes_events import router as events_router
from lumen_studio.surfaces.api.routes_farm import router as farm_router
from lumen_studio.surfaces.api.routes_orders import router as orders_router
from lumen_studio.surfaces.api.routes_studios import router as studios_router
from lumen_studio.surfaces.mcp.server import create_mcp_server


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
    app.state.tokens = tokens
    app.state.cas = cas
    app.state.mcp = mcp

    app.include_router(studios_router)
    app.include_router(orders_router)
    app.include_router(farm_router)
    app.include_router(blobs_router)
    app.include_router(events_router)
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

    return app
