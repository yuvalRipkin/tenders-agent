# The same image runs on every host. DEPLOY.md explains how. It holds no key and no data.

# Pinned to one exact image. To update: `docker pull node:22-slim`, then copy the new digest here.
FROM node:22-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS base
WORKDIR /app

FROM base AS dependencies
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod

FROM base
ENV NODE_ENV=production
COPY --from=dependencies /app/node_modules ./node_modules
# Owned by the user that runs it, so it can read files that were cloned as private to their owner.
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node profiles ./profiles
COPY --chown=node:node companies ./companies
# A new volume takes its owner from this folder, so the agent can write to it without being root.
RUN mkdir -p data/documents && chown -R node:node data
USER node
VOLUME /app/data
CMD ["node", "src/cli/schedule.ts"]
