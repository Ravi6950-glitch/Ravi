# One image, both services. The web storefront and the voice bridge share every
# package under packages/, so building them separately would mean building the
# same tree twice and risking two different versions of the billing code in
# production. Which process runs is decided by the start command.

FROM node:22-slim AS deps
WORKDIR /app
# Only the manifests, so this layer is cached until a dependency actually
# changes — not on every edit to a page.
COPY package.json package-lock.json ./
COPY packages/core/package.json  packages/core/
COPY packages/db/package.json    packages/db/
COPY apps/web/package.json       apps/web/
COPY apps/voice/package.json     apps/voice/
RUN npm ci --omit=dev

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production

COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Never run as root: a bug in a request handler should not be a bug with write
# access to the image. node:22-slim already ships a `node` user.
USER node

# Overridden per service. Left as the web app because that is the one a reader
# is most likely to run by hand.
EXPOSE 3000
CMD ["node", "apps/web/src/server.js"]
