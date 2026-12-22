FROM node:20-bookworm-slim AS deps
WORKDIR /app
# build-essential + python3 are a fallback for better-sqlite3's node-gyp
# rebuild if no prebuilt binary matches the image's arch/libc.
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json* ./
RUN npm install --omit=dev

FROM node:20-bookworm-slim AS runtime
WORKDIR /app
# git is a runtime dependency, not a build-time one: server.js shells out
# to the real `git` binary (http-backend, ls-tree, show, log) on every
# clone/push/browse request.
RUN apt-get update && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/* \
    && git --version

COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY server.js ./
COPY src ./src
COPY public ./public

# Bare repos, the sqlite db, and the session secret all live here. Mount
# a volume at this path or every push and every account vanishes on
# redeploy/restart.
RUN mkdir -p /app/data/repos

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

CMD ["node", "server.js"]
