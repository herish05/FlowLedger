# syntax=docker/dockerfile:1.7
# Production images for the API and the worker. Build from the repository root:
#   docker build -f infrastructure/docker/Dockerfile --target api -t flowledger-api .
#   docker build -f infrastructure/docker/Dockerfile --target worker -t flowledger-worker .
ARG NODE_VERSION=22.20.0

FROM node:${NODE_VERSION}-alpine AS base
RUN npm install -g pnpm@12.23.0 && apk add --no-cache tini
WORKDIR /repo

FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm build:packages \
 && pnpm --filter @flowledger/messaging run build \
 && pnpm --filter @flowledger/api run build \
 && pnpm --filter @flowledger/worker run build
# Self-contained production folders (workspace packages copied in, dev dependencies left out).
RUN pnpm --filter @flowledger/api deploy --legacy --prod /out/api \
 && pnpm --filter @flowledger/worker deploy --legacy --prod /out/worker

FROM base AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out/api ./
# Attachment storage (mount a persistent, backed-up volume here).
RUN mkdir -p /app/var/uploads && chown -R node:node /app/var
ENV STORAGE_DIR=/app/var/uploads
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:4000/api/v1/health || exit 1
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/main.js"]

FROM base AS worker
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out/worker ./
USER node
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/main.js"]

# One-shot migration job (runs as the database owner, never as the app role).
FROM api AS migrate
CMD ["node", "node_modules/@flowledger/database/dist/migrate.js"]
