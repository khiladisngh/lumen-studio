from __future__ import annotations

import re
from enum import IntEnum, StrEnum

from pydantic import BaseModel, ConfigDict


class DomainError(Exception):
    """Base class for pure functional-core domain violations."""


class GateRejectedError(DomainError):
    """Raised when a quality, policy, attribution, or human gate fails closed."""


class BillingBoundaryError(DomainError):
    """Raised when Mode B subscription execution attempts unapproved cash API fallback."""


class LeaseConflictError(DomainError):
    """Raised when a worker completes or mutates a task with a stale lease_epoch."""


class RecipeValidationError(DomainError):
    """Raised when a multi-studio recipe DAG or I/O product contract is invalid."""


class StudioRole(StrEnum):
    GENERATOR = "generator"
    ASSEMBLER = "assembler"
    TURNKEY = "turnkey"


class StudioStatus(StrEnum):
    DRAFT = "draft"
    ACTIVE = "active"
    PAUSED = "paused"
    ARCHIVED = "archived"


class OrderPriority(IntEnum):
    P0 = 0
    P1 = 1
    P2 = 2
    P3 = 3


class OrderStatus(StrEnum):
    QUEUED = "queued"
    WAITING_SPEND_APPROVAL = "waiting_spend_approval"
    RUNNING = "running"
    JUDGING = "judging"
    REWORKING = "reworking"
    DELIVERED = "delivered"
    FAILED = "failed"
    CANCELED = "canceled"


class JobKind(StrEnum):
    PRODUCE = "produce"
    REWORK = "rework"
    JUDGE = "judge"


class TaskStatus(StrEnum):
    PENDING = "pending"
    QUEUED = "queued"
    WAITING_FOR_CAPABILITY = "waiting_for_capability"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELED = "canceled"


class WorkerStatus(StrEnum):
    AWAKE = "awake"
    DRAINING = "draining"
    ASLEEP = "asleep"
    NIMBY_LOCKED = "nimby_locked"
    OFFLINE = "offline"


class ToolPackState(StrEnum):
    READY = "ready"
    PROVISIONING = "provisioning"
    NEEDS_PREREQ = "needs_prereq"
    NEEDS_AUTH = "needs_auth"
    ERROR = "error"


class FaultDomain(StrEnum):
    INFRA = "infra"
    EPISODE = "episode"
    NONE = "none"


class ActorKind(StrEnum):
    HUMAN = "human"
    AGENT = "agent"
    WORKER = "worker"
    SYSTEM = "system"
    INTEGRATION = "integration"


class BillingMode(StrEnum):
    MODE_A_API = "mode_a_api"
    MODE_B_SUB = "mode_b_sub"
    FLOW_CREDIT = "flow_credit"


class ReservationState(StrEnum):
    RESERVED = "reserved"
    SETTLED = "settled"
    VOIDED = "voided"


class JudgeLayer(StrEnum):
    L1_DETERMINISTIC = "L1_deterministic"
    L2_TRIAGE = "L2_triage"
    L3_MULTIMODAL = "L3_multimodal"


class JudgeScope(StrEnum):
    FULL = "full"
    COVER_ONLY = "cover_only"
    SLIDES_DELTA = "slides_delta"
    STILL = "still"


class VerdictOutcome(StrEnum):
    PASS = "pass"  # noqa: S105
    SURGICAL_REWORK = "surgical_rework"
    REROLL = "reroll"
    INFRA_FAULT = "infra_fault"
    UNAVAILABLE = "unavailable"


class HumanGateScope(StrEnum):
    APPROVE_SPEND = "human:approve_spend"
    APPROVE_STUDIO_PUBLISH = "human:approve_studio_publish"


def require_strict_bool(value: object, *, field: str) -> bool:
    """Enforce exact Python bool type; rejects strings like 'false' and ints like 1."""
    if not isinstance(value, bool):
        raise TypeError(
            f"Field {field!r} requires strict bool, got {type(value).__name__}: {value!r}"
        )
    return value


AI_ATTRIBUTION_RE = re.compile(
    r"\b("
    r"ai[\s\-_]*generated|generated\s+by\s+ai|made\s+with\s+ai|"
    r"gemini|claude|chatgpt|openai|anthropic|elevenlabs|midjourney|"
    r"google\s+flow|veo(?:\s+\d+)?|sora|runway\s+gen"
    r")\b",
    re.IGNORECASE,
)


def assert_clean_public_text(text: str, *, field: str = "public_text") -> str:
    """Fail closed if public copy or deliverable metadata contains AI/tool attribution."""
    match = AI_ATTRIBUTION_RE.search(text)
    if match is not None:
        raise GateRejectedError(
            f"Disallowed AI/tool attribution detected in {field!r}: {match.group(0)!r}"
        )
    return text


_LUMEN_URI_RE = re.compile(
    r"^lumen://(?P<namespace>studio|bible)"
    r"/(?P<owner>[a-z0-9][a-z0-9_-]*)"
    r"/(?P<kind>[a-z0-9][a-z0-9_-]*)"
    r"/(?P<slug>[a-z0-9][a-z0-9_-]*)"
    r"@(?P<selector>[a-z0-9][a-z0-9_.-]*)$"
)


class LumenURI(BaseModel):
    """Canonical vendor-neutral and path-neutral asset reference URI."""

    model_config = ConfigDict(frozen=True)

    raw: str
    namespace: str
    owner: str
    kind: str
    slug: str
    selector: str

    @classmethod
    def parse(cls, raw: str) -> LumenURI:
        cleaned = raw.strip()
        match = _LUMEN_URI_RE.fullmatch(cleaned)
        if match is None:
            raise ValueError(
                f"Invalid LumenURI {raw!r}; expected lumen://(studio|bible)/owner/kind/slug@selector"
            )
        selector = match.group("selector")
        if ".." in selector:
            raise ValueError(f"Path traversal forbidden in LumenURI selector: {raw!r}")
        return cls(
            raw=cleaned,
            namespace=match.group("namespace"),
            owner=match.group("owner"),
            kind=match.group("kind"),
            slug=match.group("slug"),
            selector=selector,
        )
