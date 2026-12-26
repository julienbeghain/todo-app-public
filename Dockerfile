# syntax=docker/dockerfile:1
# The hosted server (ADR-0007): the Next.js app in production mode, as Next's standalone output, on Node 24.
# The settings come from Fly.io secrets at run time (docs/agents/deploy.md); none are baked into the image.
FROM node:24-slim AS build
WORKDIR /app
# pnpm at the version package.json names in "packageManager".
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM node:24-slim
ENV NODE_ENV=production PORT=8080 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
USER node
EXPOSE 8080
# node itself, not pnpm, so the stop signal reaches the server.
CMD ["node", "server.js"]
