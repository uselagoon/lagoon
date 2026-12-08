ARG LAGOON_GIT_BRANCH
ARG IMAGE_REPO
ARG UPSTREAM_REPO
ARG UPSTREAM_TAG
# STAGE 1: Loading Image lagoon-node-packages-builder which contains node packages shared by all Node Services
FROM --platform=$BUILDPLATFORM ${IMAGE_REPO:-lagoon}/yarn-workspace-builder AS yarn-workspace-builder

# STAGE 2: compile the service on the native build platform (avoids qemu emulation when building arm64)
FROM --platform=$BUILDPLATFORM yarn-workspace-builder AS build
WORKDIR /app/services/auth-server/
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
WORKDIR /app/services/auth-server/

# Copying the .env.defaults into the Workdir, as the dotenv system searches within the workdir for it
COPY --from=yarn-workspace-builder /app/.env.defaults .

# Making sure we run in production
ENV NODE_ENV=production \
    KEYCLOAK_AUTH_SERVER_CLIENT_SECRET=f605b150-7636-4447-abd3-70988786b330


CMD ["yarn", "start"]
