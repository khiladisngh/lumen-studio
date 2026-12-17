from __future__ import annotations

import json
import re
from collections.abc import Mapping
from graphlib import TopologicalSorter
from importlib.metadata import entry_points
from uuid import UUID, uuid4

import pytest
from lumen_studio_faceless import (
    STAGE_KEYS,
    FacelessExplainerStudioPlugin,
    HyperframesBlenderCompilerPlugin,
    TimelineCompileError,
)
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from lumen_studio.app.bus import CommandBus
from lumen_studio.domain.assets import (
    ExternalBindingKey,
    GenStillShot,
    GenVideoShot,
    MographShot,
    Scene3DShot,
    TimelineIR,
    VoWordSpan,
)
from lumen_studio.domain.commands import (
    CreateStudioCmd,
    CreateStudioRevisionCmd,
    SubmitOrderCmd,
    SubmitOrderStepInput,
    VerifiedActor,
)
from lumen_studio.domain.studio import StudioRevisionSpec
from lumen_studio.domain.types import (
    AI_ATTRIBUTION_RE,
    ActorKind,
    GateRejectedError,
    JobKind,
    OrderPriority,
    OrderStatus,
    RecipeValidationError,
    StudioRole,
    TaskStatus,
)
from lumen_studio.infra.db.models import (
    AssetVersionRow,
    EventRow,
    ExternalBindingRow,
    StudioRevisionRow,
    StudioRow,
    TaskDepRow,
    TaskRow,
)
from lumen_studio.infra.farm.orchestrator import TaskSpec
from lumen_studio.sdk import (
    DEFAULT_ENTRY_POINT_GROUP,
    PluginKind,
    PluginRegistry,
    assert_compiler_plugin_conforms,
    assert_studio_plugin_conforms,
)

_HUMAN = VerifiedActor(
    actor_id="gishant", actor_kind=ActorKind.HUMAN, scopes=frozenset({"studios:write"})
)
_AGENT = VerifiedActor(
    actor_id="showrunner", actor_kind=ActorKind.AGENT, scopes=frozenset({"orders:write"})
)
_FACELESS_ENTRY_POINTS = frozenset({"faceless-explainer", "hyperframes-blender"})
_UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
_LUMEN_URI_RE = re.compile(r"lumen://[^\"]*")


def _assert_no_leakage(payload: object, *, allow_ids: bool) -> None:
    """Fail on URLs, host paths, secrets, AI attribution, and (optionally) handles/UUIDs."""
    dumped = _LUMEN_URI_RE.sub("", json.dumps(payload, sort_keys=True))
    assert not re.search(r"https?://|www\.", dumped, re.I), dumped
    assert not re.search(r"[A-Za-z]:[\\/]|\\\\|/(?:srv|home|mnt|var|Users)/", dumped), dumped
    assert not re.search(r"secret|password|token", dumped, re.I), dumped
    assert AI_ATTRIBUTION_RE.search(dumped) is None, dumped
    if not allow_ids:
        assert "@" not in dumped, dumped
        assert _UUID_RE.search(dumped) is None, dumped


def _str_list(stage: Mapping[str, object], field: str) -> list[str]:
    value = stage[field]
    assert isinstance(value, list)
    return [str(item) for item in value]


def _slot_cost(stage: Mapping[str, object]) -> dict[str, int]:
    value = stage["slot_cost"]
    assert isinstance(value, dict)
    return {str(cap): int(cost) for cap, cost in value.items()}


def _sample_timeline() -> TimelineIR:
    return TimelineIR(
        total_duration_ms=9000,
        shots=[
            GenStillShot(
                shot_key="hook",
                duration_ms=1500,
                prompt="Stacked cardboard coins under a desk lamp",
                aspect_ratio="9:16",
                refs=["lumen://bible/demo-ch/brand/tokens@v2"],
            ),
            GenVideoShot(
                shot_key="push_in",
                duration_ms=2500,
                motion_prompt="Slow push in toward the tallest coin stack",
                start_still_ref="lumen://studio/faceless/still/hook@v1",
            ),
            Scene3DShot(
                shot_key="bar_race",
                duration_ms=3000,
                archetype_uri="lumen://studio/faceless/archetype/bar-race@hero",
                camera_rig="orbit_slow",
            ),
            MographShot(
                shot_key="outro",
                duration_ms=2000,
                template_uri="lumen://studio/faceless/template/end-card@v3",
                overlays=["Index funds beat most pickers over 30 years"],
            ),
        ],
        vo_word_spans=[VoWordSpan(word="Index", start_ms=0, end_ms=420)],
        trim_markers_ms=[8800, 120],
        safe_zones={"top": 220, "bottom": 380},
    )


def _bindings_for(timeline: TimelineIR) -> dict[str, ExternalBindingKey]:
    return {
        shot.shot_key: ExternalBindingKey(
            asset_version_id=UUID(int=idx + 1),
            content_sha256=f"{idx + 1:x}" * 64,
            backend_id=f"hf-asset-{shot.shot_key}",
        )
        for idx, shot in enumerate(timeline.shots)
    }


def test_faceless_plugins_conform_and_are_discoverable_via_entry_points() -> None:
    studio_manifest = assert_studio_plugin_conforms(FacelessExplainerStudioPlugin())
    assert studio_manifest.kind == PluginKind.STUDIO
    assert studio_manifest.plugin_id == "faceless-explainer"

    timeline = _sample_timeline()
    compiler_manifest = assert_compiler_plugin_conforms(
        HyperframesBlenderCompilerPlugin(),
        sample_timeline=timeline,
        sample_bindings=_bindings_for(timeline),
    )
    assert compiler_manifest.kind == PluginKind.COMPILER
    assert compiler_manifest.plugin_id == "hyperframes-blender"
    assert {"scene_3d", "mograph", "gen_still", "gen_video"} <= (
        HyperframesBlenderCompilerPlugin().supported_shot_kinds()
    )

    registry = PluginRegistry.discover(
        entry_points_provider=lambda: [
            ep
            for ep in entry_points(group=DEFAULT_ENTRY_POINT_GROUP)
            if ep.name in _FACELESS_ENTRY_POINTS
        ]
    )
    assert [(m.kind, m.plugin_id) for m in registry.list_all()] == [
        (PluginKind.COMPILER, "hyperframes-blender"),
        (PluginKind.STUDIO, "faceless-explainer"),
    ]
    assert isinstance(
        registry.get(PluginKind.STUDIO, "faceless-explainer"), FacelessExplainerStudioPlugin
    )
    assert isinstance(
        registry.get(PluginKind.COMPILER, "hyperframes-blender"),
        HyperframesBlenderCompilerPlugin,
    )
    _assert_no_leakage(
        [studio_manifest.model_dump(mode="json"), compiler_manifest.model_dump(mode="json")],
        allow_ids=False,
    )


def test_stage_graph_is_clean_six_stage_dag_with_satisfied_products() -> None:
    plugin = FacelessExplainerStudioPlugin()
    revision = plugin.default_revision_spec("faceless-demo")
    assert revision.studio_role == StudioRole.TURNKEY
    assert revision.consumes_products == ["brief"]
    assert revision.produces_products == ["final_package"]

    stages = plugin.plan_stage_graph(revision, {"topic": "Why index funds win"})
    assert (
        [s["stage_key"] for s in stages]
        == list(STAGE_KEYS)
        == [
            "intel",
            "script",
            "voice",
            "blender_3d",
            "mograph_comp",
            "audio_package",
        ]
    )
    deps = {str(s["stage_key"]): _str_list(s, "depends_on") for s in stages}
    assert deps == {
        "intel": [],
        "script": ["intel"],
        "voice": ["script"],
        "blender_3d": ["voice"],
        "mograph_comp": ["blender_3d"],
        "audio_package": ["mograph_comp"],
    }
    assert list(TopologicalSorter(deps).static_order()) == list(STAGE_KEYS)

    by_key = {str(s["stage_key"]): s for s in stages}
    assert by_key["intel"]["inputs"] == {"topic": "Why index funds win"}
    assert by_key["script"]["inputs"] == {}
    assert "gpu" in _str_list(by_key["blender_3d"], "required_capabilities")
    assert "hyperframes" in _str_list(by_key["mograph_comp"], "required_capabilities")
    assert all(_str_list(s, "required_capabilities") and _slot_cost(s) for s in stages)
    available = set(revision.consumes_products)
    for stage in stages:
        assert set(_str_list(stage, "consumes")) <= available, stage
        available.update(_str_list(stage, "produces"))
    assert _str_list(by_key["audio_package"], "produces") == ["final_package"]

    _assert_no_leakage(revision.model_dump(mode="json"), allow_ids=False)
    _assert_no_leakage(list(stages), allow_ids=False)

    with pytest.raises(GateRejectedError):
        plugin.plan_stage_graph(revision, {"topic": "An AI-generated look at rent"})
    with pytest.raises(TypeError):
        plugin.plan_stage_graph(revision, {"topic": 42})
    with pytest.raises(RecipeValidationError, match="turnkey"):
        plugin.plan_stage_graph(
            revision.model_copy(update={"studio_role": StudioRole.GENERATOR}), {}
        )
    with pytest.raises(RecipeValidationError, match="brief"):
        plugin.plan_stage_graph(revision.model_copy(update={"consumes_products": ["notes"]}), {})
    with pytest.raises(RecipeValidationError, match="final_package"):
        plugin.plan_stage_graph(revision.model_copy(update={"produces_products": ["still"]}), {})


@pytest.mark.asyncio
async def test_command_bus_registers_faceless_studio_and_enqueues_stage_dag(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    bus = CommandBus(sessionmaker)
    plugin = FacelessExplainerStudioPlugin()
    slug = "faceless-explainer-main"
    revision = plugin.default_revision_spec(slug)

    studio = await bus.create_studio(
        _HUMAN,
        CreateStudioCmd(
            slug=slug,
            display_name=plugin.manifest.display_name,
            engine_plugin=plugin.manifest.plugin_id,
            studio_role=revision.studio_role,
            initial_revision=revision,
        ),
    )
    landscape = {**revision.config_json, "aspect_ratio": "16:9"}
    rev2 = await bus.create_studio_revision(
        _HUMAN,
        CreateStudioRevisionCmd(
            studio_slug=slug,
            revision=revision.model_copy(update={"rev_num": 2, "config_json": landscape}),
            changelog="Landscape cut",
        ),
    )
    assert rev2.rev_num == 2

    order = await bus.submit_order(
        _AGENT,
        SubmitOrderCmd(
            idempotency_key="faceless-order-001",
            client_id="lumen-social",
            client_inputs=["brief"],
            steps=[
                SubmitOrderStepInput(
                    step_key="explainer",
                    studio_slug=slug,
                    required_capabilities=["cpu"],
                    slot_cost={"cpu": 1},
                )
            ],
        ),
    )
    assert order.status == OrderStatus.QUEUED.value

    async with sessionmaker() as session:
        studio_row = await session.get(StudioRow, studio.id)
        rev_row = await session.get(StudioRevisionRow, rev2.id)
        events = set((await session.execute(select(EventRow.event_type))).scalars().all())
    assert studio_row is not None and rev_row is not None
    assert studio_row.engine_plugin == "faceless-explainer"
    assert studio_row.active_revision_id == rev2.id
    assert {"studio.created", "studio.revision_created", "order.submitted"} <= events

    persisted = StudioRevisionSpec(
        studio_slug=slug,
        rev_num=rev_row.rev_num,
        studio_role=StudioRole(studio_row.studio_role),
        consumes_products=list(rev_row.consumes_products),
        produces_products=list(rev_row.produces_products),
        config_json=dict(rev_row.config_json),
    )
    assert persisted.config_json == {
        "compiler_plugin": "hyperframes-blender",
        "aspect_ratio": "16:9",
    }
    stages = plugin.plan_stage_graph(persisted, {})

    task_ids = {str(s["stage_key"]): uuid4() for s in stages}
    job_id = await bus.farm.enqueue_job(
        order_id=order.id,
        job_kind=JobKind.PRODUCE,
        priority=OrderPriority.P2,
        correlation_id="faceless-dag-001",
        tasks=[
            TaskSpec(
                id=task_ids[str(s["stage_key"])],
                step_key="explainer",
                stage_key=str(s["stage_key"]),
                task_type=f"studio:{slug}:{s['stage_key']}",
                required_capabilities=_str_list(s, "required_capabilities"),
                slot_cost=_slot_cost(s),
                idempotency_key=f"faceless-order-001:dag:{s['stage_key']}",
                studio_rev_id=rev2.id,
            )
            for s in stages
        ],
        deps=[
            (task_ids[str(s["stage_key"])], task_ids[dep])
            for s in stages
            for dep in _str_list(s, "depends_on")
        ],
    )

    async with sessionmaker() as session:
        rows = (await session.execute(select(TaskRow).where(TaskRow.job_id == job_id))).scalars()
        status_by_stage = {row.stage_key: row.status for row in rows}
        dep_rows = list(
            (
                await session.execute(
                    select(TaskDepRow).where(TaskDepRow.task_id.in_(list(task_ids.values())))
                )
            )
            .scalars()
            .all()
        )
    assert status_by_stage == {
        "intel": TaskStatus.QUEUED.value,
        **{key: TaskStatus.PENDING.value for key in STAGE_KEYS[1:]},
    }
    stage_by_id = {tid: key for key, tid in task_ids.items()}
    assert sorted(
        (stage_by_id[d.task_id], stage_by_id[d.depends_on_task_id]) for d in dep_rows
    ) == sorted(zip(STAGE_KEYS[1:], STAGE_KEYS[:-1], strict=True))


@pytest.mark.asyncio
async def test_compile_timeline_from_pg19_external_bindings_is_deterministic(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
) -> None:
    _engine, sessionmaker = pg_db
    timeline = _sample_timeline()
    async with sessionmaker() as session, session.begin():
        for idx, shot in enumerate(timeline.shots):
            asset_id = uuid4()
            sha = f"{idx + 10:x}" * 64
            session.add(
                AssetVersionRow(
                    id=asset_id,
                    product_kind=f"shot_{shot.shot_kind}",
                    version_num=1,
                    is_hero=True,
                    representations_json=[
                        {"role": "master", "sha256": sha, "bytes_size": 1024, "mime": "video/mp4"}
                    ],
                )
            )
            await session.flush()
            session.add(
                ExternalBindingRow(
                    id=uuid4(),
                    asset_version_id=asset_id,
                    content_sha256=sha,
                    backend_id=f"hf-{shot.shot_key}-v1",
                    external_ref=f"plate-{idx}",
                    metadata_json={"shot_key": shot.shot_key},
                )
            )

    async with sessionmaker() as session:
        binding_rows = list((await session.execute(select(ExternalBindingRow))).scalars().all())
    bindings = {
        str(row.metadata_json["shot_key"]): ExternalBindingKey(
            asset_version_id=row.asset_version_id,
            content_sha256=row.content_sha256,
            backend_id=row.backend_id,
        )
        for row in binding_rows
    }
    assert sorted(bindings) == ["bar_race", "hook", "outro", "push_in"]

    compiler = HyperframesBlenderCompilerPlugin()
    plan = compiler.compile_timeline(timeline, bindings)
    assert plan == compiler.compile_timeline(timeline, dict(reversed(bindings.items())))
    assert re.fullmatch(r"[0-9a-f]{64}", str(plan["plan_sha256"]))

    shots = plan["shots"]
    assert isinstance(shots, list)
    assert [(s["shot_key"], s["engine"], s["start_ms"], s["end_ms"]) for s in shots] == [
        ("hook", "hyperframes", 0, 1500),
        ("push_in", "hyperframes", 1500, 4000),
        ("bar_race", "blender", 4000, 7000),
        ("outro", "hyperframes", 7000, 9000),
    ]
    assert plan["blender_shot_keys"] == ["bar_race"]
    assert plan["composite_engine"] == "hyperframes"
    assert plan["trim_markers_ms"] == [120, 8800]
    for shot in shots:
        binding = bindings[shot["shot_key"]]
        assert shot["source"] == {
            "asset_version_id": str(binding.asset_version_id),
            "content_sha256": binding.content_sha256,
            "backend_id": binding.backend_id,
        }
    assert shots[2]["params"] == {
        "archetype_uri": "lumen://studio/faceless/archetype/bar-race@hero",
        "camera_rig": "orbit_slow",
    }
    _assert_no_leakage(plan, allow_ids=True)


class _RogueShot(BaseModel):
    shot_key: str
    shot_kind: str
    duration_ms: int
    refs: list[str] = []


def test_compile_timeline_fails_closed_on_bad_bindings_and_shots() -> None:
    compiler = HyperframesBlenderCompilerPlugin()
    timeline = _sample_timeline()
    bindings = _bindings_for(timeline)

    missing = {k: v for k, v in bindings.items() if k != "bar_race"}
    with pytest.raises(TimelineCompileError, match=r"Missing external binding.*bar_race"):
        compiler.compile_timeline(timeline, missing)
    with pytest.raises(TimelineCompileError, match="Missing external binding"):
        compiler.compile_timeline(timeline, {})
    with pytest.raises(TimelineCompileError, match="unknown shot"):
        compiler.compile_timeline(timeline, {**bindings, "ghost": bindings["hook"]})

    for bad_backend in (
        "https://cdn.example.com/plate.mp4",
        r"D:\Fleet\media\plate.mp4",
        "/srv/lumen/plates/plate.mp4",
        "plates/../../etc/passwd",
    ):
        poisoned = {
            **bindings,
            "hook": bindings["hook"].model_copy(update={"backend_id": bad_backend}),
        }
        with pytest.raises(TimelineCompileError, match="opaque backend ID"):
            compiler.compile_timeline(timeline, poisoned)

    with pytest.raises(TimelineCompileError, match="sum to"):
        compiler.compile_timeline(
            timeline.model_copy(update={"total_duration_ms": 10000}), bindings
        )

    dup = timeline.model_copy(update={"shots": [timeline.shots[0], timeline.shots[0]]})
    with pytest.raises(TimelineCompileError, match="Duplicate shot_key"):
        compiler.compile_timeline(dup, {"hook": bindings["hook"]})

    tainted_outro = timeline.shots[3].model_copy(update={"overlays": ["Made with AI in seconds"]})
    tainted = timeline.model_copy(update={"shots": [*timeline.shots[:3], tainted_outro]})
    with pytest.raises(GateRejectedError):
        compiler.compile_timeline(tainted, bindings)

    rogue = TimelineIR.model_construct(
        total_duration_ms=1000,
        shots=[_RogueShot(shot_key="holo", shot_kind="hologram", duration_ms=1000)],
        vo_word_spans=[],
        audio_bridges=[],
        trim_markers_ms=[],
        safe_zones={},
    )
    with pytest.raises(TimelineCompileError, match="Unsupported shot_kind 'hologram'"):
        compiler.compile_timeline(rogue, {"holo": bindings["hook"]})
