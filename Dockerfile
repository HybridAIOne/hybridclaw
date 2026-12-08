# ── Build stage ───────────────────────────────────────────────────────────────
# Runs on the build host's own architecture: esbuild and vite emit
# platform-independent JS, and compiling it under QEMU for arm64 took ~13 of
# the ~17 minutes of a main build (2026-10-01). Install scripts are skipped
# because nothing here loads a native addon; those come from `deps` below.
FROM --platform=$BUILDPLATFORM node:22.23.4-slim@sha256:5991875dfb80938dd8a6ba3fe3e96fd04929e70792762b3319d8caadbbe229bc AS builder

WORKDIR /app

RUN npm install --global npm@11.21.1 --no-audit --fund=false

COPY .npmrc package*.json ./
COPY console/package*.json console/
COPY packages/contracts/package.json packages/contracts/
COPY packages/shared/package.json packages/shared/
RUN npm ci --ignore-scripts
COPY container/package*.json container/
RUN npm --prefix container ci --ignore-scripts

COPY . .
RUN npm run build:console
RUN node scripts/bundle-gateway.mjs
RUN npm --prefix container run build

# ── Production deps ───────────────────────────────────────────────────────────
# Runs per target platform, so better-sqlite3 and node-pty get native addons
# for the image's architecture. Depends only on the lockfiles, so a source
# change reuses it from cache.
FROM node:22.23.4-slim@sha256:5991875dfb80938dd8a6ba3fe3e96fd04929e70792762b3319d8caadbbe229bc AS deps

# better-sqlite3 requires native compilation; node-pty may fall back to it
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

RUN npm install --global npm@11.21.1 --no-audit --fund=false

COPY .npmrc package*.json ./
COPY console/package*.json console/
COPY packages/contracts/package.json packages/contracts/
COPY packages/shared/package.json packages/shared/
COPY scripts/postinstall-container.mjs scripts/
RUN npm ci
RUN find node_modules/node-pty/prebuilds -name spawn-helper -exec chmod 755 {} \; 2>/dev/null || true

COPY container/package*.json container/
RUN npm --prefix container ci

# Prune devDeps in place so the runtime stage copies only production deps.
# Prune must see every workspace manifest: the container workspace's deps stay
# hoisted in the root tree only then, and the host-sandbox browser tools run
# /app/node_modules/.bin/agent-browser. (`npm ci --omit=dev` cannot replace
# this: with container/package.json present, the root postinstall would
# install the container deps a second time.)
# The hidden lockfiles carry the project version, which would give the copied
# node_modules layers a new digest on every release; nothing reads them here.
COPY desktop/package.json desktop/
COPY desktop/support/packaging-anchor/ desktop/support/packaging-anchor/
RUN npm prune --omit=dev \
    && npm --prefix container prune --omit=dev \
    && rm -f node_modules/.package-lock.json \
       container/node_modules/.package-lock.json

# ── Runtime stage ─────────────────────────────────────────────────────────────
FROM node:22.23.4-slim@sha256:5991875dfb80938dd8a6ba3fe3e96fd04929e70792762b3319d8caadbbe229bc AS runtime

ARG TARGETARCH
# 0.14.7 (maintainer diagnosis, 2026-08-23): Signal rejects 0.14.2's final
# linked-device provisioning request with HTTP 409 after accepting the QR.
ARG SIGNAL_CLI_VERSION=0.14.7

# The agent runtime needs root to install packages, manage files, etc.
RUN apt-get update && apt-get install -y --no-install-recommends \
      git \
      curl \
      ca-certificates \
      python3 \
      python3-pip \
      python3-venv \
      python-is-python3 \
      unzip \
      file \
      ffmpeg \
      build-essential \
      procps \
      xauth \
    && rm -rf /var/lib/apt/lists/*

# uv installs the Python versions and project environments coding tasks need;
# Debian's python3 is often older than a repository requires.
COPY --link --from=ghcr.io/astral-sh/uv:0.13.7@sha256:96f40d3904aad8d0bd010539001d36c8e2188b981e1334471a90c4a1d93bb490 /uv /uvx /usr/local/bin/

# Debian's PEP 668 marker makes bare `pip install` fail with
# externally-managed-environment. This image is a disposable sandbox whose
# agent runs as root, so the marker only blocks agents from installing the
# Python packages they need at runtime; python3-venv above keeps the venv
# route working too.
ENV PIP_BREAK_SYSTEM_PACKAGES=1

# Agent tool libraries: one lockfile-backed manifest shared with the standalone
# agent image (container/tools). Cloud host-sandbox deployments execute skills
# in this image, so it carries the same set. Agent-written scripts resolve them
# via NODE_PATH.
ENV NPM_CONFIG_LOGS_MAX=0
COPY container/tools/ /opt/hybridclaw-tools/
RUN --mount=type=cache,target=/root/.cache/pip \
    python3 -m pip install --break-system-packages --require-hashes \
      -r /opt/hybridclaw-tools/requirements.txt
RUN --mount=type=cache,target=/root/.npm \
    cd /opt/hybridclaw-tools \
    && npm ci --ignore-scripts --omit=dev --no-audit --fund=false \
    && rm -f node_modules/.package-lock.json
RUN sh /opt/hybridclaw-tools/install-github-cli.sh

# Browser executables for the host-sandbox worker. The headed launcher owns a
# separate authenticated Xvfb display for the life of each Chrome process.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
ENV AGENT_BROWSER_EXECUTABLE_PATH=/usr/local/bin/chrome-headless-shell
ENV AGENT_BROWSER_HEADED_EXECUTABLE_PATH=/usr/local/bin/hybridclaw-headed-chrome
RUN --mount=type=cache,target=/root/.npm \
    DEBIAN_FRONTEND=noninteractive npx --yes playwright@1.63.0 install-deps chromium \
    && npx --yes playwright@1.63.0 install chromium \
    && ln -s "$(find /ms-playwright -type f -name chrome-headless-shell -print -quit)" \
      "$AGENT_BROWSER_EXECUTABLE_PATH" \
    && chrome="$(find /ms-playwright -type f -name chrome -print -quit)" \
    && test -x "$chrome" \
    && printf '#!/bin/sh\nexec xvfb-run -a -s "-screen 0 1280x720x24 -nolisten tcp" "%s" "$@"\n' \
      "$chrome" > "$AGENT_BROWSER_HEADED_EXECUTABLE_PATH" \
    && chmod 755 "$AGENT_BROWSER_HEADED_EXECUTABLE_PATH" \
    && "$AGENT_BROWSER_EXECUTABLE_PATH" --version \
    && "$AGENT_BROWSER_HEADED_EXECUTABLE_PATH" --version \
    && rm -rf /var/lib/apt/lists/* /var/cache/ldconfig/aux-cache \
    && find /var/log -type f -delete

RUN if [ "${TARGETARCH}" = "amd64" ]; then \
      curl -fsSL \
        "https://github.com/AsamK/signal-cli/releases/download/v${SIGNAL_CLI_VERSION}/signal-cli-${SIGNAL_CLI_VERSION}-Linux-native.tar.gz" \
        -o /tmp/signal-cli.tar.gz \
      && tar -xzf /tmp/signal-cli.tar.gz -C /opt \
      && ln -sf /opt/signal-cli /usr/local/bin/signal-cli \
      && rm -f /tmp/signal-cli.tar.gz \
      && signal-cli --version; \
    else \
      echo "signal-cli native release is not available for TARGETARCH=${TARGETARCH}; use an external signal-cli daemon or sidecar."; \
    fi

# Keep the bundled signal-cli linked identity in the gateway's persistent data
# mount. The system config also makes later bare daemon commands use the same
# account store as the admin QR-link flow.
RUN mkdir -p /etc/signal-cli \
    && printf '%s\n' '{"dataDir":"/workspace/.data/signal-cli"}' \
      > /etc/signal-cli/config.json

WORKDIR /app

# Production deps — copy pre-built from deps
# (better-sqlite3 and node-pty may require native compilation;
# copying from deps avoids needing build tools at runtime)
COPY --link --from=deps /app/package*.json ./
COPY --link --from=deps /app/console/package*.json console/
COPY --link --from=deps /app/node_modules/ node_modules/

# Production deps — container agent
COPY --link --from=deps /app/container/package*.json container/
COPY --link container/tools/package.json container/tools/package.json
COPY --link --from=deps /app/container/node_modules/ container/node_modules/

# The image uses the gateway bundle for every CLI consumer, including the
# package bin and embedded terminal, which both resolve dist/cli.js.
COPY --link --from=builder /app/dist ./dist
COPY --link --from=builder /app/console/dist ./console/dist

# Container agent runtime (host sandbox mode)
COPY --link --from=builder /app/container/dist ./container/dist

# Gateway-served static content from docs/: /about (index.html), /agents
# (agents.html), the /docs markdown site, and shared favicons/images.
# (The /chat and /admin SPA is the console/dist/ bundle copied separately.)
COPY --link docs/ ./docs/

# Runtime templates and skills
COPY --link templates/ ./templates/
COPY --link skills/ ./skills/
COPY --link community-skills/ ./community-skills/
# Bundled plugin sources, so `hybridclaw plugin install <id>` works in the
# image; their dependencies are fetched only when installed. `.dockerignore`
# admits exactly the plugins package.json `files` ships (a test enforces it).
COPY --link plugins/ ./plugins/
COPY --link SECURITY.md TRUST_MODEL.md ./

EXPOSE 9090

ENV HYBRIDCLAW_DATA_DIR=/workspace/.data
ENV NODE_PATH=/opt/hybridclaw-tools/node_modules:/usr/local/lib/node_modules:/app/node_modules:/app/container/node_modules
# Operators must set HYBRIDCLAW_ACCEPT_TRUST=true at runtime to accept the
# security trust model in headless mode (e.g. docker run -e HYBRIDCLAW_ACCEPT_TRUST=true).
RUN mkdir -p /workspace/.data
# Agents and bundled skills call `hybridclaw ...` from the shell.
RUN printf '#!/bin/sh\nexec node /app/dist/cli.js "$@"\n' > /usr/local/bin/hybridclaw \
  && chmod 755 /usr/local/bin/hybridclaw

# HOME lives on the data volume so user-level installs (uv Pythons, pip --user,
# npm prefixes, tool config) survive container recreation. The volume hides
# image content at that path, so the entrypoint creates it on every start.
ENV HOME=/workspace/.data/home
RUN printf '#!/bin/sh\nmkdir -p -m 700 "$HOME"\nexec docker-entrypoint.sh "$@"\n' \
    > /usr/local/bin/hybridclaw-entrypoint \
  && chmod 755 /usr/local/bin/hybridclaw-entrypoint
ENTRYPOINT ["hybridclaw-entrypoint"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:9090/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/cli.js", "gateway", "start", "--foreground"]
