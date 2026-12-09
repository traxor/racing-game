# Multiplayer server image for Fly.io (fly.toml). The server is pre-bundled into one plain-JS file (dist-server/server.mjs,
# scripts/build-server.mjs), so the runtime image needs only Node: a cold start is Node startup, not a Vite SSR load of
# the TypeScript sources. The browser client is not in this image: it is deployed to Cloudflare Pages.
FROM node:24-slim AS build

RUN mkdir /app && chown node:node /app
WORKDIR /app
USER node

COPY --chown=node:node package.json package-lock.json .npmrc ./
RUN npm ci --no-audit --no-fund

COPY --chown=node:node tsconfig.json vite.config.ts index.html ./
COPY --chown=node:node src ./src
COPY --chown=node:node scripts ./scripts
# .git is not in the build context: CI passes the commit (flyctl deploy --build-arg GIT_SHA=...).
ARG GIT_SHA
ENV GIT_SHA=$GIT_SHA
RUN npm run build:server

FROM node:24-slim

RUN mkdir /app && chown node:node /app
WORKDIR /app
USER node

COPY --from=build --chown=node:node /app/dist-server ./dist-server

ENV HOST=0.0.0.0 \
    PORT=8080
EXPOSE 8080

# Never add --debug here: behind Fly's proxy the debug channel's loopback trust check means nothing.
CMD ["node", "--enable-source-maps", "dist-server/server.mjs"]
