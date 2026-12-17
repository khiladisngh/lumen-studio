from __future__ import annotations

from collections.abc import Mapping
from datetime import UTC, datetime
from decimal import Decimal
from typing import TYPE_CHECKING
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from lumen_studio.domain.agents import (
    EffortLevel,
    ModelRoleSpec,
    assert_billing_boundary,
    parse_model_preset,
)
from lumen_studio.domain.types import (
    BillingBoundaryError,
    BillingMode,
    DomainError,
    require_strict_bool,
)
from lumen_studio.infra.agents.mode_a import ModeACallSpec, ModeAExecutor, ModeAResult
from lumen_studio.infra.db.models import ResourceGateRow

if TYPE_CHECKING:
    from pydantic_ai.models import Model
    from pydantic_ai.usage import RunUsage


class RoutePausedError(DomainError):
    """Raised when every permitted route for a role is blocked by active resource gates."""

    def __init__(self, role_name: str, blocked_gates: tuple[str, ...]) -> None:
        self.role_name = role_name
        self.blocked_gates = blocked_gates
        gates_text = ", ".join(blocked_gates) if blocked_gates else "none"
        super().__init__(
            f"All permitted candidates for role {role_name!r} are paused/unavailable "
            f"(gates: {gates_text})"
        )


def capability_gate_for(billing_mode: BillingMode, provider: str) -> str:
    """Return canonical PG19 resource_gates key for a billing mode + provider."""
    return f"agent:{billing_mode.value}:{provider.strip().lower()}"


class RoleRoutePolicy(BaseModel):
    """Per-role primary preset, fallback chain, and Mode B -> Mode A billing policy."""

    model_config = ConfigDict(frozen=True)

    role_name: str = Field(min_length=1)
    primary_preset: str = Field(min_length=1)
    fallback_presets: list[str] = Field(default_factory=list)
    allow_cross_mode_fallback: bool = False
    max_usd: Decimal | None = Field(default=None, gt=Decimal("0"))

    @field_validator("allow_cross_mode_fallback", mode="before")
    @classmethod
    def _strict_cross_mode(cls, value: object) -> bool:
        return require_strict_bool(value, field="allow_cross_mode_fallback")

    @model_validator(mode="after")
    def _validate_presets(self) -> RoleRoutePolicy:
        parse_model_preset(self.primary_preset)
        for fallback in self.fallback_presets:
            parse_model_preset(fallback)
        return self

    def to_model_role_spec(self) -> ModelRoleSpec:
        mode, provider, model_id, effort = parse_model_preset(self.primary_preset)
        return ModelRoleSpec(
            role_name=self.role_name,
            primary_mode=mode,
            provider=provider,
            model_id=model_id,
            effort=effort,
            allow_cross_mode_fallback=self.allow_cross_mode_fallback,
            max_usd=self.max_usd,
        )


class ResolvedRoute(BaseModel):
    """Concrete selected model route with billing and gate metadata."""

    model_config = ConfigDict(frozen=True)

    role_name: str
    preset: str
    billing_mode: BillingMode
    provider: str
    model_id: str
    effort: EffortLevel
    is_fallback: bool
    fallback_index: int
    max_usd: Decimal | None
    capability_gate_key: str


DEFAULT_ROLE_POLICIES: dict[str, RoleRoutePolicy] = {
    "research": RoleRoutePolicy(
        role_name="research",
        primary_preset="mode_a_api:openrouter/deepseek/deepseek-chat:medium",
        fallback_presets=["mode_a_api:openai/gpt-4o-mini:medium"],
        allow_cross_mode_fallback=False,
        max_usd=Decimal("0.25"),
    ),
    "triage_judge": RoleRoutePolicy(
        role_name="triage_judge",
        primary_preset="mode_a_api:openrouter/deepseek/deepseek-reasoner:high",
        fallback_presets=["mode_a_api:openai/gpt-4o-mini:high"],
        allow_cross_mode_fallback=False,
        max_usd=Decimal("0.15"),
    ),
    "scriptwriter": RoleRoutePolicy(
        role_name="scriptwriter",
        primary_preset="mode_b_sub:agy/gemini-4-neon-high:high",
        fallback_presets=[
            "mode_b_sub:claude/claude-sonnet:high",
            "mode_b_sub:codex/gpt-5-codex:high",
        ],
        allow_cross_mode_fallback=False,
    ),
    "multimodal_judge": RoleRoutePolicy(
        role_name="multimodal_judge",
        primary_preset="mode_b_sub:agy/gemini-4-neon-high:high",
        fallback_presets=[],
        allow_cross_mode_fallback=False,
    ),
    "coder": RoleRoutePolicy(
        role_name="coder",
        primary_preset="mode_b_sub:agy/gemini-4-neon-high:high",
        fallback_presets=[
            "mode_b_sub:codex/gpt-5-codex:high",
            "mode_b_sub:claude/claude-sonnet:high",
        ],
        allow_cross_mode_fallback=False,
    ),
}


class AgentRouter:
    """Resolves per-role presets across fallback chains while guarding Mode B -> Mode A spend."""

    def __init__(
        self,
        policies: Mapping[str, RoleRoutePolicy] | None = None,
        *,
        sessionmaker: async_sessionmaker[AsyncSession] | None = None,
    ) -> None:
        source = DEFAULT_ROLE_POLICIES if policies is None else policies
        self._policies: dict[str, RoleRoutePolicy] = dict(source)
        self._sessionmaker = sessionmaker

    def get_policy(self, role_name: str) -> RoleRoutePolicy:
        if role_name not in self._policies:
            raise LookupError(f"Unknown agent role policy: {role_name!r}")
        return self._policies[role_name]

    def list_policies(self) -> list[RoleRoutePolicy]:
        return [self._policies[key] for key in sorted(self._policies.keys())]

    def resolve(
        self,
        role_name: str,
        *,
        paused_capabilities: set[str] | frozenset[str] = frozenset(),
        unavailable_presets: set[str] | frozenset[str] = frozenset(),
    ) -> ResolvedRoute:
        policy = self.get_policy(role_name)
        role_spec = policy.to_model_role_spec()
        candidates = [policy.primary_preset, *policy.fallback_presets]

        billing_boundary_exc: BillingBoundaryError | None = None
        paused_gates: list[str] = []

        for idx, raw_preset in enumerate(candidates):
            mode, provider, model_id, effort = parse_model_preset(raw_preset)
            canonical_preset = f"{mode.value}:{provider}/{model_id}:{effort.value}"
            try:
                assert_billing_boundary(role_spec, mode)
            except BillingBoundaryError as exc:
                if billing_boundary_exc is None:
                    billing_boundary_exc = exc
                continue

            gate_key = capability_gate_for(mode, provider)
            if (
                gate_key in paused_capabilities
                or raw_preset in unavailable_presets
                or canonical_preset in unavailable_presets
            ):
                paused_gates.append(gate_key)
                continue

            return ResolvedRoute(
                role_name=role_name,
                preset=canonical_preset,
                billing_mode=mode,
                provider=provider,
                model_id=model_id,
                effort=effort,
                is_fallback=idx > 0,
                fallback_index=idx,
                max_usd=policy.max_usd if mode == BillingMode.MODE_A_API else None,
                capability_gate_key=gate_key,
            )

        if billing_boundary_exc is not None:
            raise billing_boundary_exc
        raise RoutePausedError(role_name, tuple(dict.fromkeys(paused_gates)))

    async def active_paused_capabilities(self, *, now: datetime | None = None) -> set[str]:
        if self._sessionmaker is None:
            return set()
        ts = now or datetime.now(UTC)
        async with self._sessionmaker() as session:
            stmt = select(ResourceGateRow.capability).where(
                or_(
                    ResourceGateRow.paused_until.is_(None),
                    ResourceGateRow.paused_until > ts,
                )
            )
            rows = (await session.execute(stmt)).scalars().all()
            return {str(row) for row in rows}

    async def resolve_live(
        self,
        role_name: str,
        *,
        unavailable_presets: set[str] | frozenset[str] = frozenset(),
        now: datetime | None = None,
    ) -> ResolvedRoute:
        paused = await self.active_paused_capabilities(now=now)
        return self.resolve(
            role_name,
            paused_capabilities=paused,
            unavailable_presets=unavailable_presets,
        )

    async def execute_mode_a[OutputT: BaseModel](
        self,
        executor: ModeAExecutor,
        *,
        role_name: str,
        output_type: type[OutputT],
        correlation_id: str,
        client_id: str,
        order_id: UUID,
        prompt: str,
        idempotency_key: str,
        estimated_reserve_usd: Decimal = Decimal("0.050000"),
        instructions: str = "",
        studio_id: UUID | None = None,
        task_id: UUID | None = None,
        unavailable_presets: set[str] | frozenset[str] = frozenset(),
        model_override: Model | str | None = None,
        usage_override: RunUsage | None = None,
    ) -> ModeAResult[OutputT]:
        policy = self.get_policy(role_name)
        assert_billing_boundary(policy.to_model_role_spec(), BillingMode.MODE_A_API)
        route = await self.resolve_live(role_name, unavailable_presets=unavailable_presets)
        if route.billing_mode != BillingMode.MODE_A_API:
            raise BillingBoundaryError(
                f"Role {role_name!r} resolved to {route.billing_mode.value}, expected mode_a_api"
            )

        spec = ModeACallSpec(
            correlation_id=correlation_id,
            client_id=client_id,
            order_id=order_id,
            role_name=role_name,
            provider=route.provider,
            model_id=route.model_id,
            prompt=prompt,
            idempotency_key=idempotency_key,
            estimated_reserve_usd=estimated_reserve_usd,
            order_max_usd=route.max_usd,
            instructions=instructions,
            studio_id=studio_id,
            task_id=task_id,
            resolved_model_is_fallback=route.is_fallback,
        )
        return await executor.run_structured(
            spec,
            output_type,
            model_override=model_override,
            usage_override=usage_override,
        )
