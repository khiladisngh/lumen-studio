from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from lumen_studio.domain.types import LumenURI


class RepresentationSpec(BaseModel):
    """Concrete file/blob representation inside an AssetVersion."""

    model_config = ConfigDict(frozen=True)

    role: str = Field(min_length=1)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    bytes_size: int = Field(ge=0)
    mime: str = Field(min_length=3)
    width: int | None = Field(default=None, ge=1)
    height: int | None = Field(default=None, ge=1)
    duration_ms: int | None = Field(default=None, ge=0)


class AssetVersionSpec(BaseModel):
    """Immutable versioned artifact lineage unit (`Entity -> Product -> Version/Hero -> Rep`)."""

    model_config = ConfigDict(frozen=True)

    asset_version_id: UUID
    product_kind: str = Field(min_length=1)
    version_num: int = Field(ge=1)
    is_hero: bool = False
    produced_by_step_key: str | None = None
    studio_rev_id: UUID | None = None
    representations: list[RepresentationSpec] = Field(min_length=1)


class ExternalBindingKey(BaseModel):
    """Decouples vendor-specific handles from pure `lumen://` and SHA-256 identities."""

    model_config = ConfigDict(frozen=True)

    asset_version_id: UUID
    content_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    backend_id: str = Field(min_length=1)


class _BaseShot(BaseModel):
    model_config = ConfigDict(frozen=True)

    shot_key: str = Field(min_length=1)
    duration_ms: int = Field(gt=0)
    refs: list[str] = Field(default_factory=list)

    @field_validator("refs")
    @classmethod
    def _validate_refs(cls, refs: list[str]) -> list[str]:
        for ref in refs:
            LumenURI.parse(ref)
        return refs


class GenStillShot(_BaseShot):
    shot_kind: Literal["gen_still"] = "gen_still"
    prompt: str = Field(min_length=1)
    aspect_ratio: str = Field(pattern=r"^\d+:\d+$")


class GenVideoShot(_BaseShot):
    shot_kind: Literal["gen_video"] = "gen_video"
    motion_prompt: str = Field(min_length=1)
    start_still_ref: str

    @field_validator("start_still_ref")
    @classmethod
    def _validate_start_ref(cls, value: str) -> str:
        LumenURI.parse(value)
        return value


class Scene3DShot(_BaseShot):
    shot_kind: Literal["scene_3d"] = "scene_3d"
    archetype_uri: str
    camera_rig: str = Field(min_length=1)

    @field_validator("archetype_uri")
    @classmethod
    def _validate_archetype(cls, value: str) -> str:
        LumenURI.parse(value)
        return value


class MographShot(_BaseShot):
    shot_kind: Literal["mograph"] = "mograph"
    template_uri: str
    overlays: list[str] = Field(default_factory=list)

    @field_validator("template_uri")
    @classmethod
    def _validate_template(cls, value: str) -> str:
        LumenURI.parse(value)
        return value


ShotCard = Annotated[
    GenStillShot | GenVideoShot | Scene3DShot | MographShot,
    Field(discriminator="shot_kind"),
]


class VoWordSpan(BaseModel):
    model_config = ConfigDict(frozen=True)

    word: str
    start_ms: int = Field(ge=0)
    end_ms: int = Field(ge=0)


class TimelineIR(BaseModel):
    """Compiler-neutral timeline interchange format for audio-synced assembly."""

    model_config = ConfigDict(frozen=True)

    total_duration_ms: int = Field(gt=0)
    shots: list[ShotCard] = Field(min_length=1)
    vo_word_spans: list[VoWordSpan] = Field(default_factory=list)
    audio_bridges: list[dict[str, object]] = Field(default_factory=list)
    trim_markers_ms: list[int] = Field(default_factory=list)
    safe_zones: dict[str, int] = Field(default_factory=dict)
