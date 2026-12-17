from __future__ import annotations

import json
import os
import re
from collections.abc import Mapping
from urllib.parse import quote, urlsplit

import httpx

from lumen_studio.domain.orders import DeliverableSpec, compute_deliverable_digest
from lumen_studio.domain.types import assert_clean_public_text
from lumen_studio.sdk import (
    PluginError,
    PluginKind,
    PluginManifest,
    SidecarSpec,
    SidecarTransport,
    sign_webhook_payload,
    verify_webhook_signature,
)

PLUGIN_ID = "lumen-social"
PLUGIN_VERSION = "0.1.0"
DEFAULT_SIDECAR_URL = "http://lumen-social:8799"
SIDECAR_URL_ENV = "LUMEN_SOCIAL_URL"
SIGNING_KEY_ENV = "LUMEN_SOCIAL_WEBHOOK_SECRET"
MIN_SIGNING_KEY_LENGTH = 32
CONTEXT_PATH = "/api/v1/commissions/{external_ref}/context"
WEBHOOK_PATH = "/api/v1/commissions/webhooks"
DELIVERED_EVENT = "order.delivered"

_EXTERNAL_REF_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,199}")
_EVENT_TYPE_RE = re.compile(r"[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+")
_IDEMPOTENCY_KEY_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,511}")
_UNSAFE_URL = (
    "Lumen Social URLs must be http(s) without credentials, fragments, or whitespace; "
    "webhook targets must use https unless they share the configured sidecar origin"
)

type _Origin = tuple[str, str, int | None]


def canonical_json(data: Mapping[str, object]) -> bytes:
    """Serialize a JSON object deterministically for HMAC signing."""
    return json.dumps(dict(data), sort_keys=True, separators=(",", ":"), allow_nan=False).encode(
        "utf-8"
    )


def _safe_origin(url: str) -> _Origin:
    """Return the (scheme, host, port) origin of a credential-free http(s) URL or fail closed."""
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError as exc:
        raise PluginError(_UNSAFE_URL) from exc
    if (
        parts.scheme not in {"http", "https"}
        or not parts.hostname
        or parts.username is not None
        or parts.password is not None
        or parts.fragment
        or not url.isprintable()
        or " " in url
    ):
        raise PluginError(_UNSAFE_URL)
    return parts.scheme, parts.hostname, port


def _require_match(value: str, pattern: re.Pattern[str], *, field: str) -> str:
    if pattern.fullmatch(value) is None:
        raise PluginError(f"Invalid {field}: {value!r}")
    return value


class LumenSocialIntegrationPlugin:
    """Commissioning-client binding to the Lumen Social sidecar over signed HTTP webhooks."""

    def __init__(
        self,
        *,
        sidecar_url: str | None = None,
        webhook_url: str | None = None,
        signing_secret: str | None = None,
        timeout_seconds: float = 10.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        endpoint = sidecar_url or os.environ.get(SIDECAR_URL_ENV) or DEFAULT_SIDECAR_URL
        sidecar_origin = _safe_origin(endpoint)
        self._base_url = endpoint.rstrip("/")
        self._webhook_url = webhook_url or f"{self._base_url}{WEBHOOK_PATH}"
        target_origin = _safe_origin(self._webhook_url)
        if target_origin[0] != "https" and target_origin != sidecar_origin:
            raise PluginError(_UNSAFE_URL)

        secret = signing_secret or os.environ.get(SIGNING_KEY_ENV) or None
        if secret is not None and len(secret) < MIN_SIGNING_KEY_LENGTH:
            raise PluginError(
                f"Webhook signing secret must be at least {MIN_SIGNING_KEY_LENGTH} characters"
            )
        self._signing_secret = secret

        self._sidecar = SidecarSpec(
            transport=SidecarTransport.HTTP_OPENAPI,
            endpoint=endpoint,
            timeout_seconds=timeout_seconds,
        )
        self._manifest = PluginManifest(
            plugin_id=PLUGIN_ID,
            kind=PluginKind.INTEGRATION,
            version=PLUGIN_VERSION,
            display_name="Lumen Social",
            description="Resolves commission context and returns signed deliverables.",
            sidecar=self._sidecar,
        )
        self._timeout = httpx.Timeout(timeout_seconds)
        self._transport = transport

    @property
    def manifest(self) -> PluginManifest:
        return self._manifest

    async def resolve_context(self, external_ref: str) -> Mapping[str, object]:
        ref = _require_match(external_ref, _EXTERNAL_REF_RE, field="external_ref")
        path = CONTEXT_PATH.format(external_ref=quote(ref, safe=""))
        response = await self._send("GET", f"{self._base_url}{path}")
        try:
            body = response.json()
        except ValueError as exc:
            raise PluginError("Lumen Social context response is not valid JSON") from exc
        if not isinstance(body, dict) or body.get("external_ref") != ref:
            raise PluginError("Lumen Social context must be a JSON object echoing external_ref")
        return body

    async def emit_webhook(
        self,
        event_type: str,
        payload: Mapping[str, object],
        *,
        idempotency_key: str,
    ) -> dict[str, object]:
        _require_match(event_type, _EVENT_TYPE_RE, field="event_type")
        _require_match(idempotency_key, _IDEMPOTENCY_KEY_RE, field="idempotency_key")
        if self._signing_secret is None:
            raise PluginError(f"Webhook signing secret is not configured ({SIGNING_KEY_ENV})")

        body = canonical_json(
            {"event_type": event_type, "idempotency_key": idempotency_key, "payload": payload}
        )
        signature = sign_webhook_payload(body, self._signing_secret)
        response = await self._send(
            "POST",
            self._webhook_url,
            content=body,
            headers={
                "Content-Type": "application/json",
                "Idempotency-Key": idempotency_key,
                "X-Lumen-Event": event_type,
                self._sidecar.hmac_header: signature,
            },
        )
        return {
            "event_type": event_type,
            "idempotency_key": idempotency_key,
            "signature": signature,
            "status_code": response.status_code,
        }

    async def deliver_to_target(
        self,
        external_ref: str,
        deliverable: DeliverableSpec,
        *,
        cost_receipt: Mapping[str, object],
    ) -> dict[str, object]:
        ref = _require_match(external_ref, _EXTERNAL_REF_RE, field="external_ref")
        assert_clean_public_text(deliverable.title, field="title")
        assert_clean_public_text(deliverable.caption, field="caption")
        digest = compute_deliverable_digest(deliverable)
        return await self.emit_webhook(
            DELIVERED_EVENT,
            {
                "external_ref": ref,
                "content_digest_sha256": digest,
                "deliverable": deliverable.model_dump(mode="json"),
                "cost_receipt": dict(cost_receipt),
            },
            idempotency_key=f"{DELIVERED_EVENT}:{ref}:{digest}",
        )

    def verify_signature(self, payload_bytes: bytes, signature: str, secret: str) -> bool:
        return verify_webhook_signature(payload_bytes, signature, secret)

    async def _send(
        self,
        method: str,
        url: str,
        *,
        content: bytes | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> httpx.Response:
        async with httpx.AsyncClient(transport=self._transport, timeout=self._timeout) as client:
            response = await client.request(method, url, content=content, headers=headers)
        response.raise_for_status()
        return response
