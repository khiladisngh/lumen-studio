# syntax=docker/dockerfile:1.10

FROM node:24-slim AS web-builder

WORKDIR /web

RUN corepack enable && corepack prepare pnpm@12.4.1 --activate

COPY web/package.json web/pnpm-workspace.yaml web/pnpm-lock.yaml ./
COPY web/packages/design-system/package.json ./packages/design-system/
COPY web/apps/console/package.json ./apps/console/
RUN pnpm install --frozen-lockfile

COPY web ./
RUN pnpm --filter @lumen/console build


FROM ghcr.io/astral-sh/uv:python3.15-trixie-slim AS builder

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=0 \
    UV_PYTHON_PREFERENCE=only-system

WORKDIR /app

COPY pyproject.toml uv.lock README.md ./
COPY plugins/integration-lumen-social/pyproject.toml ./plugins/integration-lumen-social/
COPY plugins/studio-faceless/pyproject.toml ./plugins/studio-faceless/
RUN uv sync --frozen --no-install-workspace --no-dev

COPY src ./src
COPY plugins ./plugins
COPY migrations ./migrations
COPY alembic.ini ./
RUN uv sync --frozen --no-dev --no-editable


FROM python:3.15-slim AS runtime

RUN groupadd --gid 10001 lumen \
    && useradd --uid 10001 --gid 10001 --create-home --home-dir /home/lumen --shell /usr/sbin/nologin lumen \
    && mkdir -p /var/lib/lumen/cas /app /app/web/dist \
    && chown -R 10001:10001 /var/lib/lumen /app

WORKDIR /app

COPY --from=builder --chown=10001:10001 /app/.venv /app/.venv
COPY --from=builder --chown=10001:10001 /app/migrations /app/migrations
COPY --from=builder --chown=10001:10001 /app/alembic.ini /app/alembic.ini
COPY --from=web-builder --chown=10001:10001 /web/apps/console/dist /app/web/dist

ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    LUMEN_BLOB_ROOT="/var/lib/lumen/cas" \
    LUMEN_WEB_DIST_DIR="/app/web/dist"

USER 10001

EXPOSE 8795

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8795/healthz', timeout=3)"]

CMD ["uvicorn", "lumen_studio.surfaces.api.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8795"]
