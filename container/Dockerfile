# --- Build stage ---
# Runs on the build host's own architecture: the esbuild bundle is
# platform-independent and runtime-lite installs its own deps, so arm64 need
# not compile under QEMU.
FROM --platform=$BUILDPLATFORM node:22.23.4-slim@sha256:5991875dfb80938dd8a6ba3fe3e96fd04929e70792762b3319d8caadbbe229bc AS builder
WORKDIR /app

RUN --mount=type=cache,target=/root/.npm \
    npm install --global npm@11.21.1 --ignore-scripts --no-audit --fund=false
RUN printf '%s\n' \
    'engine-strict=true' \
    'save-exact=true' \
    'min-release-age=7' \
    > .npmrc
# The build context is the repository root. The agent package links its
# devDependencies @hybridclaw/contracts and @hybridclaw/shared from
# ../packages, which is /packages beside /app; the bundle inlines them, so
# later stages never see them.
COPY container/package.json container/package-lock.json ./
COPY packages/contracts/package.json /packages/contracts/
COPY packages/shared/package.json /packages/shared/
RUN --mount=type=cache,target=/root/.npm \
    npm ci --ignore-scripts
COPY container/scripts/bundle.mjs scripts/
COPY packages/contracts/src/ /packages/contracts/src/
COPY packages/shared/src/ /packages/shared/src/
COPY container/src/ src/
RUN node scripts/bundle.mjs

# --- Runtime base (no LibreOffice) ---
FROM node:22.23.4-slim@sha256:5991875dfb80938dd8a6ba3fe3e96fd04929e70792762b3319d8caadbbe229bc AS runtime-lite

LABEL org.opencontainers.image.source="https://github.com/HybridAIOne/hybridclaw"
LABEL org.opencontainers.image.description="HybridClaw sandboxed agent runtime"

# npm names its debug logs after the wall clock and leaves a V8 compile cache in
# /tmp whose contents vary per run; shipping either hands every layer that runs
# npm a fresh digest on each rebuild.
ENV NPM_CONFIG_LOGS_MAX=0
ENV NODE_DISABLE_COMPILE_CACHE=1

RUN --mount=type=cache,target=/root/.npm \
    npm install --global npm@11.21.1 --ignore-scripts --no-audit --fund=false

RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ripgrep git curl python3 python3-pip python3-venv python-is-python3 unzip file ffmpeg poppler-utils qpdf pandoc \
    build-essential procps

# uv installs the Python versions and project environments coding tasks need;
# Debian's python3 is often older than a repository requires.
COPY --link --from=ghcr.io/astral-sh/uv:0.13.7@sha256:96f40d3904aad8d0bd010539001d36c8e2188b981e1334471a90c4a1d93bb490 /uv /uvx /usr/local/bin/

# Debian's PEP 668 marker makes bare `pip install` fail with
# externally-managed-environment. This image is a disposable sandbox, so the
# marker only blocks agents from installing the Python packages they need at
# runtime; python3-venv above keeps the venv route working too.
ENV PIP_BREAK_SYSTEM_PACKAGES=1

# Agent tool libraries: one lockfile-backed manifest shared with the gateway
# image (container/tools). Agent-written scripts resolve them via NODE_PATH.
COPY container/tools/ /opt/hybridclaw-tools/
RUN --mount=type=cache,target=/root/.cache/pip \
    python3 -m pip install --break-system-packages --require-hashes \
      -r /opt/hybridclaw-tools/requirements.txt
RUN --mount=type=cache,target=/root/.npm \
    cd /opt/hybridclaw-tools \
    && npm ci --ignore-scripts --omit=dev --no-audit --fund=false \
    && rm -f node_modules/.package-lock.json
RUN sh /opt/hybridclaw-tools/install-github-cli.sh

ENV NODE_PATH=/opt/hybridclaw-tools/node_modules:/usr/local/lib/node_modules:/app/node_modules
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

WORKDIR /app

# Hand /app to node before anything is written into it; a trailing `chown -R`
# would copy every installed file into a second layer instead. `--link` copies
# below resolve ownership without passwd, so they name node numerically.
# The skeleton ~/.bash_logout runs whenever a login shell calls exit, and an
# agent command's set -e turns its failing clear_console test into exit 1.
RUN mkdir -p /ms-playwright && chown node:node /app /ms-playwright \
    && rm -f /home/node/.bash_logout

COPY --link --chown=1000:1000 --from=builder /app/.npmrc /app/package.json /app/package-lock.json ./
USER node
# npm stamps the project version into the hidden lockfile, which would give this
# ~400 MB layer a new digest on every release even when no dependency changed.
# Nothing reads it at runtime.
RUN --mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000 \
    npm ci --ignore-scripts --omit=dev \
    && rm -f node_modules/.package-lock.json

# Playwright's system deps need root; the browser itself is installed as node
# so /ms-playwright stays owned by node:node.
#
# apt/dpkg logs and the font and linker caches record the wall clock in their
# contents, which the exporter's timestamp rewrite cannot normalise, so leaving
# them would hand this ~300 MB layer a new digest on every rebuild. Fonts are
# recached against SOURCE_DATE_EPOCH, the mtime the layer is exported with, so
# the cache still validates at runtime.
USER root
RUN DEBIAN_FRONTEND=noninteractive npx playwright install-deps chromium \
    && rm -rf /var/cache/ldconfig/aux-cache \
    && find /var/log -type f -delete \
    && find /usr/share/fonts -exec touch -hd @1704067200 {} + \
    && fc-cache -f -s
USER node
RUN npx playwright install --only-shell chromium
# agent-browser 0.27 does not look inside PLAYWRIGHT_BROWSERS_PATH for the
# headless shell and fails with "Chrome not found"; name it explicitly.
USER root
RUN ln -s "$(find /ms-playwright -type f -name chrome-headless-shell | head -n 1)" \
      /usr/local/bin/chrome-headless-shell \
    && /usr/local/bin/chrome-headless-shell --version
USER node
ENV AGENT_BROWSER_EXECUTABLE_PATH=/usr/local/bin/chrome-headless-shell

COPY --link --chown=1000:1000 --from=builder /app/dist/ dist/

# Declared last: an ARG invalidates every instruction after it, so a version
# bump here would otherwise rebuild the whole runtime stage.
ARG HYBRIDCLAW_VERSION=0.0.0
LABEL org.opencontainers.image.version="${HYBRIDCLAW_VERSION}"

STOPSIGNAL SIGTERM
WORKDIR /workspace
ENTRYPOINT ["node", "/app/dist/index.js"]

# --- Full runtime (with LibreOffice) ---
FROM runtime-lite AS runtime

USER root
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    libreoffice-calc libreoffice-impress libreoffice-writer \
    && rm -rf /var/cache/ldconfig/aux-cache \
    && find /var/log -type f -delete \
    && find /usr/share/fonts -exec touch -hd @1704067200 {} + \
    && fc-cache -f -s
USER node
