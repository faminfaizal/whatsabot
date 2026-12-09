# AlphaBot image (tasks T073; PLAN.md §8). Three stages: the Tailwind build, production dependencies, runtime.
# The base image is pinned by digest (node:22-bookworm-slim, looked up 2026-11-21); bump it deliberately, not by tag.
ARG NODE_IMAGE=node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee

# 1. css: the pinned Tailwind CLI compiles the stylesheet. Nothing from this stage but app.css reaches the runtime.
FROM ${NODE_IMAGE} AS css
WORKDIR /build
# Baileys pulls libsignal from GitHub (research W1): git, CA certificates and an SSH-to-HTTPS rewrite, in the build
# stages only. The runtime stage never gets git.
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && git config --global url."https://github.com/".insteadOf ssh://git@github.com/
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund --ignore-scripts
COPY admin ./admin
RUN mkdir -p admin/assets && npm run build:css

# 2. deps: production dependencies only.
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
# Baileys pulls libsignal from GitHub (research W1): git, CA certificates and an SSH-to-HTTPS rewrite, in the build
# stages only. The runtime stage never gets git.
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && git config --global url."https://github.com/".insteadOf ssh://git@github.com/
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund --ignore-scripts

# 3. runtime: the app files, the compiled stylesheet and the production modules, as the unprivileged node user.
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production TZ=Asia/Kuala_Lumpur
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json server.js cli.js migrate.js ./
COPY lib ./lib
COPY seed ./seed
COPY migrations ./migrations
COPY admin ./admin
COPY --from=css /build/admin/assets/app.css ./admin/assets/app.css
USER node
EXPOSE 5200
# Process up and DB answering (FR-035). node -e keeps the image free of curl.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:5200/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server.js"]
