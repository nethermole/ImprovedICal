# Production image: the Node server (Node built-ins only, so no node_modules)
# plus the app, built beforehand by `npm run build` (deploy.sh does this, so
# VITE_MYTIME_URL from .env.local is baked in). See deploy/k8s/ and deploy.sh.
FROM node:24-alpine

ENV NODE_ENV=production \
    PORT=8080 \
    DIST_DIR=/app/dist \
    LOG_DIR=/data/logs

WORKDIR /app
COPY package.json ./
COPY server/index.js server/
COPY vite/davProxy.js vite/appLog.js vite/
COPY dist/ dist/

# The image's built-in unprivileged user (uid 1000).
USER node
EXPOSE 8080
# node as PID 1 handles SIGTERM itself (server/index.js), so no init wrapper.
CMD ["node", "server/index.js"]
