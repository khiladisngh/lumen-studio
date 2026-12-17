from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any, Protocol, runtime_checkable

from lumen_studio.domain.agents import ModelRoleSpec
from lumen_studio.domain.assets import ExternalBindingKey, TimelineIR
from lumen_studio.domain.orders import DeliverableSpec
from lumen_studio.domain.studio import StudioRevisionSpec
from lumen_studio.sdk.manifest import PluginKind, PluginManifest


@runtime_checkable
class StudioPlugin(Protocol):
    """Generates default revision specs and production stage DAGs for a Studio kind."""

    @property
    def manifest(self) -> PluginManifest: ...

    def default_revision_spec(self, studio_slug: str) -> StudioRevisionSpec: ...

    def plan_stage_graph(
        self,
        revision: StudioRevisionSpec,
        context: Mapping[str, object],
    ) -> Sequence[dict[str, object]]: ...


@runtime_checkable
class CompilerPlugin(Protocol):
    """Compiles vendor-neutral TimelineIR + ShotCards into render/driver specs."""

    @property
    def manifest(self) -> PluginManifest: ...

    def supported_shot_kinds(self) -> frozenset[str]: ...

    def compile_timeline(
        self,
        timeline: TimelineIR,
        bindings: Mapping[str, ExternalBindingKey],
    ) -> dict[str, object]: ...


@runtime_checkable
class AgentPlugin(Protocol):
    """Supplies agent role policies and routing definitions."""

    @property
    def manifest(self) -> PluginManifest: ...

    def supported_roles(self) -> frozenset[str]: ...

    def build_role_policy(self, role_name: str) -> ModelRoleSpec: ...


@runtime_checkable
class ToolPlugin(Protocol):
    """Declares self-provisioned binary tool packs required on farm workers."""

    @property
    def manifest(self) -> PluginManifest: ...

    def tool_pack_id(self) -> str: ...

    def required_binaries(self) -> tuple[str, ...]: ...


@runtime_checkable
class IntegrationPlugin(Protocol):
    """Binds external commissioning clients (e.g., Lumen Social) via webhooks & delivery."""

    @property
    def manifest(self) -> PluginManifest: ...

    async def resolve_context(self, external_ref: str) -> Mapping[str, object]: ...

    async def emit_webhook(
        self,
        event_type: str,
        payload: Mapping[str, object],
        *,
        idempotency_key: str,
    ) -> dict[str, object]: ...

    async def deliver_to_target(
        self,
        external_ref: str,
        deliverable: DeliverableSpec,
        *,
        cost_receipt: Mapping[str, object],
    ) -> dict[str, object]: ...

    def verify_signature(self, payload_bytes: bytes, signature: str, secret: str) -> bool: ...


PROTOCOL_BY_KIND: dict[PluginKind, type[Any]] = {
    PluginKind.STUDIO: StudioPlugin,
    PluginKind.COMPILER: CompilerPlugin,
    PluginKind.AGENT: AgentPlugin,
    PluginKind.TOOL: ToolPlugin,
    PluginKind.INTEGRATION: IntegrationPlugin,
}
