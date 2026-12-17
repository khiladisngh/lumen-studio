from __future__ import annotations

import json
from collections.abc import Mapping

from lumen_studio.domain.orders import DeliverableSpec, compute_deliverable_digest
from lumen_studio.domain.types import assert_clean_public_text
from lumen_studio.sdk import (
    PluginKind,
    PluginManifest,
    sign_webhook_payload,
    verify_webhook_signature,
)

MOCK_SIGNING_SECRET = "mock-webhook-integration-signing-secret-32+"


class MockWebhookIntegrationPlugin:
    """Deterministic in-memory IntegrationPlugin recording signed webhooks by idempotency key."""

    def __init__(self, *, signing_secret: str = MOCK_SIGNING_SECRET) -> None:
        self._signing_secret = signing_secret
        self.webhooks: dict[str, dict[str, object]] = {}

    @property
    def manifest(self) -> PluginManifest:
        return PluginManifest(
            plugin_id="mock-webhook",
            kind=PluginKind.INTEGRATION,
            version="0.0.0",
            display_name="Mock Webhook Integration",
        )

    async def resolve_context(self, external_ref: str) -> Mapping[str, object]:
        return {"external_ref": external_ref}

    async def emit_webhook(
        self,
        event_type: str,
        payload: Mapping[str, object],
        *,
        idempotency_key: str,
    ) -> dict[str, object]:
        if idempotency_key not in self.webhooks:
            body = json.dumps(
                {
                    "event_type": event_type,
                    "idempotency_key": idempotency_key,
                    "payload": dict(payload),
                },
                sort_keys=True,
                separators=(",", ":"),
            ).encode("utf-8")
            self.webhooks[idempotency_key] = {
                "event_type": event_type,
                "payload": dict(payload),
                "body": body,
                "signature": sign_webhook_payload(body, self._signing_secret),
            }
        return dict(self.webhooks[idempotency_key])

    async def deliver_to_target(
        self,
        external_ref: str,
        deliverable: DeliverableSpec,
        *,
        cost_receipt: Mapping[str, object],
    ) -> dict[str, object]:
        assert_clean_public_text(deliverable.title, field="title")
        assert_clean_public_text(deliverable.caption, field="caption")
        digest = compute_deliverable_digest(deliverable)
        return await self.emit_webhook(
            "order.delivered",
            {
                "external_ref": external_ref,
                "content_digest_sha256": digest,
                "cost_receipt": dict(cost_receipt),
            },
            idempotency_key=f"order.delivered:{external_ref}:{digest}",
        )

    def verify_signature(self, payload_bytes: bytes, signature: str, secret: str) -> bool:
        return verify_webhook_signature(payload_bytes, signature, secret)
