# syntax=docker/dockerfile:1
# Deir's office in server mode: accounts and sessions, the dashboard and the API on port 4417, all state
# (deir.db, avatars, logs) in /data. Server mode only: the image does not run agents.
#   docker build -t deir .
#   docker run -d -p 4417:4417 -v deir-data:/data deir
# Node 24 (node:sqlite needs 22.13 or later), pinned; bump the tag and the digest together.
ARG NODE_IMAGE=node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202

# 1. Build every package and the dashboard.
FROM ${NODE_IMAGE} AS build
WORKDIR /src
COPY . .
RUN npm ci --no-audit --no-fund && npm run build

# 2. Runtime dependencies only: the CLI and what it loads (core, adapters, server), no dev tools, no web deps.
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY --from=build /src/package.json /src/package-lock.json ./
COPY --from=build /src/packages/core/package.json packages/core/
COPY --from=build /src/packages/adapters/package.json packages/adapters/
COPY --from=build /src/packages/cli/package.json packages/cli/
COPY --from=build /src/apps/server/package.json apps/server/
COPY --from=build /src/apps/web/package.json apps/web/
COPY --from=build /src/tests/package.json tests/
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund -w deir-cli && npm cache clean --force

# 3. The image: built files and runtime dependencies, run as the unprivileged "node" user.
FROM ${NODE_IMAGE}
ENV NODE_ENV=production \
    DEIR_HOME=/data \
    DEIR_OFFICE_PORT=4417
WORKDIR /app
COPY --from=deps /app ./
COPY --from=build /src/packages/core/dist packages/core/dist
COPY --from=build /src/packages/core/templates packages/core/templates
COPY --from=build /src/packages/core/data packages/core/data
COPY --from=build /src/packages/adapters/dist packages/adapters/dist
COPY --from=build /src/packages/cli/dist packages/cli/dist
COPY --from=build /src/apps/server/dist apps/server/dist
COPY --from=build /src/apps/server/public apps/server/public
COPY --from=build /src/apps/server/web-dist apps/server/web-dist
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 4417
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=2s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.DEIR_OFFICE_PORT||4417)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# Behind a reverse proxy (see compose.yaml) also set DEIR_TRUST_PROXY=1.
ENTRYPOINT ["node", "packages/cli/dist/main.js"]
CMD ["office", "--mode", "server", "--host", "0.0.0.0"]
