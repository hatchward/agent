# syntax=docker/dockerfile:1
#
# hatchward agent sandbox — Aider layer. → ghcr.io/hatchward/agent:aider
#
# Adds Aider to the base image and a CMD that runs one headless session.
# Everything else — firewall, workspace provisioning, privilege drop, secret
# staging — is the base image's; see README.md.

ARG BASE_IMAGE=agent:base
FROM ${BASE_IMAGE}

ARG TARGETARCH

# Aider needs a Python below 3.13, which is newer than Debian's: uv brings a
# pinned one, and every dependency is installed from the hashes in
# aider/requirements.txt (regenerate with the command at its top).
ARG UV_VERSION=0.14.0
ARG UV_SHA256_ARM64=8c02faed8eca1fba99194a9ee56c4795ff78d894bb28559cc2898257d7a88fef
ARG UV_SHA256_AMD64=5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9
ARG PYTHON_VERSION=3.12
COPY aider/requirements.txt /tmp/aider-requirements.txt
RUN case "$TARGETARCH" in \
      amd64) arch=x86_64; sum="$UV_SHA256_AMD64" ;; \
      arm64) arch=aarch64; sum="$UV_SHA256_ARM64" ;; \
      *) echo "unsupported TARGETARCH $TARGETARCH" >&2; exit 1 ;; \
    esac && \
    curl -fsSL "https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-${arch}-unknown-linux-gnu.tar.gz" \
      -o /tmp/uv.tar.gz && \
    echo "$sum  /tmp/uv.tar.gz" | sha256sum -c - && \
    tar -xzf /tmp/uv.tar.gz -C /tmp && \
    uv="/tmp/uv-${arch}-unknown-linux-gnu/uv" && \
    export UV_PYTHON_INSTALL_DIR=/opt/aider/python UV_NO_CACHE=1 && \
    "$uv" python install "$PYTHON_VERSION" && \
    "$uv" venv --python "$PYTHON_VERSION" --managed-python /opt/aider/venv && \
    "$uv" pip install --python /opt/aider/venv/bin/python --require-hashes -r /tmp/aider-requirements.txt && \
    ln -s /opt/aider/venv/bin/aider /usr/local/bin/aider && \
    rm -rf "/tmp/uv-${arch}-unknown-linux-gnu" /tmp/uv.tar.gz /tmp/aider-requirements.txt && \
    HOME=/tmp/aider-check aider --version && \
    rm -rf /tmp/aider-check

ENV AGENT_STAGE_VARS="GH_TOKEN ANTHROPIC_API_KEY OPENAI_API_KEY OPENROUTER_API_KEY"

COPY --chmod=644 aider/allow-domains.d/aider /etc/hatchward/allow-domains.d/aider
COPY --chmod=755 aider/agent/aider.sh /usr/local/bin/agent/aider

# workflow-outcome: the run can report a workflow stage's outcome, with role
# texts from roles/ that need no riprap. LABEL replaces the base's list: the
# base's features plus this one.
COPY roles/ /usr/local/lib/hatchward/roles/
RUN chmod 0755 /usr/local/lib/hatchward/roles && chmod 0644 /usr/local/lib/hatchward/roles/*.md
LABEL org.hatchward.agent.features="declared-env,endpoints,ssh-client,workflow-outcome"

CMD ["/usr/local/bin/agent/aider"]
