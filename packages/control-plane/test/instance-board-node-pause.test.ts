import assert from "node:assert/strict";
import test from "node:test";
import {
  ControlledInstanceSchema,
  NodeSchema,
  type ControlledInstance,
  type Node,
} from "@task-handoff/protocol/control-plane";
import { INSTANCE_SHELL_PROTOCOL_VERSION } from "@task-handoff/protocol/instance-shell";
import {
  directoryTriggerCapabilities,
  supportsDirectoryInstanceShell,
  supportsDirectoryThMiniApps,
  supportsDirectoryThctlInstanceConnections,
} from "@task-handoff/protocol/control-plane-directory";
import { TH_MINI_APP_PROTOCOL_VERSION } from "@task-handoff/protocol/th-mini-apps";
import { THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION } from "@task-handoff/protocol/thctl-instance-connections";
import { TriggerCapabilitiesSchema } from "@task-handoff/protocol/triggers";
import { InstanceBoardReader } from "../src/control-plane/instances/board-reader.ts";
import { publicInstanceDirectory } from "../src/control-plane/public-records.ts";

const timestamp = "2026-10-29T00:00:00.000Z";

function node(overrides: Record<string, unknown> = {}): Node {
  return NodeSchema.parse({
    id: "node_paused",
    name: "Paused node",
    connectionMode: "direct-http",
    connectionPath: { kind: "direct" },
    connectionEnabled: true,
    status: "online",
    health: "ok",
    capabilities: {},
    labels: {},
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  });
}

function instance(overrides: Record<string, unknown> = {}): ControlledInstance {
  return ControlledInstanceSchema.parse({
    id: "inst_paused_node",
    name: "Running on paused node",
    source: { type: "local-folder", path: "/workspace" },
    sourceSnapshot: {},
    modelSelection: {},
    nodeId: "node_paused",
    runtimeId: "runtime_paused",
    runtime: { labels: {} },
    status: "running",
    health: "ok",
    connectionStatus: "online",
    agentStatus: "online",
    targetStatus: "reachable",
    uiAccessStatus: "reachable",
    ready: true,
    access: { strategy: "control-plane-proxy", status: "reachable" },
    lastHeartbeatAt: new Date().toISOString(),
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  });
}

function board(nodeRecord: Node, instanceRecord = instance()) {
  return new InstanceBoardReader().read({
    projects: [],
    images: [],
    nodes: [nodeRecord],
    runtimes: [],
    instances: [instanceRecord],
  }).items[0]!;
}

test("paused nodes project cached running instances as unavailable without rewriting lifecycle", () => {
  const item = board(node({ connectionEnabled: false }));

  assert.equal(item.status, "running");
  assert.equal(item.connectionStatus, "offline");
  assert.equal(item.ready, false);
  assert.equal(item.access.status, "endpoint-unreachable");
  assert.equal(item.node?.connectionEnabled, false);

  const directory = publicInstanceDirectory(item);
  assert.equal(directory.status, "running");
  assert.equal(directory.connectionStatus, "offline");
  assert.equal(directory.ready, false);
  assert.deepEqual(directory.availableActions, []);
});

test("reconnecting a node restores the instance connection projection and actions", () => {
  const item = board(node());

  assert.equal(item.connectionStatus, "online");
  assert.equal(item.ready, true);
  assert.equal(item.access.status, "reachable");
  assert.deepEqual(publicInstanceDirectory(item).availableActions, ["stop", "restart"]);
});

test("public instance directory preserves the process incarnation identity", () => {
  const directory = publicInstanceDirectory(board(node(), instance({ processIncarnationId: "incarnation-1" })));
  assert.equal(directory.processIncarnationId, "incarnation-1");
});

test("instance directory preserves the th-mini-app capability for public hosts", () => {
  const thMiniApps = {
    protocolVersion: TH_MINI_APP_PROTOCOL_VERSION,
    renderers: ["web"],
    engines: [],
    bridge: { invoke: true, cancel: true, catalog: true },
  };
  const directory = publicInstanceDirectory(board(node(), instance({ capabilities: { features: { thMiniApps } } })));

  assert.deepEqual(directory.capabilities.thMiniApps, {
    ...thMiniApps,
    surfaces: { widget: false },
    agentTools: false,
  });
  assert.equal(supportsDirectoryThMiniApps(directory.capabilities), true);
});

test("public instance directory preserves the additive instance-shell capability", () => {
  const shell = {
    protocolVersion: INSTANCE_SHELL_PROTOCOL_VERSION,
    interactive: true,
    exec: true,
    execTty: false,
  };
  const directory = publicInstanceDirectory(board(node(), instance({
    capabilities: { features: { instanceShell: shell } },
  })));

  assert.deepEqual(directory.capabilities.instanceShell, shell);
  assert.equal(supportsDirectoryInstanceShell(directory.capabilities), true);
  assert.equal(publicInstanceDirectory(board(node(), instance({ capabilities: { features: {} } }))).capabilities.instanceShell, undefined);
});

test("public instance directory preserves the additive thctl connection capability", () => {
  const thctlInstanceConnections = {
    supported: true,
    protocolVersion: THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION,
    contractVersion: "2",
    providers: ["codex", "opencode"],
    authorizationScopes: ["instance"],
    defaultSelection: false,
    activeConnect: false,
    streamTransport: {
      supported: true,
      protocolVersion: THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION,
      maxFrameBytes: 128 * 1024,
      maxStreams: 64,
    },
  };
  const directory = publicInstanceDirectory(board(node(), instance({
    capabilities: { features: { thctlInstanceConnections } },
  })));

  assert.deepEqual(directory.capabilities.thctlInstanceConnections, thctlInstanceConnections);
  assert.equal(supportsDirectoryThctlInstanceConnections(directory.capabilities), true);
  assert.equal(supportsDirectoryThctlInstanceConnections({}), false);
});

test("public instance directory preserves the additive trigger capability", () => {
  const triggers = TriggerCapabilitiesSchema.parse({
    revisionedEvents: true,
    sessionPresence: true,
    sessionTriggers: true,
    templates: true,
  });
  const directory = publicInstanceDirectory(board(node(), instance({
    capabilities: { features: { triggers } },
  })));

  assert.deepEqual(directory.capabilities.triggers, triggers);
  assert.equal(directoryTriggerCapabilities(directory.capabilities).sessionTriggers, true);
});
