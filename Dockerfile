FROM node:22-slim AS builder

WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.32.1 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/bridge/package.json packages/bridge/
COPY packages/web/package.json packages/web/

RUN pnpm install --frozen-lockfile

COPY packages/ packages/
RUN pnpm --filter @homer/shared build \
 && pnpm --filter @homer/bridge build \
 && pnpm --filter @homer/web build

FROM node:22-slim AS runtime

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0
ENV HOMER_DATA_DIR=/data
ENV HOMER_WEB_DIR=/app/packages/web/dist
ENV HOMER_FIRMWARE_DIR=/app/firmware/dist
ENV HOMER_WAKEWORDS_DIR=/app/packages/bridge/wakewords
ENV HOMER_INTEGRATION_DIR=/app/custom_components/homer

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/* \
 && corepack enable && corepack prepare pnpm@10.32.1 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/shared/package.json packages/shared/
COPY packages/bridge/package.json packages/bridge/

RUN pnpm install --prod --frozen-lockfile --filter @homer/bridge...

COPY --from=builder /app/packages/shared/dist packages/shared/dist
COPY --from=builder /app/packages/bridge/dist packages/bridge/dist
COPY packages/bridge/wakewords packages/bridge/wakewords
COPY --from=builder /app/packages/web/dist packages/web/dist
COPY firmware/dist firmware/dist
COPY custom_components/homer custom_components/homer
COPY addon/run.sh /app/run.sh
RUN chmod +x /app/run.sh && mkdir -p /data

EXPOSE 3000
VOLUME ["/data"]

CMD ["/app/run.sh"]
