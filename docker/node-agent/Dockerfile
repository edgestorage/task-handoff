# syntax=docker/dockerfile:1
# Supply an immutable, tested Node 24 Debian image including @sha256:... .
ARG NODE_BASE_IMAGE
FROM ${NODE_BASE_IMAGE}
WORKDIR /opt/task-handoff/node-agent
RUN apt-get update && apt-get install -y --no-install-recommends \
      bash ca-certificates git git-lfs openssh-client sudo tar tini util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && groupmod -n agent node && usermod -l agent -d /home/agent -m node \
    && printf 'agent ALL=(ALL) NOPASSWD:ALL\n' > /etc/sudoers.d/agent \
    && chmod 0440 /etc/sudoers.d/agent
ARG TASK_HANDOFF_VERSION
ARG TARGETARCH
COPY release/npm/node-agent/ ./
RUN npm install --omit=dev --ignore-scripts --no-audit --no-fund \
    && ln -s /opt/task-handoff/node-agent/bin/task-handoff-node-agent /usr/local/bin/task-handoff-node-agent
COPY docker/node-agent/verify-image.mjs /opt/task-handoff/kubernetes/verify-image.mjs
RUN test -n "$TASK_HANDOFF_VERSION" \
    && node /opt/task-handoff/kubernetes/verify-image.mjs "$TASK_HANDOFF_VERSION" "$TARGETARCH"
ENV TASK_HANDOFF_NODE_AGENT_DATA_DIR=/var/lib/task-handoff/node-agent \
    TASK_HANDOFF_NODE_AGENT_IPC_PATH=/run/task-handoff/node-agent.sock \
    TASK_HANDOFF_NODE_AGENT_CONNECTION_MODE=local-ipc \
    TASK_HANDOFF_NODE_AGENT_HOST=0.0.0.0 \
    TASK_HANDOFF_BUNDLED_RUNTIME_DIR=/opt/task-handoff/node-agent/runtime-artifacts
EXPOSE 8091
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "/opt/task-handoff/node-agent/dist/cli.js", "--host", "0.0.0.0", "--data-dir", "/var/lib/task-handoff/node-agent", "--connection-mode", "local-ipc", "--ipc-path", "/run/task-handoff/node-agent.sock"]
