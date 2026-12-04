# Whap mock WhatsApp Cloud API, for local VisitSpan testing.
#
# Why this file exists
# --------------------
# https://github.com/fdarian/whap ships source and its own Dockerfile, but no
# image on a registry. `docker pull whap` fails with "pull access denied".
# This file clones that repo during the build and produces a local image.
# whap.sh tags the result whap:latest and starts it.
#
# The runtime matches upstream's production stage: a compiled binary on
# debian:bookworm-slim, the mock API on port 3010, templates at /app/templates.
#
# Build
#   docker build --tag whap:latest .
#   docker build --build-arg WHAP_REF=main --build-arg BUN_VERSION=1.3.14 --tag whap:latest .
#
# Run (whap.sh does this, and points the webhook at the VisitSpan host)
#   docker run -d --name whap -p 3010:3010 \
#     --add-host host.docker.internal:host-gateway \
#     -e WEBHOOK_URL='621234567891:http://host.docker.internal:4321/api/webhooks/whatsapp' \
#     -e WEBHOOK_SECRET='visitspan-whap-local' \
#     whap:latest server
#
# From inside the container, localhost is the container. host.docker.internal
# is the machine running VisitSpan. WEBHOOK_SECRET must match
# REPORTING_WHATSAPP_APP_SECRET. WEBHOOK_URL maps the simulated business
# number (also REPORTING_WHATSAPP_PHONE_ID) to VisitSpan's webhook.
#
# Stages
#   source — clone fdarian/whap
#   build  — install from bun.lock and compile /app/dist/whap
#   final  — copy the binary and templates onto a slim image

# Whap's package.json requires bun >= 1.3.14 (packageManager bun@1.3.14).
ARG BUN_VERSION=1.3.14

# -----------------------------------------------------------------------------
# Stage 1: source
# Clone Whap inside the build so this directory does not vendor the upstream
# tree. WHAP_REF is a branch, tag, or commit. A new ref still needs
# --no-cache, because Docker caches the clone layer while the instruction
# text stays the same.
#
# The oven/bun image runs as the user bun, which cannot apt-get. Switch to
# root, install git, then clone. ca-certificates is required for HTTPS.
# -----------------------------------------------------------------------------
FROM oven/bun:${BUN_VERSION} AS source

USER root
RUN apt-get update \
 && apt-get install --yes --no-install-recommends ca-certificates git \
 && rm --recursive --force /var/lib/apt/lists/*

WORKDIR /src
ARG WHAP_REF=main
RUN git clone --depth 1 --branch "${WHAP_REF}" https://github.com/fdarian/whap.git .

# -----------------------------------------------------------------------------
# Stage 2: build
# Install locked dependencies before copying the rest of the tree so a source
# change does not repeat the install. `bun run build` compiles src/index.ts
# to dist/whap, a binary that embeds the Bun runtime. The final image does
# not install Bun.
#
# --frozen-lockfile fails the build when bun.lock and package.json disagree.
# --ignore-scripts skips package postinstall scripts.
# -----------------------------------------------------------------------------
FROM oven/bun:${BUN_VERSION} AS build

WORKDIR /app
COPY --from=source /src/package.json /src/bun.lock ./
RUN bun install --frozen-lockfile --ignore-scripts
COPY --from=source /src ./
RUN bun run build

# -----------------------------------------------------------------------------
# Stage 3: final
# Runtime image. ca-certificates lets the server call HTTPS webhooks. curl is
# only used by the HEALTHCHECK against GET /health.
#
# The process runs as uid/gid 1001 (user whap), not root. 1001 avoids the
# common system users on the base image.
#
# ENTRYPOINT is /app/whap, so `docker run whap:latest server` is
# `/app/whap server`. Whap resolves ./templates from the working directory
# /app, which is why the templates directory is copied to /app/templates.
# A volume mounted on /app/templates replaces those files. An empty mount
# hides the templates shipped in the image; whap.sh mounts only when
# ./templates exists on the host.
# -----------------------------------------------------------------------------
FROM debian:bookworm-slim AS final

RUN apt-get update \
 && apt-get install --yes --no-install-recommends ca-certificates curl \
 && rm --recursive --force /var/lib/apt/lists/*

RUN groupadd --gid 1001 whap \
 && useradd --uid 1001 --gid whap --no-create-home --shell /usr/sbin/nologin whap

WORKDIR /app
COPY --from=build --chown=whap:whap /app/dist/whap ./whap
COPY --from=build --chown=whap:whap /app/templates ./templates

USER whap
EXPOSE 3010

HEALTHCHECK --interval=10s --timeout=5s --start-period=15s --retries=3 \
 CMD curl --fail --silent http://localhost:3010/health || exit 1

ENTRYPOINT ["/app/whap"]
CMD ["server"]
