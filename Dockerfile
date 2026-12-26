# One image for the app, the worker and the chat server. Compose starts it with different commands.
FROM node:26-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/* \
  && npm install -g pnpm@12.21.0
WORKDIR /app

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY prisma ./prisma
RUN DATABASE_OWNER_URL=postgresql://build pnpm install --frozen-lockfile
COPY . .
RUN SKIP_TYPE_CHECK=1 DATABASE_OWNER_URL=postgresql://build pnpm build && rm -rf .next/cache && pnpm prune --prod --ignore-scripts

FROM base
ENV NODE_ENV=production
COPY --from=build --chown=node:node /app /app
USER node
EXPOSE 4700
CMD ["pnpm", "start"]
