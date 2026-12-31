# The API as it runs for real: only what it needs, copied in, and nothing mounted but the uploads.
#   api    the server
#   setup  runs once before it: the tables, the admin and the demo music
# The website has its own Dockerfile, in the Frontend repository.
FROM node:22-alpine AS node
RUN apk upgrade --no-cache
WORKDIR /app

FROM node AS modules
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --ignore-scripts \
  # sharp comes for several systems. Only the one for Alpine is used.
  && rm -rf node_modules/@img/*-linux-x64 node_modules/@img/*-linux-arm64 node_modules/@img/*wasm32

# The demo songs are written here, note by note
FROM modules AS demo
RUN apk add --no-cache ffmpeg
COPY docker/demo ./docker/demo
RUN node docker/demo/make.js /files

FROM node AS api
LABEL org.opencontainers.image.title="Streamflow: the API" org.opencontainers.image.source="https://github.com/Stream-Flow-App/Backend" org.opencontainers.image.licenses="LicenseRef-All-Rights-Reserved"
ENV NODE_ENV=production
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn*
COPY --from=modules /app/node_modules ./node_modules
COPY package.json app.js server.js swagger.yaml ./
COPY _docs ./_docs
COPY public ./public
COPY config ./config
COPY controllers ./controllers
COPY db ./db
COPY middlewares ./middlewares
COPY models ./models
COPY routes ./routes
COPY utils ./utils
COPY validators ./validators
COPY --chmod=755 docker/keys.sh docker/with-keys.sh /usr/local/bin/
RUN mkdir -p uploads/audio uploads/profiles && chown -R node:node uploads
USER node
ENTRYPOINT ["with-keys.sh"]
CMD ["node", "server.js"]
HEALTHCHECK --interval=10s --start-period=60s --start-interval=1s CMD ["wget", "-qO-", "http://127.0.0.1:3000/health"]

FROM api AS setup
LABEL org.opencontainers.image.title="Streamflow: tables, admin and demo music"
COPY docker/setup.js ./docker/setup.js
COPY docker/demo/catalogue.js ./docker/demo/catalogue.js
COPY --from=demo /files ./docker/demo/files
CMD ["node", "docker/setup.js"]
HEALTHCHECK NONE
