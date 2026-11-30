# Se construye desde la raíz del repo: docker build -f apps/api/Dockerfile .
FROM node:22-alpine AS build
WORKDIR /repo
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --filter @nodaria/connect-api...
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @nodaria/connect-api build

# Imagen final: un único fichero empaquetado + migraciones, sin node_modules ni código fuente.
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
RUN addgroup -S connect && adduser -S connect -G connect
COPY --from=build /repo/apps/api/dist ./
USER connect
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=3s CMD wget -qO- http://127.0.0.1:4000/health || exit 1
CMD ["node", "index.js"]
