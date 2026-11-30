# Servidor MCP de demostración. Desde la raíz: docker build -f packages/demo-mcp/Dockerfile .
FROM node:22-alpine
WORKDIR /repo
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/demo-mcp/package.json packages/demo-mcp/
RUN pnpm install --frozen-lockfile --filter @nodaria/demo-mcp
COPY packages/demo-mcp packages/demo-mcp
WORKDIR /repo/packages/demo-mcp
ENV HOST=0.0.0.0 PORT=4200
USER node
EXPOSE 4200
CMD ["npx", "tsx", "src/server.ts"]
