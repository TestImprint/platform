# syntax=docker/dockerfile:1.7
# TestImprint API, web app and local Playwright workers.
# Build and start with docker compose up -d --build.

FROM node:22-bookworm-slim AS deps
WORKDIR /app
# Use the same OpenSSL ABI as the runtime for Prisma's native engines.
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY packages ./packages
COPY prisma ./prisma
RUN npm ci --include=dev

FROM deps AS build
ARG VITE_TESTIMPRINT_SOURCE_URL
COPY index.html vite.config.ts postcss.config.mjs tsconfig.json ./
COPY src ./src
COPY public ./public
COPY docs ./docs
# The SDK generates its types from docs/openapi.yaml.
RUN npm run build --workspaces --if-present \
    && npm rebuild --workspace @testimprint/cli \
    && npm run build

# Keep the image version aligned with Playwright in package-lock.json.
FROM mcr.microsoft.com/playwright:v1.59.1-jammy AS runtime
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends git sqlite3 \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    TESTIMPRINT_DEPLOYMENT_MODE=self-hosted \
    PORT=3001 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    DATABASE_URL=file:/data/database/testimprint.db \
    SNAPSHOT_DIR=/data/snapshots \
    SCREENSHOT_DIR=/data/screenshots \
    MOBILE_APP_DIR=/data/mobile-apps \
    TESTIMPRINT_GIT_DIR=/data/git-definitions

# Server execution and migrations use tsx and Prisma from devDependencies.
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/src ./src
COPY --from=build /app/docs ./docs
COPY --from=build /app/package.json /app/package-lock.json /app/tsconfig.json ./
COPY scripts/automation-snapshot.mjs ./scripts/
RUN npm run db:generate \
    && mkdir -p /data/database /data/secrets /data/screenshots /data/snapshots /data/mobile-apps /data/git-definitions \
    && chown -R pwuser /data && chmod 0700 /data/secrets

COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
USER pwuser
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "--import", "tsx", "src/server/start.ts"]
