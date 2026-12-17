from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from decimal import Decimal
from pathlib import Path
from typing import TYPE_CHECKING
from uuid import UUID, uuid4

from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from lumen_studio.domain.agents import DefectItem, GateVerdict
from lumen_studio.domain.orders import (
    DeliverableSpec,
    compute_deliverable_digest,
    compute_delta_qa_scope,
)
from lumen_studio.domain.types import (
    BillingBoundaryError,
    FaultDomain,
    GateRejectedError,
    JudgeLayer,
    JudgeScope,
    VerdictOutcome,
    assert_clean_public_text,
)
from lumen_studio.infra.agents import (
    AgentRouter,
    HeadlessCliExecutor,
    ModeAExecutor,
    ModeBCallSpec,
    ModeBFaultError,
    RoutePausedError,
)
from lumen_studio.infra.db.models import QaVerdictRow
from lumen_studio.infra.db.repositories import UnitOfWork

if TYPE_CHECKING:
    from pydantic_ai.models import Model

ReworkCallback = Callable[[UUID, str, str, str], Awaitable[list[UUID]]]

_DECISION_OUTCOMES = frozenset(
    {
        VerdictOutcome.PASS,
        VerdictOutcome.SURGICAL_REWORK,
        VerdictOutcome.REROLL,
    }
)


class JudgeModelDecision(BaseModel):
    """Structured QA decision schema emitted by Layer 2 and Layer 3 model evaluators."""

    model_config = ConfigDict(frozen=True)

    outcome: VerdictOutcome
    defects: list[DefectItem] = Field(default_factory=list)
    summary: str = ""

    @field_validator("outcome")
    @classmethod
    def _validate_outcome(cls, value: VerdictOutcome) -> VerdictOutcome:
        if value not in _DECISION_OUTCOMES:
            raise ValueError(
                f"Judge model outcome must be pass/surgical_rework/reroll, got {value}"
            )
        return value


class JudgingRequest(BaseModel):
    """Input payload for independent 3-Layer deliverable auditing."""

    model_config = ConfigDict(frozen=True)

    order_id: UUID
    client_id: str = Field(min_length=1)
    correlation_id: str = Field(min_length=1)
    deliverable: DeliverableSpec
    prev_deliverable: DeliverableSpec | None = None
    scope_override: JudgeScope | None = None
    attachments: list[Path] = Field(default_factory=list)
    prompt_venue: str | None = None
    set_plate_venue: str | None = None
    default_copy_step: str = "script"
    default_visual_step: str = "render"
    rework_hop: int = Field(default=0, ge=0)
    max_rework_hops: int = Field(default=2, ge=0)
    auto_trigger_rework: bool = True
    idempotency_prefix: str = Field(min_length=1)
    l2_prompt: str = "Triage deliverable for policy, clarity, and localized defects."
    l3_prompt: str = "Audit final deliverable media and references thoroughly."


@dataclass(frozen=True)
class FunnelResult:
    """Outcome summary across all executed funnel layers."""

    final_verdict_id: UUID
    final_verdict: GateVerdict
    persisted_verdict_ids: list[UUID]
    rework_triggered: bool
    rewound_task_ids: list[UUID]
    short_circuited_at: JudgeLayer | None


def run_layer1_deterministic(
    req: JudgingRequest,
    *,
    digest: str,
    scope: JudgeScope,
) -> GateVerdict:
    """Execute zero-token deterministic checks (attribution ban, venue lock, files)."""
    defects: list[DefectItem] = []

    for field_name, text_val in (
        ("title", req.deliverable.title),
        ("caption", req.deliverable.caption),
    ):
        try:
            assert_clean_public_text(text_val, field=field_name)
        except GateRejectedError as exc:
            defects.append(
                DefectItem(
                    where="metadata",
                    what=str(exc),
                    fix="Remove disallowed AI/tool attribution from public metadata",
                    route_to=req.default_copy_step,
                )
            )

    if req.prompt_venue and req.set_plate_venue:
        p_venue = req.prompt_venue.strip().lower()
        s_venue = req.set_plate_venue.strip().lower()
        if p_venue != s_venue:
            defects.append(
                DefectItem(
                    where="venue_lock",
                    what=(
                        f"Venue mismatch: prompt={req.prompt_venue!r} vs "
                        f"set={req.set_plate_venue!r}"
                    ),
                    fix="Align set plate venue with prompt venue",
                    route_to=req.default_visual_step,
                )
            )

    for att in req.attachments:
        if not att.is_file() or att.stat().st_size == 0:
            defects.append(
                DefectItem(
                    where=att.name,
                    what="Missing or empty media attachment",
                    fix="Regenerate non-empty media artifact",
                    route_to=req.default_visual_step,
                )
            )

    if not defects:
        return GateVerdict(
            layer=JudgeLayer.L1_DETERMINISTIC,
            scope=scope,
            outcome=VerdictOutcome.PASS,
            package_digest_sha256=digest,
            defects=[],
        )

    requires_reroll = any(
        d.where == "venue_lock" or "missing" in d.what.lower() or "empty" in d.what.lower()
        for d in defects
    )
    return GateVerdict(
        layer=JudgeLayer.L1_DETERMINISTIC,
        scope=scope,
        outcome=VerdictOutcome.REROLL if requires_reroll else VerdictOutcome.SURGICAL_REWORK,
        package_digest_sha256=digest,
        defects=defects,
    )


class JudgingFunnel:
    """Independent 3-layer QA funnel (L1 deterministic -> L2 Mode A -> L3 Mode B)."""

    def __init__(
        self,
        sessionmaker: async_sessionmaker[AsyncSession],
        *,
        router: AgentRouter | None = None,
        mode_a: ModeAExecutor | None = None,
        mode_b: HeadlessCliExecutor | None = None,
        rework_handler: ReworkCallback | None = None,
    ) -> None:
        self._sessionmaker = sessionmaker
        self._router = router or AgentRouter(sessionmaker=sessionmaker)
        self._mode_a = mode_a or ModeAExecutor(sessionmaker)
        self._mode_b = mode_b or HeadlessCliExecutor(sessionmaker)
        self._rework_handler = rework_handler

    async def _persist_verdict(
        self,
        *,
        order_id: UUID,
        verdict: GateVerdict,
        model_preset: str | None,
    ) -> UUID:
        row_id = uuid4()
        async with UnitOfWork(self._sessionmaker) as uow:
            uow.session.add(
                QaVerdictRow(
                    id=row_id,
                    order_id=order_id,
                    package_digest_sha256=verdict.package_digest_sha256,
                    layer=verdict.layer.value,
                    scope=verdict.scope.value,
                    verdict=verdict.outcome.value,
                    defects_json=[d.model_dump() for d in verdict.defects],
                    model_preset=model_preset,
                    cost_usd=verdict.cost_usd,
                    proxy_total_bytes=verdict.proxy_total_bytes,
                )
            )
            await uow.commit()
        return row_id

    @staticmethod
    def _normalize_decision(
        *,
        layer: JudgeLayer,
        scope: JudgeScope,
        digest: str,
        decision: JudgeModelDecision,
        cost_usd: Decimal = Decimal("0"),
        proxy_total_bytes: int = 0,
    ) -> GateVerdict:
        outcome = decision.outcome
        if decision.defects and outcome == VerdictOutcome.PASS:
            outcome = VerdictOutcome.SURGICAL_REWORK
        return GateVerdict(
            layer=layer,
            scope=scope,
            outcome=outcome,
            package_digest_sha256=digest,
            defects=decision.defects,
            proxy_total_bytes=proxy_total_bytes,
            cost_usd=cost_usd,
        )

    async def _maybe_trigger_rework(
        self,
        req: JudgingRequest,
        verdict: GateVerdict,
    ) -> tuple[bool, list[UUID]]:
        if (
            not req.auto_trigger_rework
            or self._rework_handler is None
            or verdict.outcome not in {VerdictOutcome.SURGICAL_REWORK, VerdictOutcome.REROLL}
            or not verdict.defects
            or req.rework_hop >= req.max_rework_hops
        ):
            return False, []

        primary = verdict.defects[0]
        note = f"[{verdict.layer.value}] {primary.where}: {primary.what} -> {primary.fix}"
        rewound = await self._rework_handler(
            req.order_id,
            primary.route_to,
            note,
            f"{req.idempotency_prefix}:rework:{verdict.layer.value}",
        )
        return True, rewound

    async def _finish(
        self,
        req: JudgingRequest,
        *,
        verdict_id: UUID,
        verdict: GateVerdict,
        persisted_ids: list[UUID],
        short_circuited_at: JudgeLayer | None,
    ) -> FunnelResult:
        triggered, rewound = await self._maybe_trigger_rework(req, verdict)
        return FunnelResult(
            final_verdict_id=verdict_id,
            final_verdict=verdict,
            persisted_verdict_ids=persisted_ids,
            rework_triggered=triggered,
            rewound_task_ids=rewound,
            short_circuited_at=short_circuited_at,
        )

    async def evaluate(
        self,
        req: JudgingRequest,
        *,
        l2_model_override: Model | str | None = None,
    ) -> FunnelResult:
        digest = compute_deliverable_digest(req.deliverable)
        scope = req.scope_override or compute_delta_qa_scope(
            req.prev_deliverable,
            req.deliverable,
        )
        persisted_ids: list[UUID] = []

        # Layer 1: Deterministic (0 tokens)
        l1_verdict = run_layer1_deterministic(req, digest=digest, scope=scope)
        l1_id = await self._persist_verdict(
            order_id=req.order_id,
            verdict=l1_verdict,
            model_preset=None,
        )
        persisted_ids.append(l1_id)
        if l1_verdict.outcome != VerdictOutcome.PASS:
            return await self._finish(
                req,
                verdict_id=l1_id,
                verdict=l1_verdict,
                persisted_ids=persisted_ids,
                short_circuited_at=JudgeLayer.L1_DETERMINISTIC,
            )

        # Layer 2: Fast Mode A triage
        try:
            l2_context = (
                f"{req.l2_prompt}\n"
                f"Scope: {scope.value}\n"
                f"Title: {req.deliverable.title}\n"
                f"Caption: {req.deliverable.caption}\n"
                f"Assets: {len(req.deliverable.assets)}"
            )
            l2_res = await self._router.execute_mode_a(
                self._mode_a,
                role_name="triage_judge",
                output_type=JudgeModelDecision,
                correlation_id=req.correlation_id,
                client_id=req.client_id,
                order_id=req.order_id,
                prompt=l2_context,
                idempotency_key=f"{req.idempotency_prefix}:l2",
                model_override=l2_model_override,
            )
        except Exception as exc:  # noqa: BLE001
            l2_infra = GateVerdict(
                layer=JudgeLayer.L2_TRIAGE,
                scope=scope,
                outcome=VerdictOutcome.INFRA_FAULT,
                package_digest_sha256=digest,
                defects=[],
            )
            l2_id = await self._persist_verdict(
                order_id=req.order_id,
                verdict=l2_infra,
                model_preset=None,
            )
            persisted_ids.append(l2_id)
            _ = exc
            return FunnelResult(
                final_verdict_id=l2_id,
                final_verdict=l2_infra,
                persisted_verdict_ids=persisted_ids,
                rework_triggered=False,
                rewound_task_ids=[],
                short_circuited_at=JudgeLayer.L2_TRIAGE,
            )

        l2_verdict = self._normalize_decision(
            layer=JudgeLayer.L2_TRIAGE,
            scope=scope,
            digest=digest,
            decision=l2_res.output,
            cost_usd=l2_res.cost_usd,
        )
        l2_id = await self._persist_verdict(
            order_id=req.order_id,
            verdict=l2_verdict,
            model_preset=l2_res.model_preset,
        )
        persisted_ids.append(l2_id)
        if l2_verdict.outcome != VerdictOutcome.PASS:
            return await self._finish(
                req,
                verdict_id=l2_id,
                verdict=l2_verdict,
                persisted_ids=persisted_ids,
                short_circuited_at=JudgeLayer.L2_TRIAGE,
            )

        # Layer 3: Flagship Mode B multimodal audit with <=16 MiB total proxy
        try:
            route = await self._router.resolve_live("multimodal_judge")
            l3_context = (
                f"{req.l3_prompt}\n"
                f"Scope: {scope.value}\n"
                f"Digest: {digest}\n"
                f"Title: {req.deliverable.title}"
            )
            l3_res = await self._mode_b.run_structured(
                ModeBCallSpec(
                    correlation_id=req.correlation_id,
                    client_id=req.client_id,
                    order_id=req.order_id,
                    role_name="multimodal_judge",
                    provider=route.provider,
                    model_id=route.model_id,
                    prompt=l3_context,
                    idempotency_key=f"{req.idempotency_prefix}:l3",
                    attachments=req.attachments,
                    enforce_clean_public_text=True,
                    resolved_model_is_fallback=route.is_fallback,
                ),
                JudgeModelDecision,
            )
        except (ModeBFaultError, RoutePausedError, BillingBoundaryError) as exc:
            if isinstance(exc, ModeBFaultError) and exc.fault_domain == FaultDomain.EPISODE:
                l3_verdict = GateVerdict(
                    layer=JudgeLayer.L3_MULTIMODAL,
                    scope=scope,
                    outcome=VerdictOutcome.REROLL,
                    package_digest_sha256=digest,
                    defects=[
                        DefectItem(
                            where="multimodal_judge",
                            what=exc.detail,
                            fix="Fix multimodal schema or output defect",
                            route_to=req.default_visual_step,
                        )
                    ],
                )
                l3_id = await self._persist_verdict(
                    order_id=req.order_id,
                    verdict=l3_verdict,
                    model_preset=None,
                )
                persisted_ids.append(l3_id)
                return await self._finish(
                    req,
                    verdict_id=l3_id,
                    verdict=l3_verdict,
                    persisted_ids=persisted_ids,
                    short_circuited_at=JudgeLayer.L3_MULTIMODAL,
                )

            l3_infra = GateVerdict(
                layer=JudgeLayer.L3_MULTIMODAL,
                scope=scope,
                outcome=VerdictOutcome.INFRA_FAULT,
                package_digest_sha256=digest,
                defects=[],
            )
            l3_id = await self._persist_verdict(
                order_id=req.order_id,
                verdict=l3_infra,
                model_preset=None,
            )
            persisted_ids.append(l3_id)
            return FunnelResult(
                final_verdict_id=l3_id,
                final_verdict=l3_infra,
                persisted_verdict_ids=persisted_ids,
                rework_triggered=False,
                rewound_task_ids=[],
                short_circuited_at=JudgeLayer.L3_MULTIMODAL,
            )

        l3_verdict = self._normalize_decision(
            layer=JudgeLayer.L3_MULTIMODAL,
            scope=scope,
            digest=digest,
            decision=l3_res.output,
            cost_usd=Decimal("0.000000"),
            proxy_total_bytes=l3_res.proxy_total_bytes,
        )
        l3_id = await self._persist_verdict(
            order_id=req.order_id,
            verdict=l3_verdict,
            model_preset=l3_res.model_preset,
        )
        persisted_ids.append(l3_id)
        if l3_verdict.outcome != VerdictOutcome.PASS:
            return await self._finish(
                req,
                verdict_id=l3_id,
                verdict=l3_verdict,
                persisted_ids=persisted_ids,
                short_circuited_at=JudgeLayer.L3_MULTIMODAL,
            )

        return FunnelResult(
            final_verdict_id=l3_id,
            final_verdict=l3_verdict,
            persisted_verdict_ids=persisted_ids,
            rework_triggered=False,
            rewound_task_ids=[],
            short_circuited_at=None,
        )
