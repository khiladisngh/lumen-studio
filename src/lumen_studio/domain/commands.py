from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from lumen_studio.domain.orders import DeliverableAssetRef
from lumen_studio.domain.studio import StudioRevisionSpec
from lumen_studio.domain.types import (
    ActorKind,
    HumanGateScope,
    OrderPriority,
    StudioRole,
    require_strict_bool,
)


class VerifiedActor(BaseModel):
    """Authenticated caller identity decoded from server-signed JWT."""

    model_config = ConfigDict(frozen=True)

    actor_id: str = Field(min_length=1)
    actor_kind: ActorKind
    scopes: frozenset[str] = Field(default_factory=frozenset)

    def has_human_scope(self, scope: HumanGateScope) -> bool:
        return self.actor_kind == ActorKind.HUMAN and scope.value in self.scopes


class DomainEventEnvelope(BaseModel):
    """Immutable audit + outbox event written atomically alongside domain mutations."""

    model_config = ConfigDict(frozen=True)

    correlation_id: str
    actor_kind: ActorKind
    actor_id: str
    event_type: str
    entity_type: str
    entity_id: UUID
    payload: dict[str, object] = Field(default_factory=dict)


class CreateStudioCmd(BaseModel):
    model_config = ConfigDict(frozen=True)

    slug: str = Field(min_length=1, pattern=r"^[a-z0-9][a-z0-9_-]*$")
    display_name: str = Field(min_length=1)
    engine_plugin: str = Field(min_length=1)
    studio_role: StudioRole
    initial_revision: StudioRevisionSpec


class CreateStudioRevisionCmd(BaseModel):
    model_config = ConfigDict(frozen=True)

    studio_slug: str = Field(min_length=1)
    revision: StudioRevisionSpec
    changelog: str = ""


class SubmitOrderStepInput(BaseModel):
    model_config = ConfigDict(frozen=True)

    step_key: str = Field(min_length=1, pattern=r"^[a-z0-9][a-z0-9_-]*$")
    studio_slug: str = Field(min_length=1)
    studio_rev_num: int | None = Field(default=None, ge=1)
    depends_on: list[str] = Field(default_factory=list)
    required_capabilities: list[str] = Field(default_factory=list)
    slot_cost: dict[str, int] = Field(default_factory=dict)


class SubmitOrderCmd(BaseModel):
    model_config = ConfigDict(frozen=True)

    idempotency_key: str = Field(min_length=1)
    client_id: str = Field(min_length=1)
    external_ref: str | None = None
    priority: OrderPriority = OrderPriority.P2
    deadline_at: datetime | None = None
    client_inputs: list[str] = Field(default_factory=list)
    context_snapshot: dict[str, object] = Field(default_factory=dict)
    steps: list[SubmitOrderStepInput] = Field(min_length=1)
    requires_paid_spend: bool = False
    max_usd: Decimal = Field(default=Decimal("0"), ge=Decimal("0"))
    webhook_url: str | None = None

    @field_validator("requires_paid_spend", mode="before")
    @classmethod
    def _strict_paid_spend(cls, value: object) -> bool:
        return require_strict_bool(value, field="requires_paid_spend")


class ApproveSpendCmd(BaseModel):
    model_config = ConfigDict(frozen=True)

    order_id: UUID
    approved: bool
    note: str = ""

    @field_validator("approved", mode="before")
    @classmethod
    def _strict_approved(cls, value: object) -> bool:
        return require_strict_bool(value, field="approved")


class SubmitReworkCmd(BaseModel):
    model_config = ConfigDict(frozen=True)

    order_id: UUID
    target_step_key: str = Field(min_length=1)
    note: str = Field(min_length=1)
    idempotency_key: str = Field(min_length=1)


class MarkOrderDeliveredCmd(BaseModel):
    model_config = ConfigDict(frozen=True)

    order_id: UUID
    title: str = Field(min_length=1)
    caption: str = ""
    assets: list[DeliverableAssetRef] = Field(min_length=1)
    qa_verdict_id: UUID
    cost_receipt: dict[str, object] = Field(default_factory=dict)
