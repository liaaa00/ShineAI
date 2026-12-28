FROM node:20-alpine
WORKDIR /app

COPY deploy/remote-relay/package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund

COPY deploy/remote-relay/server.mjs ./server.mjs
COPY deploy/remote-relay/update-mirror.mjs ./update-mirror.mjs
COPY src/remote-mobile ./public

ENV HOST=0.0.0.0
ENV PORT=8765
EXPOSE 8765

USER node
CMD ["node", "server.mjs"]
