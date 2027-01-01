# syntax=docker/dockerfile:1
#
# hatchward agent sandbox — Grok CLI layer. → ghcr.io/hatchward/agent:grok
#
# Adds the Grok CLI to the base image and a CMD that runs one headless session.
# Everything else — firewall, workspace provisioning, privilege drop, secret
# staging — is the base image's; see README.md.

ARG BASE_IMAGE=agent:base
FROM ${BASE_IMAGE}

ARG TARGETARCH

# Grok CLI from its npm platform package: one brotli-compressed binary.
# Checksums are the packages' dist.integrity in hex; bump all three lines
# together (npmjs.com/package/@xai-official/grok).
ARG GROK_VERSION=1.0.122
ARG GROK_SHA512_ARM64=13a50739b6729f1031ac042408b7c9014119d377b04a14d459fd19baeebf477aa2b3eaa36a50dd0a965a3f2a6c9cecba727dcaa98ce252acfa892849db2ea76d
ARG GROK_SHA512_AMD64=2895809f377da69b7f7cdf28a3649809da4066ebbde203c34364d61cbda4e67dd44cad3972920a29d31924e2fe76c47e0241e1f33e0d3113ddd46ce12fdb7afa
RUN --mount=type=cache,target=/var/cache/apt,id=apt-cache-$TARGETARCH,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,id=apt-lib-$TARGETARCH,sharing=locked \
    apt-get update -qq && \
    apt-get install --no-install-recommends --no-install-suggests -y brotli
RUN case "$TARGETARCH" in \
      amd64) arch=x64; sum="$GROK_SHA512_AMD64" ;; \
      arm64) arch=arm64; sum="$GROK_SHA512_ARM64" ;; \
      *) echo "unsupported TARGETARCH $TARGETARCH" >&2; exit 1 ;; \
    esac && \
    curl -fsSL "https://registry.npmjs.org/@xai-official/grok-linux-${arch}/-/grok-linux-${arch}-${GROK_VERSION}.tgz" \
      -o /tmp/grok.tgz && \
    echo "$sum  /tmp/grok.tgz" | sha512sum -c - && \
    tar -xzf /tmp/grok.tgz -C /tmp package/bin/grok.br && \
    brotli -d /tmp/package/bin/grok.br -o /usr/local/bin/grok && \
    chmod 0755 /usr/local/bin/grok && \
    rm -rf /tmp/package /tmp/grok.tgz && \
    HOME=/tmp/grok-check grok --version && \
    rm -rf /tmp/grok-check

# The pin is the only way the version changes, and no telemetry.
ENV GROK_DISABLE_AUTOUPDATER=1 \
    GROK_TELEMETRY_ENABLED=false \
    AGENT_STAGE_VARS="GH_TOKEN XAI_API_KEY"

COPY --chmod=644 grok/allow-domains.d/grok /etc/hatchward/allow-domains.d/grok
COPY --chmod=755 grok/agent/grok.sh /usr/local/bin/agent/grok

# workflow-outcome: the run can report a workflow stage's outcome, with role
# texts from roles/ that need no riprap. LABEL replaces the base's list: the
# base's features plus this one.
COPY roles/ /usr/local/lib/hatchward/roles/
RUN chmod 0755 /usr/local/lib/hatchward/roles && chmod 0644 /usr/local/lib/hatchward/roles/*.md
LABEL org.hatchward.agent.features="declared-env,endpoints,ssh-client,workflow-outcome"

CMD ["/usr/local/bin/agent/grok"]
