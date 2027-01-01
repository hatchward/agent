# syntax=docker/dockerfile:1
#
# hatchward agent sandbox — Goose layer. → ghcr.io/hatchward/agent:goose
#
# Adds the Goose CLI to the base image and a CMD that runs one headless session.
# Everything else — firewall, workspace provisioning, privilege drop, secret
# staging — is the base image's; see README.md.

ARG BASE_IMAGE=agent:base
FROM ${BASE_IMAGE}

ARG TARGETARCH

# Shared libraries the release binary loads, as Goose's own image installs them.
RUN --mount=type=cache,target=/var/cache/apt,id=apt-cache-$TARGETARCH,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,id=apt-lib-$TARGETARCH,sharing=locked \
    apt-get update -qq && \
    apt-get install --no-install-recommends --no-install-suggests -y \
      libdbus-1-3 libgomp1 libxcb1

# Goose release. Checksums are the release assets' digests; bump all three
# lines together (github.com/aaif-goose/goose/releases).
ARG GOOSE_VERSION=1.64.0
ARG GOOSE_SHA256_ARM64=a07eded07570c758fa02942dadbdb86a2496c9361fad800a51eeae352fe657e3
ARG GOOSE_SHA256_AMD64=a0a1f491f9adf74ed78ba81c0b75465aac3d7ff41dade4ff38c818336ad36b00
RUN case "$TARGETARCH" in \
      amd64) arch=x86_64; sum="$GOOSE_SHA256_AMD64" ;; \
      arm64) arch=aarch64; sum="$GOOSE_SHA256_ARM64" ;; \
      *) echo "unsupported TARGETARCH $TARGETARCH" >&2; exit 1 ;; \
    esac && \
    curl -fsSL "https://github.com/aaif-goose/goose/releases/download/v${GOOSE_VERSION}/goose-${arch}-unknown-linux-gnu.tar.gz" \
      -o /tmp/goose.tar.gz && \
    echo "$sum  /tmp/goose.tar.gz" | sha256sum -c - && \
    mkdir /tmp/goose && tar -xzf /tmp/goose.tar.gz -C /tmp/goose && \
    install -m 0755 /tmp/goose/goose /usr/local/bin/goose && \
    rm -rf /tmp/goose /tmp/goose.tar.gz && \
    HOME=/tmp/goose-check goose --version && \
    rm -rf /tmp/goose-check

# No keyring in a container, and no telemetry.
ENV GOOSE_DISABLE_KEYRING=1 \
    GOOSE_TELEMETRY_OFF=1 \
    AGENT_STAGE_VARS="GH_TOKEN ANTHROPIC_API_KEY OPENAI_API_KEY OPENROUTER_API_KEY"

COPY --chmod=644 goose/allow-domains.d/goose /etc/hatchward/allow-domains.d/goose
COPY --chmod=755 goose/agent/goose.sh /usr/local/bin/agent/goose

# workflow-outcome: the CMD's prompt carries the manifest's `workflow` (the
# stage, its role text, earlier outcomes, and how to finish with
# hatchward/outcome). These roles need no riprap, which only the Claude layer
# has. LABEL replaces the base's list: the base's features plus this one.
COPY roles/ /usr/local/lib/hatchward/roles/
RUN chmod 0755 /usr/local/lib/hatchward/roles && chmod 0644 /usr/local/lib/hatchward/roles/*.md
LABEL org.hatchward.agent.features="declared-env,endpoints,ssh-client,workflow-outcome"

CMD ["/usr/local/bin/agent/goose"]
