"""Plugin SDK contracts, discovery, and conformance assertions."""

from lumen_studio.sdk.conformance import (
    assert_compiler_plugin_conforms,
    assert_integration_plugin_conforms,
    assert_studio_plugin_conforms,
    sign_webhook_payload,
    verify_webhook_signature,
)
from lumen_studio.sdk.manifest import (
    PluginConformanceError,
    PluginError,
    PluginKind,
    PluginManifest,
    SidecarSpec,
    SidecarTransport,
)
from lumen_studio.sdk.protocols import (
    PROTOCOL_BY_KIND,
    AgentPlugin,
    CompilerPlugin,
    IntegrationPlugin,
    StudioPlugin,
    ToolPlugin,
)
from lumen_studio.sdk.registry import DEFAULT_ENTRY_POINT_GROUP, EntryPointLike, PluginRegistry

__all__ = [
    "DEFAULT_ENTRY_POINT_GROUP",
    "PROTOCOL_BY_KIND",
    "AgentPlugin",
    "CompilerPlugin",
    "EntryPointLike",
    "IntegrationPlugin",
    "PluginConformanceError",
    "PluginError",
    "PluginKind",
    "PluginManifest",
    "PluginRegistry",
    "SidecarSpec",
    "SidecarTransport",
    "StudioPlugin",
    "ToolPlugin",
    "assert_compiler_plugin_conforms",
    "assert_integration_plugin_conforms",
    "assert_studio_plugin_conforms",
    "sign_webhook_payload",
    "verify_webhook_signature",
]
