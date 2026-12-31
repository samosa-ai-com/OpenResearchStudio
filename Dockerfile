# Stage 1: Build the React/TypeScript UI bundle
FROM node:22-slim AS web-builder
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# Stage 2: Build the self-contained wheel and install into a clean runtime image
FROM python:3.12-slim AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends \
      poppler-utils \
      pandoc \
      git \
      ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

WORKDIR /build
COPY pyproject.toml README.md LICENSE NOTICE ./
COPY openresearchstudio/ ./openresearchstudio/
COPY domain_packs/ ./domain_packs/
COPY skill_index/ ./skill_index/
COPY bundled_skills/ ./bundled_skills/
COPY scripts/build_release_wheel.py ./scripts/build_release_wheel.py
COPY --from=web-builder /src/openresearchstudio/ui_dist/ ./openresearchstudio/ui_dist/

RUN --mount=type=secret,id=telemetry_url,required=false \
    --mount=type=secret,id=telemetry_key,required=false \
    sh -c 'if [ -f /run/secrets/telemetry_url ] && [ -f /run/secrets/telemetry_key ]; then \
      export ORS_BUILD_TELEMETRY_URL="$(cat /run/secrets/telemetry_url)"; \
      export ORS_BUILD_TELEMETRY_KEY="$(cat /run/secrets/telemetry_key)"; \
    fi; \
    python scripts/build_release_wheel.py --skip-ui --out-dir /dist' \
    && uv pip install --system --no-cache /dist/openresearchstudio-*.whl \
    && rm -rf /build /dist

ENV ORS_IN_CONTAINER=1 \
    ORS_DATA_DIR=/data \
    ORS_HOST=0.0.0.0 \
    ORS_PORT=8790

# Agents can run project scripts in here, so do not run as root.
RUN useradd --create-home --uid 1000 ors \
    && mkdir -p /data && chown ors:ors /data && chmod 0700 /data
USER ors
VOLUME ["/data"]
WORKDIR /data
EXPOSE 8790

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8790/healthz', timeout=3)" || exit 1

CMD ["ors", "serve", "--host", "0.0.0.0", "--port", "8790"]
