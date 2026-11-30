# KathaBarta: static PWA + Cloudflare Worker API, run on plain Node.
# No npm install: server.js and worker.js use only Node built-ins.
FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0

WORKDIR /app

# package.json only for "type": "module"; never served (see .assetsignore).
COPY --chown=node:node package.json .assetsignore server.js worker.js ./
COPY --chown=node:node index.html voice-test.html styles.css app.js sw.js \
     manifest.json kathabarta-glass-mark.svg ./
COPY --chown=node:node public ./public

USER node
EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/api/health >/dev/null || exit 1

CMD ["node", "server.js"]
