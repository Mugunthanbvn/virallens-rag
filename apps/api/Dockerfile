FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
# Installs dev dependencies too: tsx runs the TypeScript sources at runtime.
RUN npm ci --workspace apps/api --no-audit --no-fund
COPY apps/api apps/api
WORKDIR /app/apps/api
USER node
EXPOSE 4000
# node is PID 1 (not npm), so it receives SIGTERM and shuts down cleanly.
# The compose `migrate` service runs: node --import tsx src/db/migrate.ts
CMD ["node", "--import", "tsx", "src/server.ts"]
