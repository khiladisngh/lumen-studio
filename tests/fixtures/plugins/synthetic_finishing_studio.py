from __future__ import annotations

from collections.abc import Mapping, Sequence

from lumen_studio.domain.studio import StudioRevisionSpec
from lumen_studio.domain.types import StudioRole
from lumen_studio.sdk import PluginKind, PluginManifest


class SyntheticFinishingStudioPlugin:
    """Deterministic single-stage assembler Studio (`still_plate -> final_package`) for CI."""

    @property
    def manifest(self) -> PluginManifest:
        return PluginManifest(
            plugin_id="synthetic-finishing",
            kind=PluginKind.STUDIO,
            version="0.0.0",
            display_name="Synthetic Finishing Studio",
            required_capabilities=["cpu"],
        )

    def default_revision_spec(self, studio_slug: str) -> StudioRevisionSpec:
        return StudioRevisionSpec(
            studio_slug=studio_slug,
            rev_num=1,
            studio_role=StudioRole.ASSEMBLER,
            consumes_products=["still_plate"],
            produces_products=["final_package"],
        )

    def plan_stage_graph(
        self,
        revision: StudioRevisionSpec,
        context: Mapping[str, object],
    ) -> Sequence[dict[str, object]]:
        _ = context
        return [
            {
                "stage_key": "finish",
                "depends_on": [],
                "required_capabilities": ["cpu"],
                "slot_cost": {"cpu": 1},
                "consumes": list(revision.consumes_products),
                "produces": list(revision.produces_products),
            }
        ]

    def render(self, still_plate: bytes, *, note: str = "") -> bytes:
        """Stand-in for a real finisher: wraps the upstream plate plus an optional rework note."""
        return b"FINAL_PACKAGE\n" + still_plate + b"\n" + note.encode("utf-8")
