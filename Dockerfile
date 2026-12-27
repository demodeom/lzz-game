FROM node:24-bookworm-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATA_DIR=/app/data \
    TZ=Asia/Shanghai

WORKDIR /app
RUN mkdir -p /app/data && chown node:node /app /app/data && chmod 0700 /app/data

COPY --chown=node:node package.json package-lock.json ./
USER node
RUN npm ci --omit=dev --no-audit --no-fund

COPY --chown=node:node server.js ./
COPY --chown=node:node src/ ./src/
COPY --chown=node:node public/ ./public/
COPY --chown=node:node views/ ./views/

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + process.env.PORT + '/login').then(response => { if (!response.ok) process.exitCode = 1; }).catch(() => { process.exitCode = 1; });"

CMD ["node", "server.js"]
