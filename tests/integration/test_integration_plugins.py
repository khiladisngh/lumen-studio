from __future__ import annotations

import json
from collections.abc import Callable
from decimal import Decimal
from uuid import uuid4

import httpx
import pytest
from lumen_int_social import LumenSocialIntegrationPlugin
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from fixtures.plugins.mock_webhook_integration import (
    MOCK_SIGNING_SECRET,
    MockWebhookIntegrationPlugin,
)
from lumen_studio.app.bus import CommandBus
from lumen_studio.domain.commands import (
    CreateStudioCmd,
    MarkOrderDeliveredCmd,
    SubmitOrderCmd,
    SubmitOrderStepInput,
    VerifiedActor,
)
from lumen_studio.domain.orders import (
    DeliverableAssetRef,
    DeliverableSpec,
    compute_deliverable_digest,
)
from lumen_studio.domain.studio import StudioRevisionSpec
from lumen_studio.domain.types import (
    ActorKind,
    BillingMode,
    GateRejectedError,
    JudgeLayer,
    JudgeScope,
    StudioRole,
    VerdictOutcome,
)
from lumen_studio.infra.db.models import QaVerdictRow
from lumen_studio.infra.db.repositories import UnitOfWork
from lumen_studio.sdk import (
    PluginError,
    PluginKind,
    PluginRegistry,
    assert_integration_plugin_conforms,
)

SIGNING_SECRET = "integration-test-webhook-signing-secret-min-32-chars"
SIDECAR_URL = "http://lumen-social:8799"
WEBHOOK_URL = f"{SIDECAR_URL}/api/v1/commissions/webhooks"
EXPLICIT_TIMEOUT = {"connect": 10.0, "read": 10.0, "write": 10.0, "pool": 10.0}


@pytest.fixture(autouse=True)
def _isolated_social_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("LUMEN_SOCIAL_URL", raising=False)
    monkeypatch.delenv("LUMEN_SOCIAL_WEBHOOK_SECRET", raising=False)


def _sidecar(
    requests: list[httpx.Request],
    respond: Callable[[httpx.Request], httpx.Response] | None = None,
) -> httpx.MockTransport:
    def _handle(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return respond(request) if respond else httpx.Response(202, json={"accepted": True})

    return httpx.MockTransport(_handle)


def _canonical(data: dict[str, object]) -> bytes:
    return json.dumps(data, sort_keys=True, separators=(",", ":")).encode("utf-8")


def test_lumen_social_plugin_conforms_is_discoverable_and_keeps_secrets_out_of_manifest() -> None:
    plugin = LumenSocialIntegrationPlugin(signing_secret=SIGNING_SECRET)
    manifest = assert_integration_plugin_conforms(plugin)
    assert manifest.plugin_id == "lumen-social"
    assert manifest.kind == PluginKind.INTEGRATION
    assert manifest.sidecar is not None
    assert manifest.sidecar.endpoint == SIDECAR_URL
    assert SIGNING_SECRET not in manifest.model_dump_json()

    registry = PluginRegistry.discover()
    discovered = registry.get(PluginKind.INTEGRATION, "lumen-social")
    assert isinstance(discovered, LumenSocialIntegrationPlugin)
    assert "lumen-social" in [m.plugin_id for m in registry.list_by_kind(PluginKind.INTEGRATION)]

    mock_manifest = assert_integration_plugin_conforms(MockWebhookIntegrationPlugin())
    assert mock_manifest.plugin_id == "mock-webhook"


@pytest.mark.asyncio
async def test_emit_webhook_signs_canonical_json_with_hmac_and_idempotency_headers() -> None:
    requests: list[httpx.Request] = []
    plugin = LumenSocialIntegrationPlugin(
        signing_secret=SIGNING_SECRET, transport=_sidecar(requests)
    )

    result = await plugin.emit_webhook(
        "order.progress",
        {"order_id": "ord-1", "pct": 50},
        idempotency_key="evt-ord-1-progress",
    )

    assert len(requests) == 1
    sent = requests[0]
    assert sent.method == "POST"
    assert str(sent.url) == WEBHOOK_URL
    assert sent.extensions["timeout"] == EXPLICIT_TIMEOUT
    assert sent.headers["Idempotency-Key"] == "evt-ord-1-progress"
    assert sent.headers["X-Lumen-Event"] == "order.progress"
    assert sent.content == _canonical(
        {
            "event_type": "order.progress",
            "idempotency_key": "evt-ord-1-progress",
            "payload": {"order_id": "ord-1", "pct": 50},
        }
    )
    signature = sent.headers["X-Lumen-Signature-256"]
    assert result == {
        "event_type": "order.progress",
        "idempotency_key": "evt-ord-1-progress",
        "signature": signature,
        "status_code": 202,
    }

    assert plugin.verify_signature(sent.content, signature, SIGNING_SECRET) is True
    tampered_body = sent.content.replace(b'"pct":50', b'"pct":99')
    tampered_sig = signature[:-1] + ("1" if signature[-1] == "0" else "0")
    assert plugin.verify_signature(tampered_body, signature, SIGNING_SECRET) is False
    assert plugin.verify_signature(sent.content, tampered_sig, SIGNING_SECRET) is False
    assert plugin.verify_signature(sent.content, "", SIGNING_SECRET) is False
    assert plugin.verify_signature(sent.content, signature, "") is False


@pytest.mark.asyncio
async def test_emit_webhook_fails_closed_without_secret_on_bad_keys_and_sidecar_errors() -> None:
    requests: list[httpx.Request] = []
    unsigned = LumenSocialIntegrationPlugin(transport=_sidecar(requests))
    with pytest.raises(PluginError, match="signing secret"):
        await unsigned.emit_webhook("order.delivered", {}, idempotency_key="evt-1")

    with pytest.raises(PluginError, match="at least 32"):
        LumenSocialIntegrationPlugin(signing_secret="too-short")

    signed = LumenSocialIntegrationPlugin(
        signing_secret=SIGNING_SECRET, transport=_sidecar(requests)
    )
    for event_type, key in [("Order Delivered", "evt-1"), ("order.delivered", "bad key\n")]:
        with pytest.raises(PluginError, match="Invalid"):
            await signed.emit_webhook(event_type, {}, idempotency_key=key)
    assert requests == []

    failing = LumenSocialIntegrationPlugin(
        signing_secret=SIGNING_SECRET,
        transport=_sidecar(requests, lambda _req: httpx.Response(503, json={"detail": "down"})),
    )
    with pytest.raises(httpx.HTTPStatusError):
        await failing.emit_webhook("order.delivered", {}, idempotency_key="evt-503")
    assert len(requests) == 1


@pytest.mark.parametrize(
    "bad_url",
    [
        "http://attacker.example/hook",
        "ftp://lumen-social:8799/hook",
        "javascript:alert(1)",
        "https://user:pass@social.example/hook",
        "https:///missing-host",
        " https://social.example/hook",
        "https://social.example/hook\n",
        "https://social.example/hook#frag",
        "https://social.example:99999/hook",
    ],
)
def test_unsafe_webhook_targets_are_rejected(bad_url: str) -> None:
    with pytest.raises(PluginError, match="https"):
        LumenSocialIntegrationPlugin(webhook_url=bad_url, signing_secret=SIGNING_SECRET)


def test_https_and_same_origin_sidecar_webhook_targets_are_allowed() -> None:
    for url in ["https://social.example/hooks", f"{SIDECAR_URL}/custom-hooks"]:
        LumenSocialIntegrationPlugin(webhook_url=url, signing_secret=SIGNING_SECRET)
    with pytest.raises(PluginError):
        LumenSocialIntegrationPlugin(sidecar_url="http://svc:pw@lumen-social:8799")


@pytest.mark.asyncio
async def test_resolve_context_queries_sidecar_and_validates_json() -> None:
    ref = "slot:2026-12-18.01"
    requests: list[httpx.Request] = []
    plugin = LumenSocialIntegrationPlugin(
        transport=_sidecar(
            requests,
            lambda _req: httpx.Response(200, json={"external_ref": ref, "brief": {"lang": "en"}}),
        )
    )

    context = await plugin.resolve_context(ref)
    assert context == {"external_ref": ref, "brief": {"lang": "en"}}
    assert requests[0].method == "GET"
    assert requests[0].url.path == f"/api/v1/commissions/{ref}/context"
    assert requests[0].extensions["timeout"] == EXPLICIT_TIMEOUT

    for bad_ref in ["", "../etc/passwd", "slot/../admin", "slot 1"]:
        with pytest.raises(PluginError, match="external_ref"):
            await plugin.resolve_context(bad_ref)
    assert len(requests) == 1

    for bad_body in [b"not-json", b"[1, 2]", b'{"external_ref": "other-slot"}']:
        bad = LumenSocialIntegrationPlugin(
            transport=_sidecar(
                requests, lambda _req, body=bad_body: httpx.Response(200, content=body)
            )
        )
        with pytest.raises(PluginError, match="Lumen Social context"):
            await bad.resolve_context(ref)


@pytest.mark.asyncio
async def test_deliver_to_target_ships_hash_bound_deliverable_and_ledger_receipt(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    bus = CommandBus(sessionmaker)
    human = VerifiedActor(actor_id="gishant", actor_kind=ActorKind.HUMAN, scopes=frozenset())
    agent = VerifiedActor(actor_id="showrunner", actor_kind=ActorKind.AGENT, scopes=frozenset())
    await bus.create_studio(
        human,
        CreateStudioCmd(
            slug="social-explainer",
            display_name="Social Explainer Studio",
            engine_plugin="faceless-explainer",
            studio_role=StudioRole.TURNKEY,
            initial_revision=StudioRevisionSpec(
                studio_slug="social-explainer",
                rev_num=1,
                studio_role=StudioRole.TURNKEY,
                consumes_products=["brief"],
                produces_products=["final_package"],
            ),
        ),
    )
    order = await bus.submit_order(
        agent,
        SubmitOrderCmd(
            idempotency_key="order-social-001",
            client_id="lumen-social",
            external_ref="slot-2026-12-18-01",
            client_inputs=["brief"],
            steps=[
                SubmitOrderStepInput(
                    step_key="render",
                    studio_slug="social-explainer",
                    required_capabilities=["cpu"],
                    slot_cost={"cpu": 1},
                )
            ],
        ),
    )
    assert order.external_ref is not None

    async with UnitOfWork(sessionmaker) as uow:
        entry = await uow.cost_ledger.reserve(
            correlation_id="corr-social-1",
            client_id="lumen-social",
            order_id=order.id,
            studio_id=None,
            task_id=None,
            role_name="research",
            billing_mode=BillingMode.MODE_A_API,
            provider="synthetic",
            model_preset="mode_a_api:synthetic/test-model",
            cost_usd=Decimal("0.010000"),
            credit_delta=0,
            idempotency_key="ledger-social-1",
        )
        await uow.cost_ledger.settle(
            entry.id,
            input_tokens=1000,
            output_tokens=200,
            reasoning_tokens=0,
            cost_usd=Decimal("0.012000"),
        )
        await uow.commit()
    cost_receipt = await bus.get_order_costs(order.id)
    assert cost_receipt["total_usd"] == "0.012000"

    pkg = DeliverableSpec(
        title="Why Rates Moved",
        caption="Primary-source breakdown",
        assets=[
            DeliverableAssetRef(slot_role="video_9x16", asset_version_id=uuid4(), sha256="c" * 64)
        ],
    )
    verdict_id = uuid4()
    async with sessionmaker() as session, session.begin():
        session.add(
            QaVerdictRow(
                id=verdict_id,
                order_id=order.id,
                package_digest_sha256=compute_deliverable_digest(pkg),
                layer=JudgeLayer.L3_MULTIMODAL.value,
                scope=JudgeScope.FULL.value,
                verdict=VerdictOutcome.PASS.value,
            )
        )
    delivered = await bus.mark_order_delivered(
        agent,
        MarkOrderDeliveredCmd(
            order_id=order.id,
            title=pkg.title,
            caption=pkg.caption,
            assets=pkg.assets,
            qa_verdict_id=verdict_id,
            cost_receipt=cost_receipt,
        ),
    )
    assert delivered.version_num == 1

    requests: list[httpx.Request] = []
    plugin = LumenSocialIntegrationPlugin(
        signing_secret=SIGNING_SECRET, transport=_sidecar(requests)
    )
    first = await plugin.deliver_to_target(
        order.external_ref, pkg, cost_receipt=delivered.cost_receipt_json
    )
    second = await plugin.deliver_to_target(
        order.external_ref, pkg, cost_receipt=delivered.cost_receipt_json
    )

    expected_key = f"order.delivered:{order.external_ref}:{delivered.content_digest_sha256}"
    assert first == second
    assert first["idempotency_key"] == expected_key
    assert len(requests) == 2
    assert requests[0].content == requests[1].content
    sent = requests[0]
    assert sent.headers["Idempotency-Key"] == expected_key
    assert plugin.verify_signature(
        sent.content, sent.headers["X-Lumen-Signature-256"], SIGNING_SECRET
    )
    payload = json.loads(sent.content)["payload"]
    assert payload["external_ref"] == order.external_ref
    assert payload["content_digest_sha256"] == delivered.content_digest_sha256
    assert payload["deliverable"]["title"] == pkg.title
    assert payload["cost_receipt"]["total_usd"] == "0.012000"
    assert len(payload["cost_receipt"]["entries"]) == 1

    tainted = pkg.model_copy(update={"title": "Made with AI market recap"})
    with pytest.raises(GateRejectedError):
        await plugin.deliver_to_target(order.external_ref, tainted, cost_receipt=cost_receipt)
    assert len(requests) == 2

    mock = MockWebhookIntegrationPlugin()
    mock_first = await mock.deliver_to_target(
        order.external_ref, pkg, cost_receipt=delivered.cost_receipt_json
    )
    await mock.deliver_to_target(order.external_ref, pkg, cost_receipt=delivered.cost_receipt_json)
    assert list(mock.webhooks) == [expected_key]
    body = mock_first["body"]
    signature = mock_first["signature"]
    assert isinstance(body, bytes) and isinstance(signature, str)
    assert mock.verify_signature(body, signature, MOCK_SIGNING_SECRET)
    assert not mock.verify_signature(body + b" ", signature, MOCK_SIGNING_SECRET)
