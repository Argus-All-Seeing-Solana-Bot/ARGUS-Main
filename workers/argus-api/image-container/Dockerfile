FROM node:26.7.0-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY server/src/api-policy.ts server/src/api-request.ts server/src/hash-distance.ts server/src/image-processing.ts server/src/imaging.ts ./server/src/
COPY workers/argus-api/src/image-protocol.ts ./workers/argus-api/src/
COPY workers/argus-api/image-container/server.ts ./workers/argus-api/image-container/

USER node
EXPOSE 8080
CMD ["node", "--max-old-space-size=256", "workers/argus-api/image-container/server.ts"]
