# syntax=docker/dockerfile:1
#
# hatchward agent sandbox — Claude Code layer. → ghcr.io/hatchward/agent:claude
#
# Adds the Claude Code CLI to the base image and a CMD that runs one headless
# session. Everything else — firewall, workspace provisioning, privilege drop,
# secret staging — is the base image's; see README.md.
#
# BASE_IMAGE defaults to the tag the README's local build recipe produces, so
# `docker build` after building the base needs no arguments. CI passes the tag
# it just built; the publish job passes the published base by digest. Image
# versions are release tags (base-vX.Y.Z, claude-vX.Y.Z) applied by the
# publish job, never edits here.

ARG BASE_IMAGE=agent:base
FROM ${BASE_IMAGE}

# Claude Code release. The installer verifies the download against the
# published manifest checksum; auto-update is off, so this pin is the only way
# the CLI version changes. Bump deliberately.
ARG CLAUDE_VERSION=2.1.337

# riprap release (core's workflow stages spec §6.2, owner decision D5): its
# skills run each workflow role. Cloned at the tag and checked against the
# commit, so a moved tag fails the build. Bump both deliberately.
ARG RIPRAP_VERSION=0.14.1
ARG RIPRAP_COMMIT=77e13382a5d5ca1f094dec20a9a8f9c9df38f7bf

# AGENT_STAGE_VARS names the credential variables the base entrypoint stages
# as files (a list of names, not values).
ENV DISABLE_AUTOUPDATER=1 \
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
    CLAUDE_PROJECT_DIR=/workspace \
    AGENT_STAGE_VARS="GH_TOKEN ANTHROPIC_API_KEY CLAUDE_CODE_OAUTH_TOKEN"

# riprap, read-only under /opt/riprap. The image runs three of its guardrail
# scripts itself, with the libraries they source (hatchward-guardrail): the
# plugin runs them only from a repository that installed them.
RUN git clone --quiet --depth 1 --branch "v${RIPRAP_VERSION}" \
      https://github.com/influpert/riprap /opt/riprap && \
    test "$(git -C /opt/riprap rev-parse HEAD)" = "${RIPRAP_COMMIT}" && \
    rm -rf /opt/riprap/.git && \
    jq -e --arg v "${RIPRAP_VERSION}" '.metadata.version == $v' \
      /opt/riprap/.claude-plugin/marketplace.json >/dev/null && \
    hooks=/usr/local/lib/hatchward/riprap-hooks && \
    mkdir -p "$hooks/claude" && \
    cp -R /opt/riprap/plugin/payload/bin/hooks/riprap/lib "$hooks/lib" && \
    for name in block-destructive-outside-cwd block-unreviewed-merge lint-secrets; do \
      install -m 0755 "/opt/riprap/plugin/payload/bin/hooks/riprap/claude/$name.sh" "$hooks/claude/"; \
    done && \
    chmod -R a+rX,go-w /opt/riprap "$hooks"

USER agent
RUN curl -fsSL https://claude.ai/install.sh | bash -s -- "${CLAUDE_VERSION}" && \
    /home/agent/.local/bin/claude --version | grep -F "${CLAUDE_VERSION}"
# riprap as a user-scope plugin, from a local-directory marketplace: a refresh
# re-reads /opt/riprap and fetches nothing, so a run never needs github.com
# for it, and DISABLE_AUTOUPDATER=1 keeps the pin.
RUN /home/agent/.local/bin/claude plugin marketplace add /opt/riprap && \
    /home/agent/.local/bin/claude plugin install riprap@influpert --scope user && \
    /home/agent/.local/bin/claude plugin list | grep -F "riprap@influpert" && \
    test -d "/home/agent/.claude/plugins/cache/influpert/riprap/${RIPRAP_VERSION}/skills/implement"
USER root

COPY --chmod=644 claude/allow-domains.d/claude /etc/hatchward/allow-domains.d/claude
# The agent commands live in one directory, off PATH: /usr/local/bin/agent/claude
# is the CMD and /usr/local/bin/agent/learn the learn agent. agent-claude stays
# as a link for anyone who still runs it by its released name.
RUN install -d -m 0755 /usr/local/bin/agent
COPY --chmod=755 claude/agent/claude.sh /usr/local/bin/agent/claude
COPY --chmod=755 claude/agent/learn.sh /usr/local/bin/agent/learn
RUN ln -s agent/claude /usr/local/bin/agent-claude
COPY claude/roles/ /usr/local/lib/hatchward/roles/
RUN chmod 0755 /usr/local/lib/hatchward/roles && chmod 0644 /usr/local/lib/hatchward/roles/*.md
COPY --chmod=755 claude/hatchward-guardrail.sh /usr/local/bin/hatchward-guardrail
# Managed settings override every other settings file, so this one holds the
# three guardrail hooks and nothing else (tests/guardrail.test.ts checks).
# The directory is created first: COPY --chmod would give it the file's 0644,
# and the agent could then not read the settings, so no guardrail would load.
RUN install -d -m 0755 /etc/claude-code
COPY --chmod=644 claude/managed-settings.json /etc/claude-code/managed-settings.json

# stream-output (AG-UI run stream spec §6.2): hatchward-configure accepts
# AGENT_OUTPUT_FORMAT=stream-json, and agent/claude then runs
# `claude -p --output-format stream-json --verbose`, so stdout carries only
# Claude Code's newline-delimited JSON; every diagnostic goes to stderr. The
# base image cannot promise that for an arbitrary CMD, so only this layer
# declares it.
#
# questions (core's AG-UI stage 3 spec §4.3): agent/claude's prompt carries the
# manifest's `questions` (how to ask with hatchward-ask, and an earlier
# question's answer, attributed to the board users who wrote it). The base
# image has hatchward-ask but no prompt to put an answer in, so only this
# layer declares it.
#
# workflow-outcome (core's workflow stages spec §6.1, §6.2): agent/claude's
# prompt carries the manifest's `workflow` (the stage, its role text from
# roles/, earlier stages' outcomes, and how to finish with hatchward-outcome),
# and riprap runs the role. The runner rejects a workflow offer whose cached
# image lacks it.
#
# workflow-learn (core's workflow stages spec §6.3): the base image's
# hatchward-learn runs this layer's agent/learn for a stage's learn step, and
# hatchward-run puts the vault's lessons in the prompt. The base image ships
# hatchward-learn but has no learn agent, so only this layer declares it.
#
# LABEL replaces the base's list: keep it the base's features plus
# stream-output, questions, workflow-outcome and workflow-learn
# (runtime/tests/test_configure.py checks). An image built FROM this one with
# another CMD inherits the label and must re-declare it.
LABEL org.hatchward.agent.features="declared-env,endpoints,ssh-client,stream-output,questions,workflow-outcome,workflow-learn"

CMD ["/usr/local/bin/agent/claude"]
