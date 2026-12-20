from __future__ import annotations

from collections.abc import AsyncGenerator
from pathlib import Path

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse
from httpx import ASGITransport, AsyncClient
from pydantic import SecretStr

from lumen_studio.domain.types import HumanGateScope
from lumen_studio.infra.agents.router import AgentRouter
from lumen_studio.infra.auth.tokens import TokenService
from lumen_studio.infra.config import Settings
from lumen_studio.surfaces.api.main import create_app


def _dummy_settings(
    *,
    social_upstream_url: str | None = None,
    social_upstream_token: SecretStr | None = None,
    web_dist_dir: Path | None = None,
) -> Settings:
    return Settings(
        database_url=SecretStr("postgresql+psycopg://u:p@127.0.0.1:5432/test_db"),
        jwt_secret=SecretStr("unit-test-jwt-secret-min-32-chars-ok!!!!"),
        environment="test",
        social_upstream_url=social_upstream_url,
        social_upstream_token=social_upstream_token,
        web_dist_dir=web_dist_dir,
    )


def _mock_social_upstream() -> FastAPI:
    upstream = FastAPI()

    @upstream.api_route("/api/v1/ping", methods=["GET", "POST", "DELETE"])
    async def ping(request: Request) -> JSONResponse:
        return JSONResponse(
            {
                "method": request.method,
                "auth": request.headers.get("authorization"),
                "query": request.url.query,
            }
        )

    @upstream.get("/api/v1/events/stream")
    async def stream(request: Request) -> StreamingResponse:
        auth = request.headers.get("authorization") or ""

        async def _chunks() -> AsyncGenerator[str]:
            yield f'id: 7\nevent: social.tick\ndata: {{"auth":"{auth}"}}\n\n'

        return StreamingResponse(_chunks(), media_type="text/event-stream")

    return upstream


@pytest.mark.asyncio
async def test_auth_me_social_proxy_and_spa_fallback_without_db(tmp_path: Path) -> None:
    dist = tmp_path / "web_dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text('<div id="root"></div>', encoding="utf-8")
    (dist / "assets" / "bundle.js").write_text("export {};", encoding="utf-8")

    # 1. Unconfigured proxy returns 503
    unconfigured = create_app(_dummy_settings())
    tokens = TokenService("unit-test-jwt-secret-min-32-chars-ok!!!!")
    human_tok = tokens.issue_human_token(
        "gishant", scopes=["orders:read", HumanGateScope.APPROVE_SPEND.value]
    )
    agent_tok = tokens.issue_agent_token("showrunner", scopes=["orders:read"])

    async with AsyncClient(transport=ASGITransport(app=unconfigured), base_url="http://test") as c:
        assert (await c.get("/api/v1/auth/me")).status_code == 401
        me = await c.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {human_tok}"})
        assert me.status_code == 200
        assert me.json() == {
            "actor_id": "gishant",
            "actor_kind": "human",
            "scopes": ["human:approve_spend", "orders:read"],
            "human_gates": ["human:approve_spend"],
        }

        res_503 = await c.get(
            "/api/social/api/v1/ping",
            headers={"Authorization": f"Bearer {human_tok}"},
        )
        assert res_503.status_code == 503
        assert res_503.json() == {
            "status": "unconfigured",
            "detail": "LUMEN_SOCIAL_UPSTREAM_URL is not configured",
        }

    # 2. Configured proxy + SPA fallback + strict boundaries
    configured = create_app(
        _dummy_settings(
            social_upstream_url="http://social.internal:8799",
            social_upstream_token=SecretStr("social-admin-token-value"),
            web_dist_dir=dist,
        )
    )
    configured.state.social_proxy_transport = ASGITransport(app=_mock_social_upstream())
    configured.state.bus = object()

    async with AsyncClient(transport=ASGITransport(app=configured), base_url="http://test") as c:
        # Path traversal / null byte / scheme override / query-fragment smuggling -> 400
        for bad in (
            "/api/social/%2e%2e/etc",
            "/api/social/api/v1/ping%00x",
            "/api/social/https://evil.example/p",
            "/api/social//evil.example/p",
            "/api/social/api/v1/ping%3finjected=1",
            "/api/social/api/v1/ping%3Ffoo=bar",
            "/api/social/api/v1/ping%23frag",
        ):
            r = await c.get(bad, headers={"Authorization": f"Bearer {human_tok}"})
            assert r.status_code == 400, (bad, r.status_code, r.text)

        # Agent without X-Lumen-Social-Authorization -> 403
        r_agent_403 = await c.get(
            "/api/social/api/v1/ping",
            headers={"Authorization": f"Bearer {agent_tok}"},
        )
        assert r_agent_403.status_code == 403

        # Agent with caller header -> 200 using caller header
        r_agent_ok = await c.delete(
            "/api/social/api/v1/ping?dry=1",
            headers={
                "Authorization": f"Bearer {agent_tok}",
                "X-Lumen-Social-Authorization": "Bearer caller-tok",
            },
        )
        assert r_agent_ok.status_code == 200
        assert r_agent_ok.json() == {
            "method": "DELETE",
            "auth": "Bearer caller-tok",
            "query": "dry=1",
        }

        # Human without caller header -> uses server secret
        r_human_ok = await c.get(
            "/api/social/api/v1/ping",
            headers={"Authorization": f"Bearer {human_tok}"},
        )
        assert r_human_ok.status_code == 200
        assert r_human_ok.json()["auth"] == "Bearer social-admin-token-value"

        # SSE passthrough
        async with c.stream(
            "GET",
            "/api/social/api/v1/events/stream",
            headers={
                "Authorization": f"Bearer {human_tok}",
                "Accept": "text/event-stream",
            },
        ) as sse:
            assert sse.status_code == 200
            assert "text/event-stream" in sse.headers.get("content-type", "")
            text = (await sse.aread()).decode("utf-8")
            assert "event: social.tick" in text
            assert "Bearer social-admin-token-value" in text

        # Farm human-only 403 + strict bool 422 guards checked before DB touch
        gate_403 = await c.post(
            "/api/farm/gates",
            headers={"Authorization": f"Bearer {agent_tok}"},
            json={"capability": "global:pipeline", "paused": True, "reason": "nope"},
        )
        assert gate_403.status_code == 403

        gate_422_str = await c.post(
            "/api/farm/gates",
            headers={"Authorization": f"Bearer {human_tok}"},
            json={"capability": "global:pipeline", "paused": "false", "reason": "nope"},
        )
        assert gate_422_str.status_code == 422

        gate_422_int = await c.post(
            "/api/farm/gates",
            headers={"Authorization": f"Bearer {human_tok}"},
            json={"capability": "global:pipeline", "paused": 1, "reason": "nope"},
        )
        assert gate_422_int.status_code == 422

        override_403 = await c.post(
            "/api/farm/workers/00000000-0000-0000-0000-000000000001/override",
            headers={"Authorization": f"Bearer {agent_tok}"},
            json={"lazy_target_status": "awake"},
        )
        assert override_403.status_code == 403

        # SPA static + extensionless fallback + non-masking of /api/* and missing .js/.css
        assert (await c.get("/")).text == '<div id="root"></div>'
        assert (await c.get("/farm")).text == '<div id="root"></div>'
        assert (await c.get("/assets/bundle.js")).text == "export {};"
        assert (await c.get("/assets/nope.js")).status_code == 404
        assert (await c.get("/missing.css")).status_code == 404
        assert (await c.get("/api/missing")).status_code == 404
        assert (await c.get("/api/v1/unknown")).status_code == 404


@pytest.mark.asyncio
async def test_agent_routes_unknown_role_returns_404() -> None:
    class _RouterBus:
        async def get_agent_routes(
            self, *, role_name: str | None = None
        ) -> list[dict[str, object]]:
            router = AgentRouter()
            policies = [router.get_policy(role_name)] if role_name else router.list_policies()
            return [{"role_name": p.role_name, "status": "ready"} for p in policies]

    app = create_app(_dummy_settings())
    app.state.bus = _RouterBus()
    tokens = TokenService("unit-test-jwt-secret-min-32-chars-ok!!!!")
    human_tok = tokens.issue_human_token("gishant", scopes=["orders:read"])

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        res = await c.get(
            "/api/v1/agents/routes",
            params={"role_name": "nonexistent_role"},
            headers={"Authorization": f"Bearer {human_tok}"},
        )
        assert res.status_code == 404
        assert "nonexistent_role" in res.json()["detail"]
