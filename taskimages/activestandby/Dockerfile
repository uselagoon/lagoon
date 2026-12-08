# Build the binary
FROM --platform=linux/amd64 golang:1.25-alpine3.22 AS builder

COPY . /go/src/github.com/uselagoon/lagoon/taskimages/activestandby/
WORKDIR /go/src/github.com/uselagoon/lagoon/taskimages/activestandby/

ARG TARGETOS
ARG TARGETARCH

# Build
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build -o taskrunner .

# Use distroless as minimal base image to package the binary
# Refer to https://github.com/GoogleContainerTools/distroless for more details
FROM gcr.io/distroless/static:nonroot
WORKDIR /
COPY --from=builder /go/src/github.com/uselagoon/lagoon/taskimages/activestandby/taskrunner .
USER nonroot:nonroot

ENTRYPOINT ["/taskrunner"]
