from __future__ import annotations

from decimal import Decimal
from enum import StrEnum

from pydantic import BaseModel, ConfigDict, Field, field_validator

from lumen_studio.domain.types import (
    BillingBoundaryError,
    BillingMode,
    FaultDomain,
    JudgeLayer,
    JudgeScope,
    VerdictOutcome,
    require_strict_bool,
)


class EffortLevel(StrEnum):
    NONE = "none"
    LOW = "low"
    MEDIUM = "medium"
    HIGH = "high"
    XHIGH = "xhigh"
    MAX = "max"


class ModelRoleSpec(BaseModel):
    """Per-role model routing policy with strict Mode B -> Mode A billing boundary."""

    model_config = ConfigDict(frozen=True)

    role_name: str = Field(min_length=1)
    primary_mode: BillingMode
    provider: str = Field(min_length=1)
    model_id: str = Field(min_length=1)
    effort: EffortLevel = EffortLevel.MEDIUM
    allow_cross_mode_fallback: bool = False
    max_usd: Decimal | None = Field(default=None, gt=Decimal("0"))

    @field_validator("allow_cross_mode_fallback", mode="before")
    @classmethod
    def _strict_fallback_flag(cls, value: object) -> bool:
        return require_strict_bool(value, field="allow_cross_mode_fallback")


def parse_model_preset(raw: str) -> tuple[BillingMode, str, str, EffortLevel]:
    """Parse `<mode>:<provider>/<model>:<effort>` preset strings deterministically."""
    parts = raw.strip().split(":")
    if len(parts) not in {2, 3} or "/" not in parts[1]:
        raise ValueError(
            f"Invalid model preset {raw!r}; expected <mode>:<provider>/<model>[:<effort>]"
        )
    mode = BillingMode(parts[0])
    provider, model_id = parts[1].split("/", 1)
    effort = EffortLevel(parts[2]) if len(parts) == 3 else EffortLevel.MEDIUM
    if not provider or not model_id:
        raise ValueError(f"Missing provider or model in preset {raw!r}")
    return mode, provider, model_id, effort


def assert_billing_boundary(role: ModelRoleSpec, target_mode: BillingMode) -> None:
    """Block Mode B subscription roles from silently spilling to Mode A cash API."""
    allow = require_strict_bool(role.allow_cross_mode_fallback, field="allow_cross_mode_fallback")
    if role.primary_mode == target_mode:
        return
    if role.primary_mode == BillingMode.MODE_B_SUB and target_mode == BillingMode.MODE_A_API:
        if not allow or role.max_usd is None or role.max_usd <= Decimal("0"):
            raise BillingBoundaryError(
                f"Role {role.role_name!r} forbids Mode B -> Mode A cash fallback without "
                "explicit opt-in and positive max_usd cap"
            )
        return
    if not allow:
        raise BillingBoundaryError(
            f"Cross-mode execution from {role.primary_mode.value} to {target_mode.value} "
            f"blocked on role {role.role_name!r}"
        )


_LOCAL_EPISODE_MARKERS = (
    "schema_validation",
    "validationerror",
    "ai_attribution",
    "qa_content_rejected",
    "qa_rejected",
    "safe_zone_violation",
    "venue_mismatch",
    "recipe_invalid",
    "script_budget_exceeded",
)


def classify_fault(exc_or_code: str | int) -> FaultDomain:
    """Inverted fault classifier: unseen external failures default to INFRA (0 retries burned)."""
    if isinstance(exc_or_code, int):
        return (
            FaultDomain.INFRA
            if exc_or_code >= 400 or exc_or_code in {3, 10, 21}
            else (FaultDomain.NONE)
        )

    normalized = exc_or_code.strip().lower()
    if any(marker in normalized for marker in _LOCAL_EPISODE_MARKERS):
        return FaultDomain.EPISODE
    return FaultDomain.INFRA


class DefectItem(BaseModel):
    """Surgical actionable defect emitted by an independent judging layer."""

    model_config = ConfigDict(frozen=True)

    where: str = Field(min_length=1)
    what: str = Field(min_length=1)
    fix: str = Field(min_length=1)
    route_to: str = Field(min_length=1)


class GateVerdict(BaseModel):
    """Hash-bound quality gate verdict emitted by Dept 5 judging layers."""

    model_config = ConfigDict(frozen=True)

    layer: JudgeLayer
    scope: JudgeScope
    outcome: VerdictOutcome
    package_digest_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    defects: list[DefectItem] = Field(default_factory=list)
    proxy_total_bytes: int = Field(default=0, ge=0)
    cost_usd: Decimal = Field(default=Decimal("0"), ge=Decimal("0"))
