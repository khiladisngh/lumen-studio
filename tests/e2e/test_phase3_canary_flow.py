"""Phase 3 canary: one paid two-studio commission from Lumen Social through farm, QA and delivery.

Story: order -> human spend gate -> lumen-node renders through NIMBY/OFFLINE/AWAKE with a fenced
zombie completion -> 3-layer QA binds Deliverable@v1 -> signed webhook -> P0 cover-only rework ->
delta QA binds Deliverable@v2 -> second signed webhook, with the video blob untouched throughout.
"""

from __future__ import annotations

import asyncio
import json
import sys
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
from httpx import ASGITransport, AsyncClient
from lumen_int_social import LumenSocialIntegrationPlugin
from lumen_studio_faceless import FacelessExplainerStudioPlugin, HyperframesBlenderCompilerPlugin
from pydantic_ai import ModelMessage, ModelResponse, ToolCallPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from lumen_node.client import LeaseLostError, LumenNodeClient, run_cycle
from lumen_node.nimby import NimbyPolicy, NimbyWatcher
from lumen_node.sandbox import TaskSandbox
from lumen_studio.app.bus import CommandBus
from lumen_studio.domain.commands import MarkOrderDeliveredCmd, VerifiedActor
from lumen_studio.domain.orders import (
    DeliverableAssetRef,
    DeliverableSpec,
    compute_deliverable_digest,
)
from lumen_studio.domain.studio import StudioRevisionSpec
from lumen_studio.domain.types import (
    ActorKind,
    HumanGateScope,
    JudgeLayer,
    JudgeScope,
    OrderPriority,
    OrderStatus,
    StudioRole,
    TaskStatus,
    VerdictOutcome,
    WorkerStatus,
)
from lumen_studio.infra.agents import HeadlessCliExecutor
from lumen_studio.infra.agents.media_proxy import MAX_INLINE_MEDIA_BUDGET_BYTES
from lumen_studio.infra.auth.tokens import TokenService
from lumen_studio.infra.config import Settings
from lumen_studio.infra.db.models import JobRow, QaVerdictRow, TaskRow, WorkerRow
from lumen_studio.infra.judging import FunnelResult, JudgingRequest
from lumen_studio.surfaces.api.main import create_app

SIDECAR_URL = "http://lumen-social:8799"
SIGNING_SECRET = "canary-webhook-signing-secret-at-least-32-chars"
EXTERNAL_REF = "slot-2026-12-19-01"
GENERATOR_SLUG = "canary-explainer"
ASSEMBLER_SLUG = "canary-finishing"
ACTIVE_S = 0.0
IDLE_S = 3600.0
VIDEO_SCRIPT = (
    "import pathlib; pathlib.Path('out/video.mp4').write_bytes(b'canary-video-frame' * 4096)"
)
COVER_SCRIPT = (
    "import json, pathlib; "
    "task = json.loads(pathlib.Path('in/task.json').read_text()); "
    "pathlib.Path('out/cover.png').write_bytes(b'canary-cover-epoch-%d' % task['lease_epoch'])"
)
L3_PASS_SCRIPT = (
    "import json; "
    "print(json.dumps({'outcome': 'pass', 'defects': [], 'summary': 'Broadcast clean'}))"
)
MCP_HEADERS = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}


@dataclass
class HumanAtDesk:
    """NIMBY probe for Andromeda's owner: low idle time means they are using the machine."""

    idle_s: float = IDLE_S

    def idle_seconds(self) -> float:
        return self.idle_s

    def running_processes(self) -> frozenset[str]:
        return frozenset()


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _sidecar(captured: list[httpx.Request]) -> httpx.MockTransport:
    def handle(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        if request.method == "GET":
            return httpx.Response(
                200,
                json={
                    "external_ref": EXTERNAL_REF,
                    "topic": "Why index funds beat stock pickers",
                    "brief": {"lang": "en", "aspect_ratio": "9:16"},
                },
            )
        return httpx.Response(202, json={"accepted": True})

    return httpx.MockTransport(handle)


def _l2_pass_model() -> FunctionModel:
    async def _fn(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        _ = messages
        decision = {"outcome": "pass", "defects": [], "summary": "Clean triage"}
        return ModelResponse(
            parts=[ToolCallPart(tool_name=info.output_tools[0].name, args=decision)]
        )

    return FunctionModel(_fn, model_name="gpt-4o-mini")


async def _create_studios(api: AsyncClient, human: str) -> None:
    faceless = FacelessExplainerStudioPlugin()
    compiler = HyperframesBlenderCompilerPlugin()
    generator = faceless.default_revision_spec(GENERATOR_SLUG).model_copy(
        update={"studio_role": StudioRole.GENERATOR, "produces_products": ["explainer_cut"]}
    )
    assembler = StudioRevisionSpec(
        studio_slug=ASSEMBLER_SLUG,
        rev_num=1,
        studio_role=StudioRole.ASSEMBLER,
        consumes_products=["explainer_cut"],
        produces_products=["final_package"],
        config_json={"compiler_plugin": compiler.manifest.plugin_id},
    )
    for spec, engine in (
        (generator, faceless.manifest.plugin_id),
        (assembler, compiler.manifest.plugin_id),
    ):
        res = await api.post(
            "/api/v1/studios",
            headers=_bearer(human),
            json={
                "slug": spec.studio_slug,
                "display_name": spec.studio_slug.replace("-", " ").title(),
                "engine_plugin": engine,
                "studio_role": spec.studio_role.value,
                "initial_revision": spec.model_dump(mode="json"),
            },
        )
        assert res.status_code == 201, res.text


async def _submit_paid_order(
    api: AsyncClient, agent: str, social: LumenSocialIntegrationPlugin
) -> UUID:
    context = await social.resolve_context(EXTERNAL_REF)
    res = await api.post(
        "/api/v1/orders",
        headers=_bearer(agent),
        json={
            "idempotency_key": f"canary:{EXTERNAL_REF}",
            "client_id": social.manifest.plugin_id,
            "external_ref": EXTERNAL_REF,
            "client_inputs": ["brief"],
            "context_snapshot": dict(context),
            "requires_paid_spend": True,
            "max_usd": "0.50",
            "steps": [
                {
                    "step_key": "explainer",
                    "studio_slug": GENERATOR_SLUG,
                    "required_capabilities": ["cpu"],
                    "slot_cost": {"cpu": 1},
                },
                {
                    "step_key": "finishing",
                    "studio_slug": ASSEMBLER_SLUG,
                    "depends_on": ["explainer"],
                    "required_capabilities": ["cpu"],
                    "slot_cost": {"cpu": 1},
                },
            ],
        },
    )
    assert res.status_code == 201, res.text
    assert res.json()["status"] == OrderStatus.WAITING_SPEND_APPROVAL.value
    return UUID(res.json()["id"])


async def _assert_gate_wall(
    api: AsyncClient, order_id: UUID, *, human: str, agent: str, worker: str
) -> None:
    approve_url = f"/api/v1/orders/{order_id}/approve-spend"
    for token in (agent, worker):
        denied = await api.post(approve_url, headers=_bearer(token), json={"approved": True})
        assert denied.status_code == 403, denied.text
    for token, can_see_gate in ((agent, False), (worker, False), (human, True)):
        listed = await api.post(
            "/mcp/",
            headers={**_bearer(token), **MCP_HEADERS},
            json={"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}},
        )
        assert listed.status_code == 200, listed.text
        names = {tool["name"] for tool in listed.json()["result"]["tools"]}
        assert ("approve_spend" in names) is can_see_gate
    approved = await api.post(
        approve_url, headers=_bearer(human), json={"approved": True, "note": "Canary spend"}
    )
    assert approved.status_code == 200, approved.text
    assert approved.json()["status"] == OrderStatus.QUEUED.value


async def _tasks(
    sessionmaker: async_sessionmaker[AsyncSession], order_id: UUID
) -> dict[str, TaskRow]:
    async with sessionmaker() as session:
        rows = (
            await session.execute(
                select(TaskRow)
                .join(JobRow, TaskRow.job_id == JobRow.id)
                .where(JobRow.order_id == order_id)
            )
        ).scalars()
        return {row.step_key: row for row in rows}


async def _worker_status(
    sessionmaker: async_sessionmaker[AsyncSession], worker_id: UUID | None
) -> str:
    assert worker_id is not None
    async with sessionmaker() as session:
        row = await session.get(WorkerRow, worker_id)
    assert row is not None
    return row.status


async def _order_status(api: AsyncClient, agent: str, order_id: UUID) -> str:
    res = await api.get(f"/api/v1/orders/{order_id}", headers=_bearer(agent))
    assert res.status_code == 200, res.text
    return str(res.json()["status"])


async def _stage_attachment(node: LumenNodeClient, ref: dict[str, str], path: Path) -> bytes:
    """Fetch a CAS blob (digest-verified) into a local file the QA funnel can attach."""
    data = await node.download_blob(ref["sha256"])
    await asyncio.to_thread(path.write_bytes, data)
    return data


async def _judge_and_assert_pass(
    bus: CommandBus,
    sessionmaker: async_sessionmaker[AsyncSession],
    order_id: UUID,
    *,
    deliverable: DeliverableSpec,
    prev: DeliverableSpec | None,
    attachments: list[Path],
    expected_scope: JudgeScope,
    prefix: str,
) -> FunnelResult:
    agent = VerifiedActor(actor_id="showrunner", actor_kind=ActorKind.AGENT)
    result = await bus.evaluate_order_qa(
        agent,
        JudgingRequest(
            order_id=order_id,
            client_id="lumen-social",
            correlation_id=prefix,
            deliverable=deliverable,
            prev_deliverable=prev,
            attachments=attachments,
            idempotency_prefix=prefix,
        ),
        mode_b=HeadlessCliExecutor(
            sessionmaker, binary_overrides={"agy": [sys.executable, "-c", L3_PASS_SCRIPT]}
        ),
        l2_model_override=_l2_pass_model(),
    )
    attached_bytes = sum(path.stat().st_size for path in attachments)
    assert result.short_circuited_at is None
    assert result.rework_triggered is False
    assert len(result.persisted_verdict_ids) == 3
    assert result.final_verdict.layer == JudgeLayer.L3_MULTIMODAL
    assert result.final_verdict.outcome == VerdictOutcome.PASS
    assert result.final_verdict.scope == expected_scope
    assert result.final_verdict.proxy_total_bytes == attached_bytes
    assert attached_bytes <= MAX_INLINE_MEDIA_BUDGET_BYTES

    async with sessionmaker() as session:
        row = await session.get(QaVerdictRow, result.final_verdict_id)
    assert row is not None
    assert row.verdict == VerdictOutcome.PASS.value
    assert row.package_digest_sha256 == compute_deliverable_digest(deliverable)
    return result


async def _deliver(
    api: AsyncClient,
    agent: str,
    social: LumenSocialIntegrationPlugin,
    order_id: UUID,
    deliverable: DeliverableSpec,
    verdict_id: UUID,
) -> int:
    costs = await api.get(f"/api/v1/orders/{order_id}/costs", headers=_bearer(agent))
    assert costs.status_code == 200, costs.text
    receipt = costs.json()
    cmd = MarkOrderDeliveredCmd(
        order_id=order_id,
        title=deliverable.title,
        caption=deliverable.caption,
        assets=deliverable.assets,
        qa_verdict_id=verdict_id,
        cost_receipt=receipt,
    )
    res = await api.post(
        f"/api/v1/orders/{order_id}/deliver",
        headers=_bearer(agent),
        json=cmd.model_dump(mode="json"),
    )
    assert res.status_code == 200, res.text
    assert res.json()["content_digest_sha256"] == compute_deliverable_digest(deliverable)
    await social.deliver_to_target(EXTERNAL_REF, deliverable, cost_receipt=receipt)
    return int(res.json()["version_num"])


@pytest.mark.asyncio
async def test_phase3_canary_commission_to_signed_cover_only_redelivery(
    pg_db: tuple[AsyncEngine, async_sessionmaker[AsyncSession]],
    pg_settings: Settings,
    tmp_path: Path,
) -> None:
    _engine, sessionmaker = pg_db
    settings = pg_settings.model_copy(update={"blob_root": tmp_path / "cas"})
    app = create_app(settings)
    bus = CommandBus(sessionmaker)
    tokens = TokenService(settings.jwt_secret.get_secret_value())
    human = tokens.issue_human_token(
        "gishant", scopes=["studios:write", "orders:read", HumanGateScope.APPROVE_SPEND.value]
    )
    agent = tokens.issue_agent_token("showrunner", scopes=["studios:read", "orders:write"])
    worker = tokens.issue_worker_token("andromeda")
    sidecar_requests: list[httpx.Request] = []
    social = LumenSocialIntegrationPlugin(
        sidecar_url=SIDECAR_URL,
        signing_secret=SIGNING_SECRET,
        transport=_sidecar(sidecar_requests),
    )
    desk = HumanAtDesk()
    watcher = NimbyWatcher(desk, NimbyPolicy(idle_threshold_s=300.0))
    sandbox = TaskSandbox(timeout_s=60)
    commands = {
        f"studio:{GENERATOR_SLUG}": [sys.executable, "-c", VIDEO_SCRIPT],
        f"studio:{ASSEMBLER_SLUG}": [sys.executable, "-c", COVER_SCRIPT],
    }

    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as api,
        LumenNodeClient("http://test", worker, transport=ASGITransport(app=app)) as node,
    ):

        async def cycle() -> tuple[WorkerStatus, UUID | None, str | None]:
            result = await run_cycle(node, commands=commands, sandbox=sandbox, watcher=watcher)
            return result.status, result.task_id, result.outcome

        # 1. Composite generator -> assembler commission from Lumen Social.
        await _create_studios(api, human)
        await node.register(
            name="andromeda", os_platform="win32", capabilities=["cpu"], slots_total={"cpu": 2}
        )
        order_id = await _submit_paid_order(api, agent, social)
        assert await node.claim() is None, "paid work must not reach the farm before approval"

        # 2. Server-side human gate wall.
        await _assert_gate_wall(api, order_id, human=human, agent=agent, worker=worker)

        # 3. lumen-node: AWAKE renders upstream, then NIMBY_LOCKED -> OFFLINE -> AWAKE.
        tasks = await _tasks(sessionmaker, order_id)
        status, task_id, outcome = await cycle()
        assert (status, task_id, outcome) == (
            WorkerStatus.AWAKE,
            tasks["explainer"].id,
            TaskStatus.SUCCEEDED.value,
        )
        tasks = await _tasks(sessionmaker, order_id)
        video_ref = tasks["explainer"].output_refs["blobs"]["video.mp4"]
        assert video_ref["mime"] == "video/mp4"
        assert tasks["finishing"].status == TaskStatus.QUEUED.value

        desk.idle_s = ACTIVE_S
        assert await cycle() == (WorkerStatus.NIMBY_LOCKED, None, None)
        assert await _worker_status(sessionmaker, node.worker_id) == WorkerStatus.NIMBY_LOCKED.value
        assert (await _tasks(sessionmaker, order_id))["finishing"].status == TaskStatus.QUEUED.value

        reap = await bus.farm.reap_stale_leases_and_park_offline(
            now=datetime.now(UTC) + timedelta(minutes=5), heartbeat_timeout_s=30
        )
        assert (reap.offline_workers, reap.parked_tasks) == (1, 1)
        assert await _worker_status(sessionmaker, node.worker_id) == WorkerStatus.OFFLINE.value
        parked = (await _tasks(sessionmaker, order_id))["finishing"]
        assert parked.status == TaskStatus.WAITING_FOR_CAPABILITY.value
        assert await _order_status(api, agent, order_id) == OrderStatus.QUEUED.value

        desk.idle_s = IDLE_S
        await node.heartbeat(watcher.poll(task_in_flight=False))
        assert await _worker_status(sessionmaker, node.worker_id) == WorkerStatus.AWAKE.value
        assert (await _tasks(sessionmaker, order_id))["finishing"].status == TaskStatus.QUEUED.value

        # The node's first downstream lease expires and is re-leased (zombie scenario).
        stale = await node.claim(lease_ttl_s=0)
        assert stale is not None and stale.id == parked.id and stale.lease_epoch == 1
        await asyncio.sleep(0.05)
        requeue = await bus.farm.reap_stale_leases_and_park_offline(
            now=datetime.now(UTC), heartbeat_timeout_s=3600
        )
        assert requeue.requeued_tasks == 1
        assert await cycle() == (WorkerStatus.AWAKE, parked.id, TaskStatus.SUCCEEDED.value)
        with pytest.raises(LeaseLostError):
            await node.complete(stale, succeeded=True, output_refs={"rogue": "overwrite"})
        tasks = await _tasks(sessionmaker, order_id)
        assert tasks["finishing"].lease_epoch == 2
        cover_v1_ref = tasks["finishing"].output_refs["blobs"]["cover.png"]
        assert "rogue" not in tasks["finishing"].output_refs

        # 4. 3-layer QA binds Deliverable@v1, then the signed order.delivered webhook.
        video_path, cover_v1_path = tmp_path / "video.mp4", tmp_path / "cover_v1.png"
        video_bytes = await _stage_attachment(node, video_ref, video_path)
        await _stage_attachment(node, cover_v1_ref, cover_v1_path)
        video_asset = DeliverableAssetRef(
            slot_role="video_9x16", asset_version_id=uuid4(), sha256=video_ref["sha256"]
        )
        v1 = DeliverableSpec(
            title="Why Index Funds Beat Stock Pickers",
            caption="Thirty years of fund returns, primary sources linked.",
            assets=[
                video_asset,
                DeliverableAssetRef(
                    slot_role="cover_9x16", asset_version_id=uuid4(), sha256=cover_v1_ref["sha256"]
                ),
            ],
        )
        qa_v1 = await _judge_and_assert_pass(
            bus,
            sessionmaker,
            order_id,
            deliverable=v1,
            prev=None,
            attachments=[video_path, cover_v1_path],
            expected_scope=JudgeScope.FULL,
            prefix="canary-qa-v1",
        )
        assert await _deliver(api, agent, social, order_id, v1, qa_v1.final_verdict_id) == 1
        assert await _order_status(api, agent, order_id) == OrderStatus.DELIVERED.value

        # 5. P0 cover-only rework leaves the upstream video byte-for-byte untouched.
        rework = await api.post(
            f"/api/v1/orders/{order_id}/rework",
            headers=_bearer(agent),
            json={
                "target_step_key": "finishing",
                "note": "Cover headline crosses the 9:16 safe zone",
                "idempotency_key": "canary-rework-cover",
            },
        )
        assert rework.status_code == 200, rework.text
        assert rework.json()["rewound_task_ids"] == [str(parked.id)]
        tasks = await _tasks(sessionmaker, order_id)
        assert tasks["finishing"].priority == int(OrderPriority.P0)
        assert tasks["finishing"].status == TaskStatus.QUEUED.value
        assert tasks["explainer"].status == TaskStatus.SUCCEEDED.value
        assert await _order_status(api, agent, order_id) == OrderStatus.REWORKING.value

        assert await cycle() == (WorkerStatus.AWAKE, parked.id, TaskStatus.SUCCEEDED.value)
        tasks = await _tasks(sessionmaker, order_id)
        cover_v2_ref = tasks["finishing"].output_refs["blobs"]["cover.png"]
        assert cover_v2_ref["sha256"] != cover_v1_ref["sha256"]
        assert tasks["explainer"].output_refs["blobs"]["video.mp4"] == video_ref
        assert await node.download_blob(video_ref["sha256"]) == video_bytes

        cover_v2_path = tmp_path / "cover_v2.png"
        await _stage_attachment(node, cover_v2_ref, cover_v2_path)
        v2 = DeliverableSpec(
            title=v1.title,
            caption=v1.caption,
            assets=[
                video_asset,
                DeliverableAssetRef(
                    slot_role="cover_9x16", asset_version_id=uuid4(), sha256=cover_v2_ref["sha256"]
                ),
            ],
        )
        qa_v2 = await _judge_and_assert_pass(
            bus,
            sessionmaker,
            order_id,
            deliverable=v2,
            prev=v1,
            attachments=[video_path, cover_v2_path],
            expected_scope=JudgeScope.COVER_ONLY,
            prefix="canary-qa-v2",
        )
        assert await _deliver(api, agent, social, order_id, v2, qa_v2.final_verdict_id) == 2
        assert await _order_status(api, agent, order_id) == OrderStatus.DELIVERED.value

    hooks = [request for request in sidecar_requests if request.method == "POST"]
    digests = [compute_deliverable_digest(v1), compute_deliverable_digest(v2)]
    assert [hook.headers["Idempotency-Key"] for hook in hooks] == [
        f"order.delivered:{EXTERNAL_REF}:{digest}" for digest in digests
    ]
    for hook, digest in zip(hooks, digests, strict=True):
        assert hook.headers["X-Lumen-Event"] == "order.delivered"
        signature = hook.headers["X-Lumen-Signature-256"]
        assert social.verify_signature(hook.content, signature, SIGNING_SECRET) is True
        assert social.verify_signature(hook.content + b" ", signature, SIGNING_SECRET) is False
        payload = json.loads(hook.content)["payload"]
        assert payload["external_ref"] == EXTERNAL_REF
        assert payload["content_digest_sha256"] == digest
        assert payload["cost_receipt"]["entries"], "delivery must carry the order's cost receipt"
        video_slots = [
            a for a in payload["deliverable"]["assets"] if a["slot_role"] == "video_9x16"
        ]
        assert video_slots == [video_asset.model_dump(mode="json")]
