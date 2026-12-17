from __future__ import annotations

from enum import StrEnum
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, model_validator

from lumen_studio.domain.types import DomainError


class PluginError(DomainError):
    """Base error for plugin registration, lookup, and lifecycle failures."""


class PluginConformanceError(PluginError):
    """Raised when a plugin violates its declared Protocol or SDK contract."""


class PluginKind(StrEnum):
    """The five extensible plugin roles supported by Lumen Studio."""

    STUDIO = "studio"
    COMPILER = "compiler"
    AGENT = "agent"
    TOOL = "tool"
    INTEGRATION = "integration"


class SidecarTransport(StrEnum):
    """Supported process/service boundary transports for external plugins."""

    HTTP_OPENAPI = "http_openapi"
    MCP_STREAMABLE_HTTP = "mcp_streamable_http"
    CLI_JSON = "cli_json"


class SidecarSpec(BaseModel):
    """Boundary contract for out-of-process HTTP, MCP, or CLI sidecar plugins."""

    model_config = ConfigDict(frozen=True)

    transport: SidecarTransport
    endpoint: str = Field(min_length=1)
    auth_header: str = Field(default="Authorization", min_length=1)
    hmac_header: str = Field(default="X-Lumen-Signature-256", min_length=1)
    timeout_seconds: float = Field(default=30.0, gt=0.0, le=600.0)

    @model_validator(mode="after")
    def _validate_endpoint(self) -> SidecarSpec:
        cleaned = self.endpoint.strip()
        if not cleaned:
            raise ValueError("Sidecar endpoint must be non-empty")
        if cleaned != self.endpoint:
            raise ValueError("Sidecar endpoint must not have leading or trailing whitespace")

        if self.transport in {
            SidecarTransport.HTTP_OPENAPI,
            SidecarTransport.MCP_STREAMABLE_HTTP,
        }:
            parsed = urlsplit(cleaned)
            if parsed.scheme not in {"http", "https"} or not parsed.netloc:
                raise ValueError(
                    f"Transport {self.transport.value!r} requires a valid http(s) URL, "
                    f"got {self.endpoint!r}"
                )
        elif self.transport == SidecarTransport.CLI_JSON and ".." in cleaned:
            raise ValueError(f"Path traversal forbidden in CLI endpoint: {self.endpoint!r}")
        return self


class PluginManifest(BaseModel):
    """Declarative metadata identifying a plugin and its execution requirements."""

    model_config = ConfigDict(frozen=True)

    plugin_id: str = Field(min_length=1, pattern=r"^[a-z0-9][a-z0-9_-]*$")
    kind: PluginKind
    version: str = Field(min_length=1)
    display_name: str = Field(min_length=1)
    description: str = ""
    required_capabilities: list[str] = Field(default_factory=list)
    sidecar: SidecarSpec | None = None
    metadata: dict[str, object] = Field(default_factory=dict)
