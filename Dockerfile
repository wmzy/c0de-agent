FROM node:22-bookworm-slim AS builder

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

RUN corepack enable && corepack prepare pnpm@11 --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY scripts/postinstall.mjs ./scripts/postinstall.mjs
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build && pnpm build:web

FROM node:22-bookworm-slim AS runtime

RUN groupadd --system c0de \
  && useradd --system --gid c0de --create-home --home-dir /home/c0de c0de \
  && mkdir -p /data \
  && chown -R c0de:c0de /data

WORKDIR /app

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dist-web ./dist-web
COPY --from=builder /app/drizzle ./drizzle
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json

ENV NODE_ENV=production \
  C0DE_DB_DIR=/data/pglite \
  C0DE_CONFIG_DIR=/data/config

USER c0de

EXPOSE 7310
VOLUME ["/data"]

ENTRYPOINT ["node", "dist/cli/index.js"]
CMD ["serve", "--host", "0.0.0.0"]
