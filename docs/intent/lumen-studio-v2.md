# Lumen Studio v2 — Statement of Intent

## Purpose & 2-Plane Separation
Lumen Studio v2 is a clean-slate, backend-first **Production House** (`Supply & VFX Plane`) designed to fulfill typed `ProductionOrder` commissions (scripts, 3D/2D/2.5D renders, generative shots, compositing, audio mastering, and 3-layer QA) cleanly decoupled from channel distribution.

Channel operations, Creative Bibles, open slots, publishing (`PostSyncerPlugin` + direct social adapters), and distribution gates live in the sibling **Lumen Social** (`Network & Distribution Plane`) service, communicating with Lumen Studio strictly over the versioned Commission Contract (REST + SSE + HMAC-signed Outbox webhooks + shared content-addressed SHA-256 blobs).

## Scope (Phases 0–3 Backend First)
- **Single-Operator Foundation, Modular Architecture:** Engineered for single-operator clarity with zero multi-tenant RBAC/billing bloat, while keeping pure domain boundaries, strict static verification (`ruff`, `ty`, `tach`), and pluggable `importlib.metadata` protocols (`StudioPlugin`, `CompilerPlugin`, `AgentPlugin`, `ToolPlugin`, `IntegrationPlugin`).
- **Lean 16-Table PostgreSQL 19 Core (Zero Redis):** Unifies studio revisions, production orders, `AssetVersion` (`Entity -> Product -> Version/Hero -> Representation`), external vendor bindings, QA verdicts, `SKIP LOCKED` VFX farm tasks, `LISTEN/NOTIFY` events, resource gates, cost ledgers, and transactional outbox.
- **Explicit Out-of-Scope in Phases 0–3:** Frontend UI (Phase 4), social OAuth/publishing logic (`lumen-social` v2), heavy external orchestrators/farms/gateways (`Hatchet`, `Temporal`, `Flamenco`, `OpenCue`, `AYON`, `Bifrost`, `LiteLLM`, `Postiz`).

## 10 Hard Architectural Invariants
1. **Strict Hexagonal Dependency Direction (`tach check`):** `domain` imports zero I/O; `sdk` imports only `domain`; core (`infra`, `app`, `surfaces`) imports zero concrete plugins; `lumen_node` imports zero Postgres/SQLAlchemy/FastAPI modules.
2. **4-Surface Parity + Server-Side Gate Wall:** One `CommandBus` backs REST+SSE, `FastMCP /mcp`, CLI, and generated contracts; zero agent/worker JWT may ever hold `human:*` scopes (`human:approve_spend`, etc.), and gated tools are hidden from agent `/mcp` `tools/list`.
3. **Strict Billing-Boundary Isolation:** Subscription-backed CLI execution (`Mode B`) never spills over into cash API execution (`Mode A`) without explicit per-role opt-in and hard USD caps.
4. **Inverted Fault Classification:** Transient external/network/auth/node failures classify as `FaultDomain.INFRA` (`0` repair retries burned); only verified local schema/attribution/QA defects consume repair budget.
5. **Total-Attachment Media Proxy (`<= 16 MiB`):** Multimodal evaluation enforces total byte budgets across media + all attached reference files, deterministically transcoding a temporary 720p proxy when exceeded.
6. **Hash-Bound Deliverables & Delta QA:** Deliverables freeze exact `SHA-256` digests and require matching QA pass verdicts (`unavailable`/`infra_fault` never pass).
7. **Universal Idempotency & 2-Phase Spend:** Orders, deliverables, artifacts, webhooks, and spend charges enforce unique `idempotency_key`s and `reserved -> settled | voided` accounting.
8. **Fenced Worker Leases + Blocklist + NIMBY:** Stale worker completions on expired `lease_epoch` fail closed (`409 Conflict`); repeated worker failures blocklist `(job_id, task_type, worker_id)`; GPU farm nodes yield gracefully when active locally.
9. **Clean Public Outputs & Signed Webhooks:** Deterministic Layer 1 gates strip/block AI/tool attribution markers from public copy/metadata, and outbound `IntegrationPlugin` callbacks carry HMAC-SHA256 signatures.
10. **Strict Boolean Gates & Fail-Closed Config:** Policy/spend flags enforce `isinstance(v, bool)`; application startup fails closed if `LUMEN_DATABASE_URL` or valid `>=32`-char `LUMEN_JWT_SECRET` is absent; zero secrets appear in logs.
