# Naqsh API image (deployment phase; §18.1 "Railway, Docker image"). Build context: repository root.
#   docker build -f apps/api/Dockerfile .      (Railway builds it from railway.json; no local Docker)
#
# - Node 24 (engines), pnpm via Corepack at the pinned version, frozen lockfile.
# - Only the API and its workspace packages are installed; the Prisma CLI stays for `release.js`.
# - PostgreSQL 18 client (pg_dump) from the PGDG repository for the in-process backup (OD-7) and the
#   pre-migration backup (§18.2).
# - Runs as the unprivileged `node` user. No secrets are baked in: every value is a Railway variable.
FROM node:24.16.0-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable && corepack prepare pnpm@12.17.0 --activate

FROM base AS build
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter @naqsh/api... \
 && pnpm --filter @naqsh/api build \
 && pnpm store prune

FROM node:24.16.0-bookworm-slim AS runtime
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-18 \
 && apt-get purge -y curl gnupg && apt-get autoremove -y \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production PG_DUMP=/usr/lib/postgresql/18/bin/pg_dump
# glibc malloc tuning for the 300 MB cap (docs/deployment.md §2). Every sign-in hashes with Argon2id
# (19 MiB, crypto.argon2 on the libuv pool). With glibc's dynamic mmap threshold that buffer is mmapped
# once and then served from per-thread arenas that keep the memory after free, so RSS climbed by
# ~20-30 MB per sign-in until the container stalled at the cap (2026-11-17). A fixed threshold keeps
# every allocation >= 128 KiB on mmap (returned to the OS on free), and two arenas stop the hoarding.
ENV MALLOC_ARENA_MAX=2 MALLOC_MMAP_THRESHOLD_=131072 MALLOC_TRIM_THRESHOLD_=131072
WORKDIR /repo
COPY --from=build --chown=node:node /repo /repo
USER node
WORKDIR /repo/apps/api
EXPOSE 3000
# Memory is sized for the 300 MB container cap (docs/deployment.md §2). About 100 MB of the process
# is outside the V8 heap (code, Prisma/pg, buffers), so the old-space heap gets 128 MB and the young
# generation is kept small. V8 then collects garbage before the container limit is reached, and a
# real exhaustion ends the process at once (Railway restarts it) instead of thrashing at the cap.
# Source maps stay in dist/ for offline mapping; parsing them at runtime costs memory and CPU.
CMD ["node", "--max-old-space-size=128", "--max-semi-space-size=4", "dist/server.js"]
