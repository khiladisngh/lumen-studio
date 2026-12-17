from __future__ import annotations

import hashlib
from collections.abc import Mapping, Sequence

from lumen_studio.domain.studio import StudioRevisionSpec
from lumen_studio.domain.types import StudioRole
from lumen_studio.sdk import PluginKind, PluginManifest


class SyntheticStillStudioPlugin:
    """Deterministic single-stage generator Studio (`brief -> still_plate`) for CI chains."""

    @property
    def manifest(self) -> PluginManifest:
        return PluginManifest(
            plugin_id="synthetic-still",
            kind=PluginKind.STUDIO,
            version="0.0.0",
            display_name="Synthetic Still Studio",
            required_capabilities=["cpu"],
        )

    def default_revision_spec(self, studio_slug: str) -> StudioRevisionSpec:
        return StudioRevisionSpec(
            studio_slug=studio_slug,
            rev_num=1,
            studio_role=StudioRole.GENERATOR,
            consumes_products=["brief"],
            produces_products=["still_plate"],
        )

    def plan_stage_graph(
        self,
        revision: StudioRevisionSpec,
        context: Mapping[str, object],
    ) -> Sequence[dict[str, object]]:
        _ = context
        return [
            {
                "stage_key": "still",
                "depends_on": [],
                "required_capabilities": ["cpu"],
                "slot_cost": {"cpu": 1},
                "consumes": list(revision.consumes_products),
                "produces": list(revision.produces_products),
            }
        ]

    def render(self, brief: bytes) -> bytes:
        """Stand-in for a real generator: a deterministic plate derived from the brief."""
        return b"STILL_PLATE\n" + hashlib.sha256(brief).hexdigest().encode("ascii")
