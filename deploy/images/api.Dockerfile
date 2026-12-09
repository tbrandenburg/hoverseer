FROM node:24-bookworm-slim
WORKDIR /app
COPY api/package.json api/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY api/a2a.mjs api/auth.mjs api/catalog.mjs api/main.mjs api/mcp.mjs api/runs.mjs api/server.mjs api/workflows-ui.mjs api/workspace.mjs api/execution.mjs api/run-history-index.mjs api/snapshot.mjs ./
COPY api/workflows-ui/ ./workflows-ui/
COPY VERSION /VERSION
USER node
CMD ["node", "main.mjs"]
