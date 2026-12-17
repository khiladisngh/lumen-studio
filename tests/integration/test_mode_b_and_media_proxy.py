from __future__ import annotations

import shutil
import subprocess
import sys
from decimal import Decimal
from pathlib import Path

import pytest
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from lumen_studio.app.bus import CommandBus
from lumen_studio.domain.commands import (
    CreateStudioCmd,
    SubmitOrderCmd,
    SubmitOrderStepInput,
    VerifiedActor,
)
from lumen_studio.domain.studio import StudioRevisionSpec
from lumen_studio.domain.types import (
    ActorKind,
    BillingMode,
    FaultDomain,
    ReservationState,
    StudioRole,
)
from lumen_studio.infra.agents import (
    MAX_INLINE_MEDIA_BUDGET_BYTES,
    AgentRouter,
    HeadlessCliExecutor,
    ModeBCallSpec,
    ModeBFaultError,
    prepare_total_budget_media_proxy,
)
from lumen_studio.infra.db.models import OrderRow
from lumen_studio.infra.db.repositories import UnitOfWork


class _ReviewPayload(BaseModel):
    summary: str
    tags: list[str]


async def _seed_order(
    sessionmaker: async_sessionmaker[AsyncSession],
    *,
    idem_key: str,
) -> OrderRow:
    bus = CommandBus(sessionmaker)
    human = VerifiedActor(actor_id="gishant", actor_kind=ActorKind.HUMAN, scopes=frozenset())
    agent = VerifiedActor(actor_id="showrunner", actor_kind=ActorKind.AGENT, scopes=frozenset())
    await bus.create_studio(
        human,
        CreateStudioCmd(
            slug="mode-b-desk",
            display_name="Mode B Desk",
            engine_plugin="faceless-explainer",
            studio_role=StudioRole.TURNKEY,
            initial_revision=StudioRevisionSpec(
                studio_slug="mode-b-desk",
                rev_num=1,
                studio_role=StudioRole.TURNKEY,
                consumes_products=["brief"],
                produces_products=["final_package"],
            ),
        ),
    )
    return await bus.submit_order(
        agent,
        SubmitOrderCmd(
            idempotency_key=idem_key,
            client_id="lumen-social",
            client_inputs=["brief"],
            steps=[
                SubmitOrderStepInput(
                    step_key="qa",
                    studio_slug="mode-b-desk",
                    required_capabilities=["cpu"],
                    slot_cost={"cpu": 1},
                )
            ],
        ),
    )


def test_total_attachment_budget_proxy_triggers_on_14mb_video_plus_11mb_refs(
    tmp_path: Path,
) -> None:
    video_path = tmp_path / "reel_master.mp4"
    wav_path = tmp_path / "voice_ref.wav"
    video_path.write_bytes(b"\x00" * (14 * 1024 * 1024))
    wav_path.write_bytes(b"\x00" * (11 * 1024 * 1024))

    transcode_calls: list[int] = []

    def _stub_transcoder(src: Path, dst: Path, *, target_bytes: int) -> Path:
        assert src == video_path
        transcode_calls.append(target_bytes)
        dst.write_bytes(b"\x00" * (4 * 1024 * 1024))
        return dst

    plan = prepare_total_budget_media_proxy(
        [video_path, wav_path],
        transcoder=_stub_transcoder,
    )
    try:
        assert len(transcode_calls) == 1
        assert plan.proxied is True
        assert plan.original_total_bytes == 25 * 1024 * 1024
        assert plan.final_total_bytes == 15 * 1024 * 1024
        assert plan.final_total_bytes <= MAX_INLINE_MEDIA_BUDGET_BYTES
        assert plan.attachments[0] != video_path
        assert plan.attachments[1] == wav_path
        assert video_path.stat().st_size == 14 * 1024 * 1024
        proxy_file = plan.attachments[0]
        assert proxy_file.exists()
    finally:
        plan.cleanup()

    assert not proxy_file.exists()


def test_real_ffmpeg_720p_proxy_transcode_respects_budget_and_preserves_master(
    tmp_path: Path,
) -> None:
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    if ffmpeg is None or ffprobe is None:
        pytest.skip("ffmpeg/ffprobe not installed on PATH")

    master_video = tmp_path / "master_1080p.mp4"
    gen_cmd = [
        ffmpeg,
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=1080x1920:rate=24",
        "-t",
        "2",
        "-c:v",
        "libx264",
        "-b:v",
        "4500k",
        "-minrate",
        "4500k",
        "-maxrate",
        "4500k",
        "-bufsize",
        "9000k",
        str(master_video),
    ]
    gen = subprocess.run(gen_cmd, capture_output=True, text=True, check=False)
    assert gen.returncode == 0, gen.stderr

    ref_img = tmp_path / "cast_ref.jpg"
    ref_img.write_bytes(b"\xff\xd8\xff" + (b"\x00" * 300_000))

    master_size = master_video.stat().st_size
    budget_bytes = master_size + 100_000
    assert budget_bytes > 256 * 1024 + ref_img.stat().st_size + 256 * 1024

    with prepare_total_budget_media_proxy(
        [master_video, ref_img],
        budget_bytes=budget_bytes,
    ) as plan:
        assert plan.proxied is True
        assert plan.final_total_bytes <= budget_bytes
        assert master_video.stat().st_size == master_size

        probe = subprocess.run(
            [
                ffprobe,
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=height",
                "-of",
                "default=nw=1:nk=1",
                str(plan.attachments[0]),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        assert probe.returncode == 0, probe.stderr
        assert int(probe.stdout.strip()) <= 720


@pytest.mark.asyncio
async def test_mode_b_executor_runs_real_subprocess_spills_long_prompt_and_settles_zero_usd(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
    tmp_path: Path,
) -> None:
    _engine, sessionmaker = pg_db
    order = await _seed_order(sessionmaker, idem_key="ord-modeb-ok")

    stub = tmp_path / "agy_stub.py"
    stub.write_text(
        "\n".join(
            [
                "import pathlib, re, sys",
                "args = sys.argv[1:]",
                "prompt_idx = args.index('-p') + 1",
                "prompt_arg = args[prompt_idx]",
                "match = re.search(r'`([^`]+prompt\\.md)`', prompt_arg)",
                "assert match is not None, prompt_arg",
                "text = pathlib.Path(match.group(1)).read_text(encoding='utf-8')",
                "assert 'long-context-marker' in text",
                "print('noisy status line')",
                'print(\'```json\\n{"summary": "Clean Mode B draft", "tags": ["macro"]}\\n```\')',
            ]
        ),
        encoding="utf-8",
    )

    executor = HeadlessCliExecutor(
        sessionmaker,
        binary_overrides={"agy": [sys.executable, str(stub)]},
    )
    long_prompt = "long-context-marker " + ("detail " * 2500)
    res = await executor.run_structured(
        ModeBCallSpec(
            correlation_id="corr-modeb-ok",
            client_id="lumen-social",
            order_id=order.id,
            role_name="scriptwriter",
            provider="agy",
            model_id="gemini-4-neon-high",
            prompt=long_prompt,
            idempotency_key="ledger-modeb-ok",
        ),
        _ReviewPayload,
    )

    assert res.prompt_spilled_to_file is True
    assert res.output.summary == "Clean Mode B draft"
    assert res.output.tags == ["macro"]

    async with UnitOfWork(sessionmaker) as uow:
        row = await uow.cost_ledger.get(res.ledger_id)
        assert row is not None
        assert row.billing_mode == BillingMode.MODE_B_SUB.value
        assert row.cost_usd == Decimal("0.000000")
        assert row.reservation_state == ReservationState.SETTLED.value


@pytest.mark.asyncio
async def test_mode_b_inverted_fault_classifier_separates_infra_from_episode_defects(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
    tmp_path: Path,
) -> None:
    _engine, sessionmaker = pg_db
    order = await _seed_order(sessionmaker, idem_key="ord-modeb-faults")

    infra_stub = tmp_path / "infra_fail.py"
    infra_stub.write_text(
        "import sys\nsys.stderr.write('401 Unauthorized; DNS 11001 lookup failed')\nsys.exit(1)\n",
        encoding="utf-8",
    )
    drop_stub = tmp_path / "media_drop.py"
    drop_stub.write_text(
        'print(\'[video; omitted: unavailable] {"summary": "partial", "tags": []}\')\n',
        encoding="utf-8",
    )
    schema_stub = tmp_path / "bad_schema.py"
    schema_stub.write_text(
        'import json\nprint(json.dumps({"wrong_field": 123}))\n',
        encoding="utf-8",
    )
    ai_ban_stub = tmp_path / "ai_ban.py"
    ai_ban_stub.write_text(
        'import json\nprint(json.dumps({"summary": "Generated by Gemini", "tags": ["news"]}))\n',
        encoding="utf-8",
    )

    cases = [
        ("infra", infra_stub, False, FaultDomain.INFRA, False),
        ("drop", drop_stub, False, FaultDomain.INFRA, False),
        ("schema", schema_stub, False, FaultDomain.EPISODE, False),
        ("ai_ban", ai_ban_stub, True, FaultDomain.EPISODE, False),
    ]

    for tag, script_path, enforce_clean, expected_domain, expected_pause in cases:
        executor = HeadlessCliExecutor(
            sessionmaker,
            binary_overrides={"agy": [sys.executable, str(script_path)]},
        )
        idem = f"ledger-fault-{tag}"
        with pytest.raises(ModeBFaultError) as exc_info:
            await executor.run_structured(
                ModeBCallSpec(
                    correlation_id=f"corr-{tag}",
                    client_id="lumen-social",
                    order_id=order.id,
                    role_name="multimodal_judge",
                    provider="agy",
                    model_id="gemini-4-neon-high",
                    prompt="Evaluate output",
                    idempotency_key=idem,
                    enforce_clean_public_text=enforce_clean,
                ),
                _ReviewPayload,
            )

        assert exc_info.value.fault_domain == expected_domain
        assert exc_info.value.should_pause_gate is expected_pause

        async with UnitOfWork(sessionmaker) as uow:
            row = await uow.cost_ledger.get_by_idempotency_key(idem)
            assert row is not None
            assert row.reservation_state == ReservationState.VOIDED.value
            assert row.cost_usd == Decimal("0.000000")


@pytest.mark.asyncio
async def test_mode_b_quota_exit_21_auto_pauses_pg19_gate_and_router_fails_over_within_mode_b(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
    tmp_path: Path,
) -> None:
    _engine, sessionmaker = pg_db
    order = await _seed_order(sessionmaker, idem_key="ord-modeb-quota")

    quota_stub = tmp_path / "quota_fail.py"
    quota_stub.write_text(
        "import sys\nsys.stderr.write('quota exhausted on agy subscription')\nsys.exit(21)\n",
        encoding="utf-8",
    )

    executor = HeadlessCliExecutor(
        sessionmaker,
        binary_overrides={"agy": [sys.executable, str(quota_stub)]},
    )
    with pytest.raises(ModeBFaultError) as exc_info:
        await executor.run_structured(
            ModeBCallSpec(
                correlation_id="corr-quota",
                client_id="lumen-social",
                order_id=order.id,
                role_name="scriptwriter",
                provider="agy",
                model_id="gemini-4-neon-high",
                prompt="Write opening hook",
                idempotency_key="ledger-quota-21",
            ),
            _ReviewPayload,
        )

    assert exc_info.value.fault_domain == FaultDomain.INFRA
    assert exc_info.value.should_pause_gate is True
    assert exc_info.value.capability_gate_key == "agent:mode_b_sub:agy"

    route = await AgentRouter(sessionmaker=sessionmaker).resolve_live("scriptwriter")
    assert route.billing_mode == BillingMode.MODE_B_SUB
    assert route.provider == "claude"
    assert route.is_fallback is True

    bus = CommandBus(sessionmaker)
    costs = await bus.get_order_costs(order.id)
    assert Decimal(str(costs["total_usd"])) == Decimal("0")
    entries = costs["entries"]
    assert isinstance(entries, list) and len(entries) == 1
    assert entries[0]["reservation_state"] == ReservationState.VOIDED.value
