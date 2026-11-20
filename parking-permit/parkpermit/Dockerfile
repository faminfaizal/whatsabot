# Parking permit bot + admin page, one container on port 5100.
# Own WhatsApp number, own SQLite file. Chromium renders the PDF letters.
# Build context: parking-permit/parkpermit (docker compose does that).

FROM node:22-bookworm-slim AS deps
# Use Node's bundled CA roots to bootstrap verified HTTPS on the slim image.
RUN node -e "require('fs').writeFileSync('/tmp/apt-ca.pem', require('tls').rootCertificates.join('\n') + '\n')" \
 && sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
 && apt-get -o Acquire::https::CAInfo=/tmp/apt-ca.pem -o APT::Update::Error-Mode=any update \
 && apt-get -o Acquire::https::CAInfo=/tmp/apt-ca.pem install -y --no-install-recommends git ca-certificates python3 make g++ \
 && rm -f /tmp/apt-ca.pem \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    TZ=Asia/Kuala_Lumpur \
    PERMIT_HOST=0.0.0.0 \
    PERMIT_PORT=5100 \
    PERMIT_DATA_DIR=/data \
    CHROME_PATH=/usr/bin/chromium
# Chromium + fonts (Liberation = Arial metrics, so the letter lays out like the Windows preview)
RUN node -e "require('fs').writeFileSync('/tmp/apt-ca.pem', require('tls').rootCertificates.join('\n') + '\n')" \
 && sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
 && apt-get -o Acquire::https::CAInfo=/tmp/apt-ca.pem -o APT::Update::Error-Mode=any update \
 && apt-get -o Acquire::https::CAInfo=/tmp/apt-ca.pem install -y --no-install-recommends ca-certificates chromium fonts-liberation fonts-noto-core \
 && rm -f /tmp/apt-ca.pem \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY package.json ./
COPY *.js ./
COPY admin/ admin/
RUN rm -f *.test.js ecosystem.config.js \
 && mkdir -p /data && chown -R node:node /data
USER node
EXPOSE 5100
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:5100/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
