from __future__ import annotations

from decimal import Decimal
from typing import Any, Self
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from lumen_studio.domain.types import ActorKind, BillingMode, ReservationState, StudioRole
from lumen_studio.infra.db.models import (
    AssetVersionRow,
    CostLedgerRow,
    EventRow,
    OrderRow,
    StudioRevisionRow,
    StudioRow,
)


class StudioRepo:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def create_studio(
        self,
        *,
        slug: str,
        display_name: str,
        engine_plugin: str,
        studio_role: StudioRole,
    ) -> StudioRow:
        row = StudioRow(
            id=uuid4(),
            slug=slug,
            display_name=display_name,
            engine_plugin=engine_plugin,
            studio_role=studio_role.value,
        )
        self._session.add(row)
        await self._session.flush()
        return row

    async def get_by_slug(self, slug: str) -> StudioRow | None:
        stmt = select(StudioRow).where(StudioRow.slug == slug)
        return (await self._session.execute(stmt)).scalar_one_or_none()

    async def list_studios(self) -> list[StudioRow]:
        stmt = select(StudioRow).order_by(StudioRow.created_at.asc())
        return list((await self._session.execute(stmt)).scalars().all())

    async def create_revision(
        self,
        *,
        studio_id: UUID,
        rev_num: int,
        consumes_products: list[str],
        produces_products: list[str],
        config_json: dict[str, Any],
        config_sha256: str,
        changelog: str,
        created_by_actor: str,
    ) -> StudioRevisionRow:
        row = StudioRevisionRow(
            id=uuid4(),
            studio_id=studio_id,
            rev_num=rev_num,
            consumes_products=list(consumes_products),
            produces_products=list(produces_products),
            config_json=dict(config_json),
            config_sha256=config_sha256,
            changelog=changelog,
            created_by_actor=created_by_actor,
        )
        self._session.add(row)
        await self._session.flush()
        return row

    async def set_active_revision(self, studio_id: UUID, rev_id: UUID) -> None:
        studio = await self._session.get(StudioRow, studio_id)
        if studio is None:
            raise LookupError(f"Unknown studio {studio_id}")
        studio.active_revision_id = rev_id
        await self._session.flush()

    async def get_revision(
        self, studio_id: UUID, rev_num: int | None = None
    ) -> StudioRevisionRow | None:
        if rev_num is None:
            studio = await self._session.get(StudioRow, studio_id)
            if studio is None or studio.active_revision_id is None:
                return None
            return await self._session.get(StudioRevisionRow, studio.active_revision_id)
        stmt = select(StudioRevisionRow).where(
            StudioRevisionRow.studio_id == studio_id,
            StudioRevisionRow.rev_num == rev_num,
        )
        return (await self._session.execute(stmt)).scalar_one_or_none()

    async def next_revision_num(self, studio_id: UUID) -> int:
        stmt = select(func.coalesce(func.max(StudioRevisionRow.rev_num), 0)).where(
            StudioRevisionRow.studio_id == studio_id
        )
        current_max = (await self._session.execute(stmt)).scalar_one()
        return int(current_max) + 1


class OrderRepo:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def get(self, order_id: UUID) -> OrderRow | None:
        return await self._session.get(OrderRow, order_id)

    async def get_by_idempotency_key(self, idempotency_key: str) -> OrderRow | None:
        stmt = select(OrderRow).where(OrderRow.idempotency_key == idempotency_key)
        return (await self._session.execute(stmt)).scalar_one_or_none()


class AssetRepo:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def create_asset_version(
        self,
        *,
        order_id: UUID | None,
        studio_id: UUID | None,
        studio_rev_id: UUID | None,
        produced_by_step_key: str | None,
        product_kind: str,
        version_num: int,
        is_hero: bool,
        representations_json: list[dict[str, Any]],
        created_by_task_id: UUID | None = None,
    ) -> AssetVersionRow:
        row = AssetVersionRow(
            id=uuid4(),
            order_id=order_id,
            studio_id=studio_id,
            studio_rev_id=studio_rev_id,
            produced_by_step_key=produced_by_step_key,
            product_kind=product_kind,
            version_num=version_num,
            is_hero=is_hero,
            representations_json=list(representations_json),
            created_by_task_id=created_by_task_id,
        )
        self._session.add(row)
        await self._session.flush()
        return row


class CostLedgerRepo:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def get(self, ledger_id: UUID) -> CostLedgerRow | None:
        return await self._session.get(CostLedgerRow, ledger_id)

    async def get_by_idempotency_key(self, idempotency_key: str) -> CostLedgerRow | None:
        stmt = select(CostLedgerRow).where(CostLedgerRow.idempotency_key == idempotency_key)
        return (await self._session.execute(stmt)).scalar_one_or_none()

    async def reserve(
        self,
        *,
        correlation_id: str,
        client_id: str,
        order_id: UUID,
        studio_id: UUID | None,
        task_id: UUID | None,
        role_name: str,
        billing_mode: BillingMode,
        provider: str,
        model_preset: str,
        cost_usd: Decimal,
        credit_delta: int,
        idempotency_key: str,
    ) -> CostLedgerRow:
        existing = await self.get_by_idempotency_key(idempotency_key)
        if existing is not None:
            return existing
        row = CostLedgerRow(
            id=uuid4(),
            correlation_id=correlation_id,
            client_id=client_id,
            order_id=order_id,
            studio_id=studio_id,
            task_id=task_id,
            role_name=role_name,
            billing_mode=billing_mode.value,
            provider=provider,
            model_preset=model_preset,
            cost_usd=cost_usd,
            credit_delta=credit_delta,
            reservation_state=ReservationState.RESERVED.value,
            idempotency_key=idempotency_key,
        )
        self._session.add(row)
        await self._session.flush()
        return row

    async def settle(
        self,
        ledger_id: UUID,
        *,
        input_tokens: int,
        output_tokens: int,
        reasoning_tokens: int,
        cost_usd: Decimal,
        resolved_model_is_fallback: bool = False,
    ) -> CostLedgerRow:
        row = await self._session.get(CostLedgerRow, ledger_id, with_for_update=True)
        if row is None:
            raise LookupError(f"Unknown cost ledger entry {ledger_id}")
        if row.reservation_state == ReservationState.VOIDED.value:
            raise ValueError(f"Cannot settle voided cost ledger entry {ledger_id}")
        if row.reservation_state == ReservationState.SETTLED.value:
            return row
        row.input_tokens = input_tokens
        row.output_tokens = output_tokens
        row.reasoning_tokens = reasoning_tokens
        row.cost_usd = cost_usd.quantize(Decimal("0.000001"))
        row.resolved_model_is_fallback = resolved_model_is_fallback
        row.reservation_state = ReservationState.SETTLED.value
        await self._session.flush()
        return row

    async def void(self, ledger_id: UUID) -> CostLedgerRow:
        row = await self._session.get(CostLedgerRow, ledger_id, with_for_update=True)
        if row is None:
            raise LookupError(f"Unknown cost ledger entry {ledger_id}")
        if row.reservation_state == ReservationState.SETTLED.value:
            raise ValueError(f"Cannot void settled cost ledger entry {ledger_id}")
        row.cost_usd = Decimal("0.000000")
        row.credit_delta = 0
        row.reservation_state = ReservationState.VOIDED.value
        await self._session.flush()
        return row

    async def sum_order_spend_usd(self, order_id: UUID) -> Decimal:
        stmt = select(func.coalesce(func.sum(CostLedgerRow.cost_usd), Decimal("0"))).where(
            CostLedgerRow.order_id == order_id,
            CostLedgerRow.reservation_state.in_(
                (ReservationState.RESERVED.value, ReservationState.SETTLED.value)
            ),
        )
        total = (await self._session.execute(stmt)).scalar_one()
        return Decimal(total).quantize(Decimal("0.000001"))

    async def list_for_order(self, order_id: UUID) -> list[CostLedgerRow]:
        stmt = (
            select(CostLedgerRow)
            .where(CostLedgerRow.order_id == order_id)
            .order_by(CostLedgerRow.created_at.asc())
        )
        return list((await self._session.execute(stmt)).scalars().all())


class EventRepo:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def append(
        self,
        *,
        correlation_id: str,
        actor_kind: ActorKind,
        actor_id: str,
        event_type: str,
        entity_type: str,
        entity_id: UUID,
        payload_json: dict[str, Any],
    ) -> EventRow:
        row = EventRow(
            correlation_id=correlation_id,
            actor_kind=actor_kind.value,
            actor_id=actor_id,
            event_type=event_type,
            entity_type=entity_type,
            entity_id=entity_id,
            payload_json=dict(payload_json),
        )
        self._session.add(row)
        await self._session.flush()
        return row


class UnitOfWork:
    """Async ACID unit of work bundling all core PG19 repositories."""

    def __init__(self, sessionmaker: async_sessionmaker[AsyncSession]) -> None:
        self._sessionmaker = sessionmaker
        self.session: AsyncSession
        self.studios: StudioRepo
        self.orders: OrderRepo
        self.assets: AssetRepo
        self.cost_ledger: CostLedgerRepo
        self.events: EventRepo

    async def __aenter__(self) -> Self:
        self.session = self._sessionmaker()
        await self.session.__aenter__()
        self.studios = StudioRepo(self.session)
        self.orders = OrderRepo(self.session)
        self.assets = AssetRepo(self.session)
        self.cost_ledger = CostLedgerRepo(self.session)
        self.events = EventRepo(self.session)
        return self

    async def __aexit__(self, exc_type: object, exc: object, tb: object) -> None:
        if exc_type is not None:
            await self.session.rollback()
        await self.session.close()

    async def commit(self) -> None:
        await self.session.commit()

    async def rollback(self) -> None:
        await self.session.rollback()
