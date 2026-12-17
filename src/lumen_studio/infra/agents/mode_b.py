from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal
from pathlib import Path
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from lumen_studio.domain.agents import classify_fault
from lumen_studio.domain.types import (
    BillingMode,
    DomainError,
    FaultDomain,
    GateRejectedError,
    ReservationState,
    assert_clean_public_text,
)
from lumen_studio.infra.agents.media_proxy import (
    MAX_INLINE_MEDIA_BUDGET_BYTES,
    MediaBudgetExceededError,
    MediaProxyPlan,
    VideoTranscoder,
    prepare_total_budget_media_proxy,
)
from lumen_studio.infra.agents.router import capability_gate_for
from lumen_studio.infra.db.models import OrderRow
from lumen_studio.infra.db.repositories import UnitOfWork
from lumen_studio.infra.farm.orchestrator import PgFarmOrchestrator

MAX_INLINE_PROMPT_CHARS = 16_000
SUPPORTED_MODE_B_PROVIDERS = frozenset({"agy", "claude", "codex"})

_QUOTA_MARKERS = (
    "429",
    "quota",
    "rate limit",
    "rate_limit",
    "bot-check",
    "unusual activity",
    "exhausted",
)
_MEDIA_DROP_MARKERS = (
    "[video; omitted: unavailable]",
    "mediaresolve",
    "24 mib",
)


class ModeBFaultError(DomainError):
    """Typed fault raised when Mode B CLI execution or validation fails."""

    def __init__(
        self,
        *,
        fault_domain: FaultDomain,
        provider: str,
        exit_code: int | None,
        should_pause_gate: bool,
        capability_gate_key: str,
        detail: str,
    ) -> None:
        self.fault_domain = fault_domain
        self.provider = provider
        self.exit_code = exit_code
        self.should_pause_gate = should_pause_gate
        self.capability_gate_key = capability_gate_key
        self.detail = detail
        super().__init__(
            f"Mode B {provider!r} failed ({fault_domain.value}, exit={exit_code}, "
            f"pause_gate={should_pause_gate}): {detail}"
        )


def extract_json_object(raw_output: str) -> dict[str, Any] | None:
    """Extract the last fenced JSON dict or largest JSON object from noisy CLI output."""
    text = (raw_output or "").strip()
    for block in reversed(re.findall(r"```(?:json)?\s*(.*?)```", text, flags=re.S)):
        try:
            parsed = json.loads(block.strip())
        except json.JSONDecodeError:
            continue
        if isinstance(parsed, dict):
            return parsed

    decoder = json.JSONDecoder()
    best: dict[str, Any] | None = None
    best_len = 0
    for match in re.finditer(r"\{", text):
        try:
            parsed, end = decoder.raw_decode(text, match.start())
        except json.JSONDecodeError:
            continue
        if isinstance(parsed, dict) and (end - match.start()) > best_len:
            best = parsed
            best_len = end - match.start()
    return best


def classify_mode_b_failure(
    *,
    exit_code: int | None,
    stderr: str = "",
    stdout: str = "",
    error_code: str | None = None,
) -> tuple[FaultDomain, bool]:
    """Inverted Fault Classifier returning `(FaultDomain, should_pause_gate)`."""
    combined = f"{error_code or ''}\n{stderr}\n{stdout}".lower()
    if exit_code in {10, 21} or any(marker in combined for marker in _QUOTA_MARKERS):
        return FaultDomain.INFRA, True
    if any(marker in combined for marker in _MEDIA_DROP_MARKERS):
        return FaultDomain.INFRA, False
    if error_code and classify_fault(error_code) == FaultDomain.EPISODE:
        return FaultDomain.EPISODE, False
    return FaultDomain.INFRA, False


def build_cli_argv(
    *,
    provider: str,
    binary_cmd: Sequence[str],
    model_id: str,
    prompt: str,
    add_dirs: Sequence[Path] = (),
    settings_path: Path | None = None,
    timeout_seconds: float = 180.0,
) -> list[str]:
    """Build deterministic argv list for supported Mode B subscription CLIs."""
    normalized = provider.strip().lower()
    if normalized not in SUPPORTED_MODE_B_PROVIDERS:
        raise ValueError(f"Unsupported Mode B provider: {provider!r}")

    base = [str(part) for part in binary_cmd]
    if normalized == "agy":
        argv = [
            *base,
            "-p",
            prompt,
            "--model",
            model_id,
            "--dangerously-skip-permissions",
            "--disable-slash-commands",
        ]
        if settings_path is not None:
            argv.extend(["--settings", str(settings_path)])
        for directory in add_dirs:
            argv.extend(["--add-dir", str(directory)])
        argv.extend(["--print-timeout", f"{max(1, int(timeout_seconds))}s"])
        return argv

    if normalized == "claude":
        return [*base, "-p", prompt, "--model", model_id, "--output-format", "json"]

    return [*base, "exec", "--model", model_id, "--full-auto", prompt]


class ModeBCallSpec(BaseModel):
    """Input contract for one subscription-backed Mode B CLI execution."""

    model_config = ConfigDict(frozen=True)

    correlation_id: str = Field(min_length=1)
    client_id: str = Field(min_length=1)
    order_id: UUID
    role_name: str = Field(min_length=1)
    provider: str = Field(min_length=1)
    model_id: str = Field(min_length=1)
    prompt: str = Field(min_length=1)
    idempotency_key: str = Field(min_length=1)
    attachments: list[Path] = Field(default_factory=list)
    workdir: Path | None = None
    timeout_seconds: float = Field(default=180.0, gt=0.0, le=3600.0)
    media_budget_bytes: int = Field(default=MAX_INLINE_MEDIA_BUDGET_BYTES, ge=1)
    enforce_clean_public_text: bool = False
    studio_id: UUID | None = None
    task_id: UUID | None = None
    resolved_model_is_fallback: bool = False

    @field_validator("provider")
    @classmethod
    def _validate_provider(cls, value: str) -> str:
        normalized = value.strip().lower()
        if normalized not in SUPPORTED_MODE_B_PROVIDERS:
            supported = sorted(SUPPORTED_MODE_B_PROVIDERS)
            raise ValueError(f"Unsupported Mode B provider {value!r}; expected {supported}")
        return normalized


@dataclass(frozen=True)
class ModeBResult[OutputT: BaseModel]:
    """Structured output paired with Mode B $0.00 PG19 ledger settlement."""

    output: OutputT
    ledger_id: UUID
    provider: str
    model_preset: str
    proxy_total_bytes: int
    proxied_media: bool
    duration_ms: int
    prompt_spilled_to_file: bool


class HeadlessCliExecutor:
    """Executes Mode B headless CLIs with <=16 MiB proxy prep & inverted fault triage."""

    def __init__(
        self,
        sessionmaker: async_sessionmaker[AsyncSession],
        *,
        binary_overrides: Mapping[str, Sequence[str]] | None = None,
        transcoder: VideoTranscoder | None = None,
        auto_pause_gate_on_quota: bool = True,
    ) -> None:
        self._sessionmaker = sessionmaker
        self._binary_overrides = {
            k.strip().lower(): tuple(str(x) for x in v) for k, v in (binary_overrides or {}).items()
        }
        self._transcoder = transcoder
        self._auto_pause_gate_on_quota = auto_pause_gate_on_quota

    def _resolve_binary_cmd(self, provider: str) -> Sequence[str]:
        if provider in self._binary_overrides:
            return self._binary_overrides[provider]
        resolved = shutil.which(provider)
        if resolved is None:
            raise FileNotFoundError(f"Mode B CLI executable {provider!r} not found on PATH")
        return (resolved,)

    async def _void_and_maybe_pause(
        self,
        *,
        ledger_id: UUID,
        provider: str,
        gate_key: str,
        fault_domain: FaultDomain,
        should_pause_gate: bool,
        exit_code: int | None,
        detail: str,
    ) -> ModeBFaultError:
        async with UnitOfWork(self._sessionmaker) as uow:
            await uow.cost_ledger.void(ledger_id)
            await uow.commit()

        if should_pause_gate and self._auto_pause_gate_on_quota:
            await PgFarmOrchestrator(self._sessionmaker).set_resource_gate(
                capability=gate_key,
                paused=True,
                paused_until=None,
                reason=detail[:240],
                actor=f"mode_b:{provider}",
            )

        return ModeBFaultError(
            fault_domain=fault_domain,
            provider=provider,
            exit_code=exit_code,
            should_pause_gate=should_pause_gate,
            capability_gate_key=gate_key,
            detail=detail,
        )

    async def run_structured[OutputT: BaseModel](
        self,
        spec: ModeBCallSpec,
        output_type: type[OutputT],
    ) -> ModeBResult[OutputT]:
        provider = spec.provider
        model_preset = f"{BillingMode.MODE_B_SUB.value}:{provider}/{spec.model_id}"
        gate_key = capability_gate_for(BillingMode.MODE_B_SUB, provider)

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
                reserved = await uow.cost_ledger.reserve(
                    correlation_id=spec.correlation_id,
                    client_id=spec.client_id,
                    order_id=spec.order_id,
                    studio_id=spec.studio_id,
                    task_id=spec.task_id,
                    role_name=spec.role_name,
                    billing_mode=BillingMode.MODE_B_SUB,
                    provider=provider,
                    model_preset=model_preset,
                    cost_usd=Decimal("0.000000"),
                    credit_delta=0,
                    idempotency_key=spec.idempotency_key,
                )
                ledger_id = reserved.id
            await uow.commit()

        proxy_plan: MediaProxyPlan | None = None
        started_ns = time.monotonic_ns()
        try:
            try:
                proxy_plan = prepare_total_budget_media_proxy(
                    spec.attachments,
                    budget_bytes=spec.media_budget_bytes,
                    transcoder=self._transcoder,
                )
            except (MediaBudgetExceededError, FileNotFoundError) as exc:
                raise await self._void_and_maybe_pause(
                    ledger_id=ledger_id,
                    provider=provider,
                    gate_key=gate_key,
                    fault_domain=FaultDomain.INFRA,
                    should_pause_gate=False,
                    exit_code=None,
                    detail=str(exc),
                ) from exc

            try:
                binary_cmd = self._resolve_binary_cmd(provider)
            except FileNotFoundError as exc:
                raise await self._void_and_maybe_pause(
                    ledger_id=ledger_id,
                    provider=provider,
                    gate_key=gate_key,
                    fault_domain=FaultDomain.INFRA,
                    should_pause_gate=False,
                    exit_code=None,
                    detail=str(exc),
                ) from exc

            with tempfile.TemporaryDirectory(prefix="lumen-modeb-") as scratch_str:
                scratch_path = Path(scratch_str)
                add_dirs_list: list[Path] = list(
                    dict.fromkeys(att.parent for att in proxy_plan.attachments)
                )

                attachment_hint = (
                    ""
                    if not proxy_plan.attachments
                    else "Inspect these local files before responding: "
                    + ", ".join(str(p) for p in proxy_plan.attachments)
                    + "\n\n"
                )
                full_prompt = f"{attachment_hint}{spec.prompt}"
                prompt_spilled = len(full_prompt) > MAX_INLINE_PROMPT_CHARS
                if prompt_spilled:
                    prompt_file = scratch_path / "prompt.md"
                    prompt_file.write_text(full_prompt, encoding="utf-8")
                    if scratch_path not in add_dirs_list:
                        add_dirs_list.append(scratch_path)
                    cli_prompt = (
                        f"Read `{prompt_file}` in full, inspect any listed attachments, "
                        "and output ONLY the requested JSON object."
                    )
                else:
                    cli_prompt = full_prompt

                settings_path: Path | None = None
                if provider == "agy":
                    settings_path = scratch_path / "headless-settings.json"
                    settings_path.write_text(
                        json.dumps({"permissions": {"deny": ["mcp(*)"]}}),
                        encoding="utf-8",
                    )

                argv = build_cli_argv(
                    provider=provider,
                    binary_cmd=binary_cmd,
                    model_id=spec.model_id,
                    prompt=cli_prompt,
                    add_dirs=add_dirs_list,
                    settings_path=settings_path,
                    timeout_seconds=spec.timeout_seconds,
                )

                creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
                cwd_str = str(spec.workdir) if spec.workdir is not None else None

                def _exec_sync() -> subprocess.CompletedProcess[str]:
                    return subprocess.run(  # noqa: S603
                        argv,
                        stdin=subprocess.DEVNULL,
                        capture_output=True,
                        text=True,
                        encoding="utf-8",
                        errors="replace",
                        cwd=cwd_str,
                        timeout=spec.timeout_seconds + 15.0,
                        creationflags=creationflags,
                        check=False,
                    )

                try:
                    completed = await asyncio.to_thread(_exec_sync)
                except subprocess.TimeoutExpired as exc:
                    raise await self._void_and_maybe_pause(
                        ledger_id=ledger_id,
                        provider=provider,
                        gate_key=gate_key,
                        fault_domain=FaultDomain.INFRA,
                        should_pause_gate=False,
                        exit_code=None,
                        detail=f"Mode B CLI timed out after {spec.timeout_seconds}s",
                    ) from exc

                stdout_text = completed.stdout or ""
                stderr_text = completed.stderr or ""
                combined_lower = f"{stdout_text}\n{stderr_text}".lower()

                if completed.returncode != 0 or any(
                    marker in combined_lower for marker in _MEDIA_DROP_MARKERS
                ):
                    domain, pause_gate = classify_mode_b_failure(
                        exit_code=completed.returncode,
                        stderr=stderr_text,
                        stdout=stdout_text,
                    )
                    snippet = (stderr_text or stdout_text).strip()[-300:] or (
                        f"non-zero exit code {completed.returncode}"
                    )
                    raise await self._void_and_maybe_pause(
                        ledger_id=ledger_id,
                        provider=provider,
                        gate_key=gate_key,
                        fault_domain=domain,
                        should_pause_gate=pause_gate,
                        exit_code=completed.returncode,
                        detail=snippet,
                    )

                parsed = extract_json_object(stdout_text)
                if parsed is None:
                    raise await self._void_and_maybe_pause(
                        ledger_id=ledger_id,
                        provider=provider,
                        gate_key=gate_key,
                        fault_domain=FaultDomain.INFRA,
                        should_pause_gate=False,
                        exit_code=0,
                        detail=f"Unparseable JSON response from Mode B CLI: {stdout_text[-200:]}",
                    )

                try:
                    validated = output_type.model_validate(parsed)
                except ValidationError as exc:
                    domain, pause_gate = classify_mode_b_failure(
                        exit_code=0,
                        error_code="schema_validation",
                    )
                    raise await self._void_and_maybe_pause(
                        ledger_id=ledger_id,
                        provider=provider,
                        gate_key=gate_key,
                        fault_domain=domain,
                        should_pause_gate=pause_gate,
                        exit_code=0,
                        detail=f"Schema validation failed: {exc}",
                    ) from exc

                if spec.enforce_clean_public_text:
                    try:
                        assert_clean_public_text(
                            json.dumps(validated.model_dump(mode="json"), ensure_ascii=False),
                            field="mode_b_output",
                        )
                    except GateRejectedError as exc:
                        domain, pause_gate = classify_mode_b_failure(
                            exit_code=0,
                            error_code="ai_attribution",
                        )
                        raise await self._void_and_maybe_pause(
                            ledger_id=ledger_id,
                            provider=provider,
                            gate_key=gate_key,
                            fault_domain=domain,
                            should_pause_gate=pause_gate,
                            exit_code=0,
                            detail=str(exc),
                        ) from exc

            async with UnitOfWork(self._sessionmaker) as uow:
                settled = await uow.cost_ledger.settle(
                    ledger_id,
                    input_tokens=0,
                    output_tokens=0,
                    reasoning_tokens=0,
                    cost_usd=Decimal("0.000000"),
                    resolved_model_is_fallback=spec.resolved_model_is_fallback,
                )
                await uow.commit()

            duration_ms = max(0, (time.monotonic_ns() - started_ns) // 1_000_000)
            return ModeBResult(
                output=validated,
                ledger_id=settled.id,
                provider=provider,
                model_preset=settled.model_preset,
                proxy_total_bytes=proxy_plan.final_total_bytes,
                proxied_media=proxy_plan.proxied,
                duration_ms=duration_ms,
                prompt_spilled_to_file=prompt_spilled,
            )
        finally:
            if proxy_plan is not None:
                proxy_plan.cleanup()
