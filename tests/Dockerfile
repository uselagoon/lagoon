ARG UPSTREAM_REPO
ARG UPSTREAM_TAG
ARG GO_VERSION=1.26

FROM --platform=linux/amd64 golang:${GO_VERSION}-alpine AS builder
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd ./cmd
COPY e2e ./e2e

ARG TARGETOS
ARG TARGETARCH

RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go test -c -tags e2e -o /out/e2e.test ./e2e \
    && CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build -o /out/admin-token ./cmd/admin-token

FROM ${UPSTREAM_REPO:-uselagoon}/commons:${UPSTREAM_TAG:-latest}

RUN apk add --no-cache \
      bash \
      git \
      openssh-client \
      rsync

ENV KUBECTL_VER=v1.31.0
ARG TARGETARCH
RUN curl -s -LO "https://dl.k8s.io/release/$KUBECTL_VER/bin/linux/${TARGETARCH}/kubectl" \
    && curl -s -LO "https://dl.k8s.io/$KUBECTL_VER/bin/linux/${TARGETARCH}/kubectl.sha256" \
    && echo "$(cat kubectl.sha256)  kubectl" | sha256sum -c \
    && chmod +x kubectl \
    && mv kubectl /usr/local/bin/kubectl \
    && rm kubectl.sha256

RUN git config --global user.email "deploytest@lagoon.sh" && git config --global user.name deploytest

COPY --from=builder /out/e2e.test /usr/local/bin/e2e.test
COPY --from=builder /out/admin-token /usr/local/bin/admin-token
COPY files /e2e/files
COPY entrypoint.sh /

ENV SSH_AUTH_SOCK=/tmp/ssh-agent \
    KEYCLOAK_URL=http://keycloak:8080 \
    JWTSECRET=super-secret-string \
    JWTAUDIENCE=api.dev \
    JWTUSER=test-suite \
    E2E_FILES_DIR=/e2e/files

ENTRYPOINT ["/entrypoint.sh"]
CMD exec /bin/bash -c "trap : TERM INT; sleep infinity & wait"
