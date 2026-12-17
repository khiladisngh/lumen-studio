from __future__ import annotations

import ast
import json
from collections.abc import Mapping, Sequence
from pathlib import Path
from uuid import uuid4

import pytest
from pydantic import ValidationError
from typer.testing import CliRunner

from lumen_studio.domain.assets import ExternalBindingKey, GenStillShot, TimelineIR
from lumen_studio.domain.orders import DeliverableSpec
from lumen_studio.domain.studio import StudioRevisionSpec
from lumen_studio.domain.types import StudioRole
from lumen_studio.sdk import (
    PluginConformanceError,
    PluginError,
    PluginKind,
    PluginManifest,
    PluginRegistry,
    SidecarSpec,
    SidecarTransport,
    assert_compiler_plugin_conforms,
    assert_integration_plugin_conforms,
    assert_studio_plugin_conforms,
    sign_webhook_payload,
    verify_webhook_signature,
)
from lumen_studio.surfaces.cli.main import app as cli_app


class _FakeEntryPoint:
    def __init__(self, name: str, target: object) -> None:
        self.name = name
        self._target = target

    def load(self) -> object:
        return self._target


class _DemoStudioPlugin:
    @property
    def manifest(self) -> PluginManifest:
        return PluginManifest(
            plugin_id="demo-studio",
            kind=PluginKind.STUDIO,
            version="0.1.0",
            display_name="Demo Studio",
            required_capabilities=["cpu"],
        )

    def default_revision_spec(self, studio_slug: str) -> StudioRevisionSpec:
        return StudioRevisionSpec(
            studio_slug=studio_slug,
            rev_num=1,
            studio_role=StudioRole.TURNKEY,
            consumes_products=["brief"],
            produces_products=["final_package"],
        )

    def plan_stage_graph(
        self,
        revision: StudioRevisionSpec,
        context: Mapping[str, object],
    ) -> Sequence[dict[str, object]]:
        _ = (revision, context)
        return [{"stage": "script"}, {"stage": "render"}]


class _DemoToolPlugin:
    @property
    def manifest(self) -> PluginManifest:
        return PluginManifest(
            plugin_id="demo-tool",
            kind=PluginKind.TOOL,
            version="0.1.0",
            display_name="Demo Tool",
        )

    def tool_pack_id(self) -> str:
        return "ffmpeg-pack"

    def required_binaries(self) -> tuple[str, ...]:
        return ("ffmpeg", "ffprobe")


class _DemoCompilerPlugin:
    @property
    def manifest(self) -> PluginManifest:
        return PluginManifest(
            plugin_id="demo-compiler",
            kind=PluginKind.COMPILER,
            version="0.1.0",
            display_name="Demo Compiler",
        )

    def supported_shot_kinds(self) -> frozenset[str]:
        return frozenset({"gen_still"})

    def compile_timeline(
        self,
        timeline: TimelineIR,
        bindings: Mapping[str, ExternalBindingKey],
    ) -> dict[str, object]:
        return {
            "total_duration_ms": timeline.total_duration_ms,
            "shots": len(timeline.shots),
            "bindings": sorted(bindings.keys()),
        }


class _DemoIntegrationPlugin:
    def __init__(self, *, insecure: bool = False) -> None:
        self._insecure = insecure

    @property
    def manifest(self) -> PluginManifest:
        return PluginManifest(
            plugin_id="demo-social",
            kind=PluginKind.INTEGRATION,
            version="0.1.0",
            display_name="Demo Social Integration",
            sidecar=SidecarSpec(
                transport=SidecarTransport.HTTP_OPENAPI,
                endpoint="http://lumen-social:8799",
            ),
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
        return {"event_type": event_type, "idempotency_key": idempotency_key, "payload": payload}

    async def deliver_to_target(
        self,
        external_ref: str,
        deliverable: DeliverableSpec,
        *,
        cost_receipt: Mapping[str, object],
    ) -> dict[str, object]:
        return {
            "external_ref": external_ref,
            "title": deliverable.title,
            "cost_receipt": cost_receipt,
        }

    def verify_signature(self, payload_bytes: bytes, signature: str, secret: str) -> bool:
        if self._insecure:
            return True
        return verify_webhook_signature(payload_bytes, signature, secret)


class _BrokenStudioMissingMethod:
    @property
    def manifest(self) -> PluginManifest:
        return PluginManifest(
            plugin_id="broken-studio",
            kind=PluginKind.STUDIO,
            version="0.1.0",
            display_name="Broken Studio",
        )


def test_plugin_registry_validates_protocols_and_rejects_broken_plugins() -> None:
    tool_instance = _DemoToolPlugin()
    registry = PluginRegistry.discover(
        entry_points_provider=lambda: [
            _FakeEntryPoint("studio", _DemoStudioPlugin),
            _FakeEntryPoint("tool", tool_instance),
        ]
    )

    all_manifests = registry.list_all()
    assert [(m.kind, m.plugin_id) for m in all_manifests] == [
        (PluginKind.STUDIO, "demo-studio"),
        (PluginKind.TOOL, "demo-tool"),
    ]
    assert [m.plugin_id for m in registry.list_by_kind(PluginKind.STUDIO)] == ["demo-studio"]
    assert registry.get(PluginKind.TOOL, "demo-tool") is tool_instance

    with pytest.raises(PluginError, match="not registered"):
        registry.get(PluginKind.AGENT, "missing-agent")

    with pytest.raises(PluginConformanceError, match="StudioPlugin"):
        registry.register(_BrokenStudioMissingMethod())

    with pytest.raises(PluginConformanceError, match=r"\.manifest"):
        registry.register(object())

    with pytest.raises(PluginError, match="Duplicate plugin"):
        registry.register(_DemoStudioPlugin())


def test_integration_plugin_sidecar_spec_and_hmac_conformance() -> None:
    http_sidecar = SidecarSpec(
        transport=SidecarTransport.HTTP_OPENAPI,
        endpoint="https://social.internal:8799/api",
    )
    mcp_sidecar = SidecarSpec(
        transport=SidecarTransport.MCP_STREAMABLE_HTTP,
        endpoint="http://127.0.0.1:8799/mcp",
    )
    cli_sidecar = SidecarSpec(
        transport=SidecarTransport.CLI_JSON,
        endpoint="lumen-social-cli",
    )
    assert http_sidecar.endpoint.startswith("https://")
    assert mcp_sidecar.transport == SidecarTransport.MCP_STREAMABLE_HTTP
    assert cli_sidecar.endpoint == "lumen-social-cli"

    for bad_transport, bad_endpoint in [
        (SidecarTransport.HTTP_OPENAPI, "ftp://invalid.internal"),
        (SidecarTransport.MCP_STREAMABLE_HTTP, "not-a-url"),
        (SidecarTransport.HTTP_OPENAPI, " http://leading-space.internal"),
        (SidecarTransport.CLI_JSON, "../escape/tool"),
    ]:
        with pytest.raises(ValidationError):
            SidecarSpec(transport=bad_transport, endpoint=bad_endpoint)

    secret = "unit-test-webhook-hmac-secret-32-chars!"
    payload = b'{"order_id":"ord-1","status":"delivered"}'
    sig = sign_webhook_payload(payload, secret)
    assert verify_webhook_signature(payload, sig, secret) is True
    assert verify_webhook_signature(b'{"order_id":"tampered"}', sig, secret) is False
    assert verify_webhook_signature(payload, "invalid-prefix", secret) is False
    assert verify_webhook_signature(payload, sig, "") is False

    studio_manifest = assert_studio_plugin_conforms(_DemoStudioPlugin())
    assert studio_manifest.plugin_id == "demo-studio"

    timeline = TimelineIR(
        total_duration_ms=2000,
        shots=[
            GenStillShot(
                shot_key="s1",
                duration_ms=2000,
                prompt="Architectural wireframe hero still",
                aspect_ratio="9:16",
                refs=["lumen://bible/demo/ref/hero@v1"],
            )
        ],
    )
    binding = ExternalBindingKey(
        asset_version_id=uuid4(),
        content_sha256="a" * 64,
        backend_id="hf-asset-1",
    )
    compiler_manifest = assert_compiler_plugin_conforms(
        _DemoCompilerPlugin(),
        sample_timeline=timeline,
        sample_bindings={"s1": binding},
    )
    assert compiler_manifest.plugin_id == "demo-compiler"

    integration_manifest = assert_integration_plugin_conforms(_DemoIntegrationPlugin())
    assert integration_manifest.plugin_id == "demo-social"

    with pytest.raises(PluginConformanceError, match="tampered payload"):
        assert_integration_plugin_conforms(_DemoIntegrationPlugin(insecure=True))


def test_sdk_layer_forbids_io_and_infra_imports() -> None:
    sdk_dir = Path(__file__).resolve().parents[2] / "src" / "lumen_studio" / "sdk"
    forbidden_roots = {
        "asyncio",
        "fastapi",
        "httpx",
        "lumen_node",
        "lumen_studio.app",
        "lumen_studio.infra",
        "lumen_studio.surfaces",
        "os",
        "pathlib",
        "psycopg",
        "requests",
        "socket",
        "sqlalchemy",
        "subprocess",
        "typer",
    }

    sdk_files = sorted(sdk_dir.glob("*.py"))
    assert len(sdk_files) == 5

    for py_file in sdk_files:
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    root = alias.name.split(".")[0]
                    assert root not in forbidden_roots, (
                        f"Forbidden import {alias.name} in {py_file}"
                    )
            elif isinstance(node, ast.ImportFrom) and node.module:
                for bad in forbidden_roots:
                    assert node.module != bad and not node.module.startswith(f"{bad}."), (
                        f"Forbidden import-from {node.module} in {py_file}"
                    )


def test_typer_cli_plugins_list_outputs_installed_workspace_plugins() -> None:
    runner = CliRunner()
    res_all = runner.invoke(cli_app, ["plugins", "list"])
    assert res_all.exit_code == 0, res_all.output
    assert [(m["kind"], m["plugin_id"]) for m in json.loads(res_all.stdout)] == [
        ("compiler", "hyperframes-blender"),
        ("integration", "lumen-social"),
        ("studio", "faceless-explainer"),
    ]

    res_filtered = runner.invoke(cli_app, ["plugins", "list", "--kind", "integration"])
    assert res_filtered.exit_code == 0, res_filtered.output
    assert [m["plugin_id"] for m in json.loads(res_filtered.stdout)] == ["lumen-social"]

    res_empty = runner.invoke(cli_app, ["plugins", "list", "--kind", "agent"])
    assert res_empty.exit_code == 0, res_empty.output
    assert json.loads(res_empty.stdout) == []
