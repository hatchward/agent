# syntax=docker/dockerfile:1
#
# hatchward agent sandbox — Gemini CLI layer. → ghcr.io/hatchward/agent:gemini
#
# Adds Gemini CLI to the base image and a CMD that runs one headless session.
# Everything else — firewall, workspace provisioning, privilege drop, secret
# staging — is the base image's; see README.md.

ARG BASE_IMAGE=agent:base
FROM ${BASE_IMAGE}

ARG TARGETARCH

# Gemini CLI's npm package is a self-contained bundle. It gets its own Node in
# /opt/gemini, off PATH, so a project's mise-pinned Node never runs it.
# Checksums: Node's SHASUMS256.txt and the package's dist.integrity in hex;
# bump each version with its checksums.
ARG NODE_VERSION=24.24.0
ARG NODE_SHA256_ARM64=1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31
ARG NODE_SHA256_AMD64=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17
ARG GEMINI_VERSION=0.74.1
ARG GEMINI_SHA512=41e044b53faa87fd67aaff8cc55ea01a518dce2b49d17e41d9ccbbeef980cf7e6f95cc316181ae6b51fb2ac4a7dfc314b0471e2fb22a57b3a4fe482801bfd926
RUN case "$TARGETARCH" in \
      amd64) arch=x64; sum="$NODE_SHA256_AMD64" ;; \
      arm64) arch=arm64; sum="$NODE_SHA256_ARM64" ;; \
      *) echo "unsupported TARGETARCH $TARGETARCH" >&2; exit 1 ;; \
    esac && \
    curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${arch}.tar.xz" \
      -o /tmp/node.tar.xz && \
    echo "$sum  /tmp/node.tar.xz" | sha256sum -c - && \
    curl -fsSL "https://registry.npmjs.org/@google/gemini-cli/-/gemini-cli-${GEMINI_VERSION}.tgz" \
      -o /tmp/gemini.tgz && \
    echo "$GEMINI_SHA512  /tmp/gemini.tgz" | sha512sum -c - && \
    mkdir -p /tmp/node /opt/gemini && \
    tar -xJf /tmp/node.tar.xz -C /tmp/node --strip-components=1 && \
    install -m 0755 /tmp/node/bin/node /opt/gemini/node && \
    tar -xzf /tmp/gemini.tgz -C /opt/gemini package/bundle package/package.json && \
    rm -rf /tmp/node /tmp/node.tar.xz /tmp/gemini.tgz && \
    printf '#!/bin/sh\nexec /opt/gemini/node /opt/gemini/package/bundle/gemini.js "$@"\n' > /usr/local/bin/gemini && \
    chmod 0755 /usr/local/bin/gemini && \
    HOME=/tmp/gemini-check gemini --version && \
    rm -rf /tmp/gemini-check

ENV AGENT_STAGE_VARS="GH_TOKEN GEMINI_API_KEY"

# System settings override the repository's and the user's. The directory is
# created first: COPY --chmod would give it the file's 0644.
RUN install -d -m 0755 /etc/gemini-cli
COPY --chmod=644 gemini/settings.json /etc/gemini-cli/settings.json
COPY --chmod=644 gemini/allow-domains.d/gemini /etc/hatchward/allow-domains.d/gemini
COPY --chmod=755 gemini/agent/gemini.sh /usr/local/bin/agent/gemini

# workflow-outcome: the run can report a workflow stage's outcome, with role
# texts from roles/ that need no riprap. LABEL replaces the base's list: the
# base's features plus this one.
COPY roles/ /usr/local/lib/hatchward/roles/
RUN chmod 0755 /usr/local/lib/hatchward/roles && chmod 0644 /usr/local/lib/hatchward/roles/*.md
LABEL org.hatchward.agent.features="declared-env,endpoints,ssh-client,workflow-outcome"

CMD ["/usr/local/bin/agent/gemini"]
