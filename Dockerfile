FROM node:22-slim AS web-build
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.13.7 /uv /uvx /bin/
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8000
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev
COPY server/ ./server/
COPY data/ ./data/
COPY --from=web-build /app/web/dist ./web/dist
CMD ["sh", "-c", "exec .venv/bin/uvicorn app.main:app --app-dir server --host 0.0.0.0 --port \"$PORT\""]
