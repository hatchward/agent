# syntax=docker/dockerfile:1
#
# hatchward agent sandbox — OpenCode layer. → ghcr.io/hatchward/agent:opencode
#
# Adds the OpenCode CLI to the base image and a CMD that runs one headless
# session. Everything else — firewall, workspace provisioning, privilege drop,
# secret staging — is the base image's; see README.md.

ARG BASE_IMAGE=agent:base
FROM ${BASE_IMAGE}

ARG TARGETARCH

# OpenCode release, glibc build (OpenCode's own image is Alpine with the musl
# one). Checksums from the release's SHA256SUMS asset; bump all three lines
# together (github.com/anomalyco/opencode/releases).
ARG OPENCODE_VERSION=2.7.0
ARG OPENCODE_SHA256_ARM64=15ed34ebf68256a86b808ccbd99d32e9ab654186487c06d8199acb662edb498a
ARG OPENCODE_SHA256_AMD64=da3079ad0a80fa2c4c751ac5a14e1d6f7877f2529cbc417a039fe563e7171c60
RUN case "$TARGETARCH" in \
      amd64) arch=x64; sum="$OPENCODE_SHA256_AMD64" ;; \
      arm64) arch=arm64; sum="$OPENCODE_SHA256_ARM64" ;; \
      *) echo "unsupported TARGETARCH $TARGETARCH" >&2; exit 1 ;; \
    esac && \
    curl -fsSL "https://github.com/anomalyco/opencode/releases/download/v${OPENCODE_VERSION}/opencode-linux-${arch}.tar.gz" \
      -o /tmp/opencode.tar.gz && \
    echo "$sum  /tmp/opencode.tar.gz" | sha256sum -c - && \
    tar -xzf /tmp/opencode.tar.gz -C /tmp opencode && \
    install -m 0755 /tmp/opencode /usr/local/bin/opencode && \
    rm -f /tmp/opencode /tmp/opencode.tar.gz && \
    HOME=/tmp/opencode-check opencode --version && \
    rm -rf /tmp/opencode-check

# The pin is the only way the version changes. The models catalog is the one
# compiled into the release, so a run fetches nothing but the model's replies.
ENV OPENCODE_DISABLE_AUTOUPDATE=1 \
    OPENCODE_DISABLE_MODELS_FETCH=1 \
    OPENCODE_DISABLE_FREE_MODELS=1 \
    AGENT_STAGE_VARS="GH_TOKEN ANTHROPIC_API_KEY OPENAI_API_KEY OPENROUTER_API_KEY"

# Managed config overrides the repository's and the user's. The directory is
# created first: COPY --chmod would give it the file's 0644.
RUN install -d -m 0755 /etc/opencode
COPY --chmod=644 opencode/opencode.json /etc/opencode/opencode.json
COPY --chmod=644 opencode/allow-domains.d/opencode /etc/hatchward/allow-domains.d/opencode
COPY --chmod=755 opencode/agent/opencode.sh /usr/local/bin/agent/opencode

# workflow-outcome: the CMD's prompt carries the manifest's `workflow` (the
# stage, its role text, earlier outcomes, and how to finish with
# hatchward/outcome). These roles need no riprap, which only the Claude layer
# has. LABEL replaces the base's list: the base's features plus this one.
COPY roles/ /usr/local/lib/hatchward/roles/
RUN chmod 0755 /usr/local/lib/hatchward/roles && chmod 0644 /usr/local/lib/hatchward/roles/*.md
LABEL org.hatchward.agent.features="declared-env,endpoints,ssh-client,workflow-outcome"

CMD ["/usr/local/bin/agent/opencode"]
