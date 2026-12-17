from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from lumen_studio.domain.studio import StudioRevisionSpec
from lumen_studio.domain.types import RecipeValidationError, StudioRole, assert_clean_public_text
from lumen_studio.sdk import PluginKind, PluginManifest

PLUGIN_ID = "faceless-explainer"
PLUGIN_VERSION = "0.1.0"
COMPILER_PLUGIN_ID = "hyperframes-blender"
INPUT_PRODUCT = "brief"
OUTPUT_PRODUCT = "final_package"


@dataclass(frozen=True, slots=True)
class _Stage:
    key: str
    label: str
    depends_on: tuple[str, ...]
    capabilities: tuple[str, ...]
    slot_cost: tuple[tuple[str, int], ...]
    consumes: tuple[str, ...]
    produces: tuple[str, ...]


_STAGES: tuple[_Stage, ...] = (
    _Stage(
        key="intel",
        label="Research the brief and collect sourced facts",
        depends_on=(),
        capabilities=("cpu",),
        slot_cost=(("cpu", 1),),
        consumes=(INPUT_PRODUCT,),
        produces=("research_notes",),
    ),
    _Stage(
        key="script",
        label="Write the narration script and shot list",
        depends_on=("intel",),
        capabilities=("cpu",),
        slot_cost=(("cpu", 1),),
        consumes=("research_notes",),
        produces=("script", "timeline_ir"),
    ),
    _Stage(
        key="voice",
        label="Record narration with word-level timings",
        depends_on=("script",),
        capabilities=("cpu",),
        slot_cost=(("cpu", 1),),
        consumes=("script",),
        produces=("vo_track",),
    ),
    _Stage(
        key="blender_3d",
        label="Render 3D scene plates",
        depends_on=("voice",),
        capabilities=("blender", "gpu"),
        slot_cost=(("gpu", 1),),
        consumes=("timeline_ir", "vo_track"),
        produces=("scene_plates",),
    ),
    _Stage(
        key="mograph_comp",
        label="Composite motion graphics over scene plates",
        depends_on=("blender_3d",),
        capabilities=("cpu", "hyperframes"),
        slot_cost=(("cpu", 1),),
        consumes=("timeline_ir", "scene_plates"),
        produces=("comp_master",),
    ),
    _Stage(
        key="audio_package",
        label="Mix, master and package the final cut",
        depends_on=("mograph_comp",),
        capabilities=("cpu", "ffmpeg"),
        slot_cost=(("cpu", 1),),
        consumes=("comp_master", "vo_track"),
        produces=(OUTPUT_PRODUCT,),
    ),
)

STAGE_KEYS: tuple[str, ...] = tuple(stage.key for stage in _STAGES)


class FacelessExplainerStudioPlugin:
    """Turnkey faceless explainer Studio: brief in, packaged final cut out, in six stages."""

    @property
    def manifest(self) -> PluginManifest:
        return PluginManifest(
            plugin_id=PLUGIN_ID,
            kind=PluginKind.STUDIO,
            version=PLUGIN_VERSION,
            display_name="Faceless Explainer Studio",
            description="Narrated 3D and motion graphics explainers from a single brief",
            required_capabilities=sorted({cap for s in _STAGES for cap in s.capabilities}),
        )

    def default_revision_spec(self, studio_slug: str) -> StudioRevisionSpec:
        return StudioRevisionSpec(
            studio_slug=studio_slug,
            rev_num=1,
            studio_role=StudioRole.TURNKEY,
            consumes_products=[INPUT_PRODUCT],
            produces_products=[OUTPUT_PRODUCT],
            config_json={"compiler_plugin": COMPILER_PLUGIN_ID, "aspect_ratio": "9:16"},
        )

    def plan_stage_graph(
        self,
        revision: StudioRevisionSpec,
        context: Mapping[str, object],
    ) -> Sequence[dict[str, object]]:
        if revision.studio_role != StudioRole.TURNKEY:
            raise RecipeValidationError(
                f"{PLUGIN_ID} plans turnkey revisions only, got {revision.studio_role.value!r}"
            )
        if INPUT_PRODUCT not in revision.consumes_products:
            raise RecipeValidationError(f"{PLUGIN_ID} revision must consume {INPUT_PRODUCT!r}")
        if OUTPUT_PRODUCT not in revision.produces_products:
            raise RecipeValidationError(f"{PLUGIN_ID} revision must produce {OUTPUT_PRODUCT!r}")

        topic = context.get("topic")
        if topic is not None:
            if not isinstance(topic, str):
                raise TypeError(f"context['topic'] must be str, got {type(topic).__name__}")
            assert_clean_public_text(topic, field="context.topic")

        stages: list[dict[str, object]] = []
        for stage in _STAGES:
            assert_clean_public_text(stage.label, field=f"stages.{stage.key}.label")
            stages.append(
                {
                    "stage_key": stage.key,
                    "label": stage.label,
                    "depends_on": list(stage.depends_on),
                    "required_capabilities": list(stage.capabilities),
                    "slot_cost": dict(stage.slot_cost),
                    "consumes": list(stage.consumes),
                    "produces": list(stage.produces),
                    "inputs": {"topic": topic} if stage.key == "intel" and topic else {},
                }
            )
        return stages
