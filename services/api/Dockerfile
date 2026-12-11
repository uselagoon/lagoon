ARG LAGOON_GIT_BRANCH
ARG IMAGE_REPO
ARG UPSTREAM_REPO
ARG UPSTREAM_TAG
# STAGE 1: Loading Image lagoon-node-packages-builder which contains node packages shared by all Node Services
FROM --platform=$BUILDPLATFORM ${IMAGE_REPO:-lagoon}/yarn-workspace-builder AS yarn-workspace-builder

# STAGE 2: compile the service on the native build platform (avoids qemu emulation when building arm64)
FROM --platform=$BUILDPLATFORM yarn-workspace-builder AS build
WORKDIR /app/services/api/
COPY . .
RUN yarn check --verify-tree
RUN yarn build

# STAGE 3: specific service Image
FROM ${UPSTREAM_REPO:-uselagoon}/node-22:${UPSTREAM_TAG:-latest}

ARG LAGOON_VERSION
ENV LAGOON_VERSION=$LAGOON_VERSION

# Copying generated node_modules from the first stage
COPY --from=build /app /app

# Setting the workdir to the service, all following commands will run from here
WORKDIR /app/services/api/

# Copying the .env.defaults into the Workdir, as the dotenv system searches within the workdir for it
COPY --from=yarn-workspace-builder /app/.env.defaults .

# Making sure we run in production
ENV NODE_ENV=production \
    LOGSDB_ADMIN_PASSWORD=admin \
    ELASTICSEARCH_URL=http://logs-db-service:9200 \
    KEYCLOAK_API_CLIENT_SECRET=39d5282d-3684-4026-b4ed-04bbc034b61a \
    KEYCLOAK_LAGOON_ADMIN_API_CLIENT_SECRET=3c1f6a0e-7b2d-4e5a-9c84-2f0d1b6e8a47 \
    REDIS_PASSWORD=admin

# The API is not very resilient to sudden mariadb restarts which can happen when the api and mariadb are starting
# at the same time. So we have a small entrypoint which waits for mariadb to be fully ready.
COPY wait-for-mariadb.sh /lagoon/entrypoints/99-wait-for-mariadb.sh


CMD ["node", "-r", "dotenv-extended/config", "dist/index"]
