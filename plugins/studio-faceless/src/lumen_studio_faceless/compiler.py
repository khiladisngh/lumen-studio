from __future__ import annotations

import hashlib
import json
import re
from collections import Counter
from collections.abc import Mapping

from lumen_studio.domain.assets import ExternalBindingKey, MographShot, TimelineIR
from lumen_studio.domain.types import assert_clean_public_text
from lumen_studio.sdk import PluginError, PluginKind, PluginManifest

PLUGIN_ID = "hyperframes-blender"
PLUGIN_VERSION = "0.1.0"
COMPOSITE_ENGINE = "hyperframes"

_ENGINE_BY_SHOT_KIND: dict[str, str] = {
    "gen_still": "hyperframes",
    "gen_video": "hyperframes",
    "mograph": "hyperframes",
    "scene_3d": "blender",
}
_SHOT_COMMON_FIELDS = frozenset({"shot_key", "shot_kind", "duration_ms", "refs"})
# Backend handles must be opaque IDs: no URLs, host paths, drive letters, or traversal.
_HOST_LOCATION_RE = re.compile(r"://|\\|\.\.|^/|^[A-Za-z]:")


class TimelineCompileError(PluginError):
    """Raised when a TimelineIR cannot be compiled into a closed, fully bound render plan."""


class HyperframesBlenderCompilerPlugin:
    """Compiles TimelineIR into a Blender plate + HyperFrames composite render plan."""

    @property
    def manifest(self) -> PluginManifest:
        return PluginManifest(
            plugin_id=PLUGIN_ID,
            kind=PluginKind.COMPILER,
            version=PLUGIN_VERSION,
            display_name="HyperFrames + Blender Compiler",
            description="Blender scene plates composited with HyperFrames motion graphics",
            required_capabilities=["blender", "hyperframes"],
        )

    def supported_shot_kinds(self) -> frozenset[str]:
        return frozenset(_ENGINE_BY_SHOT_KIND)

    def compile_timeline(
        self,
        timeline: TimelineIR,
        bindings: Mapping[str, ExternalBindingKey],
    ) -> dict[str, object]:
        shot_keys = [shot.shot_key for shot in timeline.shots]
        duplicates = sorted(key for key, count in Counter(shot_keys).items() if count > 1)
        if duplicates:
            raise TimelineCompileError(f"Duplicate shot_key(s) in timeline: {duplicates}")

        missing = sorted(set(shot_keys) - bindings.keys())
        if missing:
            raise TimelineCompileError(f"Missing external binding for shot(s): {missing}")
        unknown = sorted(bindings.keys() - set(shot_keys))
        if unknown:
            raise TimelineCompileError(f"Bindings reference unknown shot(s): {unknown}")

        planned_ms = sum(shot.duration_ms for shot in timeline.shots)
        if planned_ms != timeline.total_duration_ms:
            raise TimelineCompileError(
                f"Shot durations sum to {planned_ms} ms but timeline declares "
                f"{timeline.total_duration_ms} ms"
            )

        shots: list[dict[str, object]] = []
        cursor_ms = 0
        for shot in timeline.shots:
            engine = _ENGINE_BY_SHOT_KIND.get(shot.shot_kind)
            if engine is None:
                raise TimelineCompileError(
                    f"Unsupported shot_kind {shot.shot_kind!r} for shot {shot.shot_key!r}"
                )
            binding = bindings[shot.shot_key]
            if _HOST_LOCATION_RE.search(binding.backend_id):
                raise TimelineCompileError(
                    f"Binding for shot {shot.shot_key!r} must be an opaque backend ID, "
                    "not a URL or host path"
                )
            if isinstance(shot, MographShot):
                for idx, overlay in enumerate(shot.overlays):
                    assert_clean_public_text(
                        overlay, field=f"shots.{shot.shot_key}.overlays[{idx}]"
                    )

            shots.append(
                {
                    "shot_key": shot.shot_key,
                    "shot_kind": shot.shot_kind,
                    "engine": engine,
                    "start_ms": cursor_ms,
                    "end_ms": cursor_ms + shot.duration_ms,
                    "refs": list(shot.refs),
                    "params": shot.model_dump(mode="json", exclude=set(_SHOT_COMMON_FIELDS)),
                    "source": {
                        "asset_version_id": str(binding.asset_version_id),
                        "content_sha256": binding.content_sha256,
                        "backend_id": binding.backend_id,
                    },
                }
            )
            cursor_ms += shot.duration_ms

        plan: dict[str, object] = {
            "compiler": PLUGIN_ID,
            "compiler_version": PLUGIN_VERSION,
            "composite_engine": COMPOSITE_ENGINE,
            "total_duration_ms": timeline.total_duration_ms,
            "blender_shot_keys": [s["shot_key"] for s in shots if s["engine"] == "blender"],
            "shots": shots,
            "vo_word_spans": [span.model_dump(mode="json") for span in timeline.vo_word_spans],
            "audio_bridges": [dict(bridge) for bridge in timeline.audio_bridges],
            "trim_markers_ms": sorted(timeline.trim_markers_ms),
            "safe_zones": dict(sorted(timeline.safe_zones.items())),
        }
        canonical = json.dumps(plan, sort_keys=True, separators=(",", ":")).encode("utf-8")
        plan["plan_sha256"] = hashlib.sha256(canonical).hexdigest()
        return plan
