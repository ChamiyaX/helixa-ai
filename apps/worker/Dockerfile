# syntax=docker/dockerfile:1
# Helixa AI worker (BullMQ jobs). Build from the repository root:
#   docker build -f apps/worker/Dockerfile -t helixa-worker:<git sha> .
# The image holds no configuration; every setting comes from the environment.

FROM node:24-slim AS build
WORKDIR /repo
COPY . .
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
RUN npm run build -w @helixa/worker

# Runtime dependencies left out of the bundle (bullmq, ioredis, postgres, pino),
# installed from the lockfile without dev tools.
FROM node:24-slim AS deps
WORKDIR /repo
COPY --from=build /repo/package.json /repo/package-lock.json ./
COPY --from=build /repo/apps/worker/package.json apps/worker/
COPY --from=build /repo/packages packages
RUN --mount=type=cache,target=/root/.npm \
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund -w @helixa/worker

FROM node:24-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    WORKER_HEALTH_HOST=0.0.0.0 \
    WORKER_HEALTH_PORT=8081
RUN echo '{"private":true,"type":"module"}' > package.json
COPY --from=deps /repo/node_modules ./node_modules
COPY --from=build /repo/apps/worker/dist ./dist
USER node
EXPOSE 8081
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8081/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
