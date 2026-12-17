from __future__ import annotations

import asyncio
import os
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

os.environ.setdefault("PYDANTIC_AI_NO_BANNER", "1")
os.environ.setdefault("PYDANTIC_AI_NO_VERSION_CHECK", "1")

import genai_prices  # noqa: E402
from pydantic_ai import Agent, UsageLimits  # noqa: E402
from pydantic_ai.models import Model  # noqa: E402
from pydantic_ai.usage import RunUsage  # noqa: E402

from lumen_studio.domain.types import (  # noqa: E402
    BillingMode,
    GateRejectedError,
    ReservationState,
)
from lumen_studio.infra.config import Settings  # noqa: E402
from lumen_studio.infra.db.models import OrderRow  # noqa: E402
from lumen_studio.infra.db.repositories import UnitOfWork  # noqa: E402

USD_QUANT = Decimal("0.000001")


def resolve_model_string(provider: str, model_id: str) -> str:
    """Resolve provider + model identifier to pydantic-ai model selector syntax."""
    normalized = provider.strip().lower()
    prefix_map = {
        "google": "google-gla",
        "google-gla": "google-gla",
        "openrouter": "openrouter",
        "openai": "openai",
        "anthropic": "anthropic",
    }
    prefix = prefix_map.get(normalized, normalized)
    return f"{prefix}:{model_id}"


def compute_run_cost_usd(usage: RunUsage, *, provider: str, model_id: str) -> Decimal:
    """Compute quantized USD cost from RunUsage.cost or genai-prices lookup."""
    if usage.cost is not None:
        return Decimal(str(usage.cost)).quantize(USD_QUANT)

    normalized = provider.strip().lower()
    provider_map = {
        "google-gla": "google",
        "google": "google",
        "openai": "openai",
        "anthropic": "anthropic",
        "openrouter": "openrouter",
    }
    provider_id = provider_map.get(normalized, normalized)
    try:
        calc = genai_prices.calc_price(usage, model_ref=model_id, provider_id=provider_id)
    except LookupError:
        return Decimal("0.000000")
    return Decimal(str(calc.total_price)).quantize(USD_QUANT)


def _sync_provider_env(settings: Settings | None) -> None:
    if settings is None:
        return
    mapping = (
        ("OPENROUTER_API_KEY", settings.openrouter_api_key),
        ("OPENAI_API_KEY", settings.openai_api_key),
        ("ANTHROPIC_API_KEY", settings.anthropic_api_key),
        ("GOOGLE_API_KEY", settings.google_api_key),
    )
    for env_name, secret in mapping:
        if secret is not None and env_name not in os.environ:
            os.environ[env_name] = secret.get_secret_value()


class ModeACallSpec(BaseModel):
    """Input contract for one Mode A structured API execution with cost reservation."""

    model_config = ConfigDict(frozen=True)

    correlation_id: str = Field(min_length=1)
    client_id: str = Field(min_length=1)
    order_id: UUID
    role_name: str = Field(min_length=1)
    provider: str = Field(min_length=1)
    model_id: str = Field(min_length=1)
    prompt: str = Field(min_length=1)
    idempotency_key: str = Field(min_length=1)
    estimated_reserve_usd: Decimal = Field(default=Decimal("0.050000"), ge=Decimal("0"))
    order_max_usd: Decimal | None = Field(default=None, ge=Decimal("0"))
    instructions: str = ""
    studio_id: UUID | None = None
    task_id: UUID | None = None
    resolved_model_is_fallback: bool = False
    request_limit: int = Field(default=10, ge=1)
    total_tokens_limit: int | None = Field(default=None, ge=1)


@dataclass(frozen=True)
class ModeAResult[OutputT: BaseModel]:
    """Structured output paired with committed PG19 cost ledger telemetry."""

    output: OutputT
    ledger_id: UUID
    input_tokens: int
    output_tokens: int
    reasoning_tokens: int
    cost_usd: Decimal
    model_preset: str
    reservation_state: str


class ModeAExecutor:
    """Two-phase reserve -> execute -> settle Mode A executor backed by pydantic-ai-slim."""

    def __init__(
        self,
        sessionmaker: async_sessionmaker[AsyncSession],
        *,
        settings: Settings | None = None,
        max_fanout_concurrency: int = 4,
    ) -> None:
        if max_fanout_concurrency < 1:
            raise ValueError("max_fanout_concurrency must be >= 1")
        self._sessionmaker = sessionmaker
        self._settings = settings
        self._max_fanout_concurrency = max_fanout_concurrency

    async def run_structured[OutputT: BaseModel](
        self,
        spec: ModeACallSpec,
        output_type: type[OutputT],
        *,
        model_override: Model | str | None = None,
        usage_override: RunUsage | None = None,
    ) -> ModeAResult[OutputT]:
        model_preset = f"{BillingMode.MODE_A_API.value}:{spec.provider}/{spec.model_id}"

        async with UnitOfWork(self._sessionmaker) as uow:
            order = await uow.session.get(OrderRow, spec.order_id, with_for_update=True)
            if order is None:
                raise LookupError(f"Unknown order {spec.order_id}")

            existing = await uow.cost_ledger.get_by_idempotency_key(spec.idempotency_key)
            if existing is not None:
                if existing.reservation_state != ReservationState.RESERVED.value:
                    raise GateRejectedError(
                        f"Cost ledger idempotency_key {spec.idempotency_key!r} already finalized "
                        f"({existing.reservation_state})"
                    )
                ledger_id = existing.id
            else:
                if spec.order_max_usd is not None:
                    spent = await uow.cost_ledger.sum_order_spend_usd(spec.order_id)
                    if spent + spec.estimated_reserve_usd > spec.order_max_usd:
                        raise GateRejectedError(
                            f"Order {spec.order_id} budget exceeded: "
                            f"{spent} + {spec.estimated_reserve_usd} > {spec.order_max_usd}"
                        )
                reserved = await uow.cost_ledger.reserve(
                    correlation_id=spec.correlation_id,
                    client_id=spec.client_id,
                    order_id=spec.order_id,
                    studio_id=spec.studio_id,
                    task_id=spec.task_id,
                    role_name=spec.role_name,
                    billing_mode=BillingMode.MODE_A_API,
                    provider=spec.provider,
                    model_preset=model_preset,
                    cost_usd=spec.estimated_reserve_usd,
                    credit_delta=0,
                    idempotency_key=spec.idempotency_key,
                )
                ledger_id = reserved.id
            await uow.commit()

        _sync_provider_env(self._settings)
        selected_model: Model | str = (
            model_override
            if model_override is not None
            else (resolve_model_string(spec.provider, spec.model_id))
        )
        agent = Agent(
            model=selected_model,
            output_type=output_type,
            instructions=spec.instructions or None,
        )
        limits = UsageLimits(
            request_limit=spec.request_limit,
            total_tokens_limit=spec.total_tokens_limit,
            cost_limit=spec.order_max_usd,
        )

        try:
            result = await agent.run(spec.prompt, usage_limits=limits)
        except Exception:
            async with UnitOfWork(self._sessionmaker) as uow:
                await uow.cost_ledger.void(ledger_id)
                await uow.commit()
            raise

        usage = usage_override if usage_override is not None else result.usage
        actual_cost = compute_run_cost_usd(
            usage,
            provider=spec.provider,
            model_id=spec.model_id,
        )

        async with UnitOfWork(self._sessionmaker) as uow:
            settled = await uow.cost_ledger.settle(
                ledger_id,
                input_tokens=int(usage.input_tokens),
                output_tokens=int(usage.output_tokens),
                reasoning_tokens=int(usage.output_reasoning_tokens),
                cost_usd=actual_cost,
                resolved_model_is_fallback=spec.resolved_model_is_fallback,
            )
            await uow.commit()

        return ModeAResult(
            output=result.output,
            ledger_id=settled.id,
            input_tokens=settled.input_tokens,
            output_tokens=settled.output_tokens,
            reasoning_tokens=settled.reasoning_tokens,
            cost_usd=settled.cost_usd,
            model_preset=settled.model_preset,
            reservation_state=settled.reservation_state,
        )

    async def fan_out_structured[OutputT: BaseModel](
        self,
        specs: Sequence[ModeACallSpec],
        output_type: type[OutputT],
        *,
        max_concurrency: int | None = None,
        model_override: Model | str | None = None,
    ) -> list[ModeAResult[OutputT]]:
        limit = max_concurrency if max_concurrency is not None else self._max_fanout_concurrency
        if limit < 1:
            raise ValueError("max_concurrency must be >= 1")
        if not specs:
            return []

        semaphore = asyncio.Semaphore(limit)

        async def _run_one(item: ModeACallSpec) -> ModeAResult[OutputT]:
            async with semaphore:
                return await self.run_structured(
                    item,
                    output_type,
                    model_override=model_override,
                )

        return list(await asyncio.gather(*(_run_one(spec) for spec in specs)))
