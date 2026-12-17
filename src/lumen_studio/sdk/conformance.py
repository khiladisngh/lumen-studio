from __future__ import annotations

import hashlib
import hmac
import secrets
from collections.abc import Mapping, Sequence

from lumen_studio.domain.assets import ExternalBindingKey, TimelineIR
from lumen_studio.domain.studio import StudioRevisionSpec
from lumen_studio.sdk.manifest import PluginConformanceError, PluginKind, PluginManifest
from lumen_studio.sdk.protocols import CompilerPlugin, IntegrationPlugin, StudioPlugin


def sign_webhook_payload(payload_bytes: bytes, secret: str) -> str:
    """Compute a deterministic HMAC-SHA256 webhook signature header value."""
    if not secret:
        raise ValueError("Webhook signing secret must be non-empty")
    digest = hmac.new(secret.encode("utf-8"), payload_bytes, hashlib.sha256).hexdigest()
    return f"sha256={digest}"


def verify_webhook_signature(payload_bytes: bytes, signature: str, secret: str) -> bool:
    """Verify an HMAC-SHA256 webhook signature using constant-time comparison."""
    if not secret or not signature.startswith("sha256="):
        return False
    expected = sign_webhook_payload(payload_bytes, secret)
    return hmac.compare_digest(signature, expected)


def assert_studio_plugin_conforms(
    plugin: object,
    *,
    sample_slug: str = "sample-studio",
) -> PluginManifest:
    """Verify a StudioPlugin emits valid revisions and non-empty dict stage graphs."""
    if not isinstance(plugin, StudioPlugin):
        raise PluginConformanceError(f"Plugin {plugin!r} does not implement StudioPlugin")
    manifest = plugin.manifest
    if not isinstance(manifest, PluginManifest) or manifest.kind != PluginKind.STUDIO:
        raise PluginConformanceError("StudioPlugin manifest must declare kind='studio'")

    revision = plugin.default_revision_spec(sample_slug)
    if not isinstance(revision, StudioRevisionSpec):
        raise PluginConformanceError("default_revision_spec() must return StudioRevisionSpec")

    stages = plugin.plan_stage_graph(revision, {})
    if (
        not isinstance(stages, Sequence)
        or isinstance(stages, (str, bytes))
        or len(stages) == 0
        or not all(isinstance(stage, dict) for stage in stages)
    ):
        raise PluginConformanceError(
            "plan_stage_graph() must return a non-empty sequence of stage dicts"
        )
    return manifest


def assert_compiler_plugin_conforms(
    plugin: object,
    *,
    sample_timeline: TimelineIR,
    sample_bindings: Mapping[str, ExternalBindingKey] | None = None,
) -> PluginManifest:
    """Verify a CompilerPlugin compiles TimelineIR into a structured dict spec."""
    if not isinstance(plugin, CompilerPlugin):
        raise PluginConformanceError(f"Plugin {plugin!r} does not implement CompilerPlugin")
    manifest = plugin.manifest
    if not isinstance(manifest, PluginManifest) or manifest.kind != PluginKind.COMPILER:
        raise PluginConformanceError("CompilerPlugin manifest must declare kind='compiler'")

    shot_kinds = plugin.supported_shot_kinds()
    if not isinstance(shot_kinds, frozenset) or len(shot_kinds) == 0:
        raise PluginConformanceError(
            "supported_shot_kinds() must return a non-empty frozenset[str]"
        )

    compiled = plugin.compile_timeline(sample_timeline, sample_bindings or {})
    if not isinstance(compiled, dict):
        raise PluginConformanceError("compile_timeline() must return a dictionary")
    return manifest


def assert_integration_plugin_conforms(
    plugin: object,
    *,
    secret: str | None = None,
) -> PluginManifest:
    """Verify an IntegrationPlugin enforces HMAC-SHA256 verification fail-closed."""
    if not isinstance(plugin, IntegrationPlugin):
        raise PluginConformanceError(f"Plugin {plugin!r} does not implement IntegrationPlugin")
    manifest = plugin.manifest
    if not isinstance(manifest, PluginManifest) or manifest.kind != PluginKind.INTEGRATION:
        raise PluginConformanceError("IntegrationPlugin manifest must declare kind='integration'")

    signing_secret = secrets.token_hex(24) if secret is None else secret
    wrong_secret = f"wrong-{secrets.token_hex(24)}"
    sample_payload = b'{"event":"order.delivered","order_id":"conformance"}'
    valid_sig = sign_webhook_payload(sample_payload, signing_secret)
    if not plugin.verify_signature(sample_payload, valid_sig, signing_secret):
        raise PluginConformanceError("IntegrationPlugin rejected a valid HMAC-SHA256 signature")
    if plugin.verify_signature(b'{"event":"tampered"}', valid_sig, signing_secret):
        raise PluginConformanceError("IntegrationPlugin accepted a tampered payload")
    if plugin.verify_signature(sample_payload, valid_sig, wrong_secret):
        raise PluginConformanceError("IntegrationPlugin accepted an invalid signing secret")
    return manifest
