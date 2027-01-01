# syntax=docker/dockerfile:1
#
# hatchward agent sandbox — Codex CLI layer. → ghcr.io/hatchward/agent:codex
#
# Adds the Codex CLI to the base image and a CMD that runs one headless session.
# Everything else — firewall, workspace provisioning, privilege drop, secret
# staging — is the base image's; see README.md.

ARG BASE_IMAGE=agent:base
FROM ${BASE_IMAGE}

ARG TARGETARCH

# Codex CLI release, the static musl binary. Checksums are the release assets'
# digests; bump all three lines together (github.com/openai/codex/releases).
ARG CODEX_VERSION=0.180.0
ARG CODEX_SHA256_ARM64=4ed8e88d543f90fb5d695303f739f3ec50a515cf1d8cf04f6c24e3d5c9b7409c
ARG CODEX_SHA256_AMD64=5e71d014a798f154f0bf569f7b3b580b6506ddc3981fadbe8c7947c9bb8ea008
RUN case "$TARGETARCH" in \
      amd64) arch=x86_64; sum="$CODEX_SHA256_AMD64" ;; \
      arm64) arch=aarch64; sum="$CODEX_SHA256_ARM64" ;; \
      *) echo "unsupported TARGETARCH $TARGETARCH" >&2; exit 1 ;; \
    esac && \
    curl -fsSL "https://github.com/openai/codex/releases/download/rust-v${CODEX_VERSION}/codex-${arch}-unknown-linux-musl.tar.gz" \
      -o /tmp/codex.tar.gz && \
    echo "$sum  /tmp/codex.tar.gz" | sha256sum -c - && \
    tar -xzf /tmp/codex.tar.gz -C /tmp && \
    install -m 0755 "/tmp/codex-${arch}-unknown-linux-musl" /usr/local/bin/codex && \
    rm -f /tmp/codex.tar.gz "/tmp/codex-${arch}-unknown-linux-musl" && \
    HOME=/tmp/codex-check codex --version && \
    rm -rf /tmp/codex-check

ENV AGENT_STAGE_VARS="GH_TOKEN OPENAI_API_KEY"

COPY --chmod=644 codex/allow-domains.d/codex /etc/hatchward/allow-domains.d/codex
COPY --chmod=755 codex/agent/codex.sh /usr/local/bin/agent/codex

# workflow-outcome: the run can report a workflow stage's outcome, with role
# texts from roles/ that need no riprap. LABEL replaces the base's list: the
# base's features plus this one.
COPY roles/ /usr/local/lib/hatchward/roles/
RUN chmod 0755 /usr/local/lib/hatchward/roles && chmod 0644 /usr/local/lib/hatchward/roles/*.md
LABEL org.hatchward.agent.features="declared-env,endpoints,ssh-client,workflow-outcome"

CMD ["/usr/local/bin/agent/codex"]
