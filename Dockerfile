# The app as one container. The same image runs the background jobs: node scripts/worker.ts.
# Secrets come from the environment at run time, never from the image.
FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# The search model is part of the image, so a running container needs no internet.
RUN for i in 1 2 3 4 5; do MODELS_DIR=/app/models node -e "import('./lib/embeddings.ts').then(m=>m.embedAll(['ready'])).then(v=>process.exit(v?0:1))" && break || sleep 10; done && test -d /app/models/Xenova
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:26-slim
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 STORAGE_DIR=/data/storage MODELS_DIR=/app/models MODELS_OFFLINE=true
WORKDIR /app
COPY --from=build /app/package.json /app/next.config.ts ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/.next ./.next
COPY --from=build /app/models ./models
COPY --from=build /app/data ./data
COPY --from=build /app/lib ./lib
COPY --from=build /app/db ./db
COPY --from=build /app/scripts ./scripts
# Amazon's own certificates, for an encrypted and checked connection to its database.
ADD --chmod=444 https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem ./rds-ca.pem
RUN mkdir -p /data/storage && chown -R node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "node_modules/next/dist/bin/next", "start", "-H", "0.0.0.0", "-p", "3000"]
