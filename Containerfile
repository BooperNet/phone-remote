# Build stage: compile the server and bundle the web client.
FROM docker.io/library/node:26-alpine@sha256:0b8e30cad39525bc7475b098af04fae90f37a981945a51bc129288087ec9129f AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.server.json vite.config.ts ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# Runtime stage: production deps and build output only.
FROM docker.io/library/node:26-alpine@sha256:0b8e30cad39525bc7475b098af04fae90f37a981945a51bc129288087ec9129f
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=10001:10001 /src/node_modules ./node_modules
COPY --from=build --chown=10001:10001 /src/dist ./dist
COPY --chown=10001:10001 package.json ./
USER 10001:10001
EXPOSE 8080 8765
CMD ["node", "dist/server/server/main.js"]
