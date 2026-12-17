# Lumen Studio v2

Containerized, channel-agnostic **Production House** (`Supply & VFX Plane`) that fulfills typed production orders (scripts, 2D/2.5D/3D renders, video generation, compositing, audio mastering, and 3-layer QA) backed by a single PostgreSQL 19 engine and pull-based worker nodes.

## Architecture Highlights

- **Strict Hexagonal Core:** Enforced by `tach.toml` (`domain -> sdk -> infra -> app -> surfaces`, plus isolated `lumen_node` worker client).
- **Single-Engine PG19 Control Plane:** PostgreSQL 19 handles ACID domain state, `SKIP LOCKED` priority job/task dispatch, `LISTEN/NOTIFY` streaming, resource gates, cost ledgers, and native `REPACK`. Zero Redis.
- **2-Plane Ecosystem:** Cleanly decoupled from channel scheduling, Creative Bibles, and multi-platform distribution (`lumen-social`).
- **Build & Runtime Split:** Local unit checks on dev workstation, official Linux `x86_64` container builds in GitHub Actions -> GHCR, and lean Compose execution (`UID 10001`, non-root) on Pinwheel.

## Local Development (`uv` + Python 3.15)

```powershell
uv sync --python 3.15
uv run ruff check .
uv run ruff format --check .
uv run ty check
uv run tach check
uv run pytest tests/unit/ -v
```

For real PostgreSQL 19 integration tests:

```powershell
$env:LUMEN_TEST_DATABASE_URL = "postgresql+psycopg://postgres:postgres@127.0.0.1:5432/lumen_studio_test"
uv run pytest tests/ -v
```

## Docker Compose Stack

```bash
cp .env.example .env
# Edit .env with real local secrets
docker compose up -d
docker compose exec studio-api alembic upgrade head
curl -fsS http://127.0.0.1:8795/readyz
```
