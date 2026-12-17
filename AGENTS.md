# AGENTS.md — Lumen Studio v2 Engineering Rules

Read [docs/intent/lumen-studio-v2.md](docs/intent/lumen-studio-v2.md) before modifying architecture or schemas.

## Scope & 2-Plane Boundary
- `lumen-studio` is the channel-agnostic **Production House** (`Supply & VFX Plane`) fulfilling typed `ProductionOrder` commissions on PostgreSQL 19 and pull-based worker nodes.
- Never add social OAuth, channel tables, publishing calendars, or PostSyncer adapters here — those live in the sibling `lumen-social` (`Network & Distribution Plane`) service across the versioned Commission Contract.

## Architectural Boundaries (`tach.toml`)
- `lumen_studio.domain`: pure functional core — **zero I/O imports** (`sqlalchemy`, `psycopg`, `fastapi`, `httpx`, `os`, `pathlib`, `subprocess`, `structlog` forbidden).
- `lumen_studio.sdk`: imports only `lumen_studio.domain`, stdlib, and `pydantic`.
- `lumen_studio.infra`, `lumen_studio.app`, `lumen_studio.surfaces`: never statically import concrete plugins (`plugins/*`).
- `lumen_node`: imports only `lumen_studio.domain` and stdlib/HTTP client primitives — zero `infra`, `app`, `surfaces`, `sqlalchemy`, `psycopg`, or `fastapi`.

## Verification Gates (Must Pass Before Every Commit)
```bash
uv run ruff check .
uv run ruff format --check .
uv run ty check
uv run tach check
uv run pytest tests/unit/ -v
```
Set `LUMEN_TEST_DATABASE_URL` to a disposable PostgreSQL `19` database and run `uv run pytest tests/ -v` for full integration & security suites. Never run `REPACK (CONCURRENTLY)` inside an open transaction block.

## Non-Negotiable Engineering Invariants
1. Keep this public repository 100% free of secrets, private host/Tailscale IPs, personal account IDs, or rendered `.mp4`/`.wav` artifacts.
2. Enforce `isinstance(v, bool)` on every gate/policy boolean (`require_strict_bool`) and fail closed when `LUMEN_DATABASE_URL` or `>=32`-char `LUMEN_JWT_SECRET` is unset.
3. Enforce server-side human gate walls: agent/worker JWTs never hold `human:*` scopes and gated tools stay hidden from `/mcp` `tools/list`.
4. Maintain strict billing-boundary isolation (`Mode B` never spills silently to `Mode A`), inverted fault classification (unseen upstream errors -> `FaultDomain.INFRA`), and total-attachment media proxy caps (`<= 16 MiB`).
5. Fence every worker completion by `(lease_owner, lease_epoch)` (`409 Conflict` on stale epoch), hash-bind deliverable QA digests, redact secrets in structured logs, and block AI/tool attribution (`AI_ATTRIBUTION_RE`) in public deliverable text/metadata.
