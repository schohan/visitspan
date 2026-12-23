# Control plane image.
#
# The Astro build serves the site. Seed and the reporting worker stay as
# TypeScript entry points, so the image keeps the workspace install (including
# tsx) and the source tree. mongodb-memory-server is a test dependency; skip
# its binary download.
#
# Recordings are not copied into the image. Compose mounts one host directory
# at the same absolute paths in this image and the execution plane, because
# those paths are what MongoDB stores.

FROM node:24.24.0-bookworm-slim

RUN apt-get update \
 && apt-get install --yes --no-install-recommends ca-certificates curl ffmpeg \
 && rm -rf /var/lib/apt/lists/* \
 && npm install --global pnpm@10.33.0 \
 && test "$(pnpm --version)" = "10.33.0"

WORKDIR /app

ENV CI=1
ENV MONGOMS_DISABLE_POSTINSTALL=1

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/control-plane/package.json apps/control-plane/package.json
RUN pnpm install --frozen-lockfile

COPY apps/control-plane/astro.config.mjs apps/control-plane/tsconfig.json apps/control-plane/
COPY apps/control-plane/src apps/control-plane/src
# Public site content and plans. Edited as JSON; read at request time, not build time.
COPY apps/control-plane/config apps/control-plane/config
RUN pnpm --filter @visitspan/control-plane build

WORKDIR /app/apps/control-plane

# Defaults only. Compose sets PORT from CP_PORT in the env file.
ENV HOST=0.0.0.0
ENV PORT=3000
ENV NODE_ENV=production

EXPOSE 3000

CMD ["node", "--import", "tsx", "src/server.ts"]
