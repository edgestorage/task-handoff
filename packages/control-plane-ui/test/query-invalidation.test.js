import assert from "node:assert/strict";
import test from "node:test";

import { controlPlaneQueryKeys } from "../src/api/queryKeys.ts";
import {
  controlPlaneDomainQueryKeys,
  invalidateControlPlaneDomains,
} from "../src/api/queryInvalidation.ts";
import { appManagementEventChangesInstanceInventory, controlPlaneEventDomains, relayChangeQueryKeys } from "../src/apps/control-plane/eventInvalidation.ts";

test("relay maintenance never invalidates unrelated trust or account nodes", () => {
  for (const reason of ["claim-noted", "claim-forgotten", "channel-closed", "channel-error"]) {
    assert.deepEqual(relayChangeQueryKeys({ reason, nodeId: "node_a" }), [controlPlaneQueryKeys.cloudNodeRelay]);
  }
  assert.deepEqual(relayChangeQueryKeys({ reason: "channel-attached", nodeId: "node_a" }), [
    controlPlaneQueryKeys.cloudNodeRelay, controlPlaneQueryKeys.nodeControlPlaneTrust("node_a"),
  ]);
});

const key = (value) => JSON.stringify(value);

const expectedDomains = {
  desktopTurn: [controlPlaneQueryKeys.desktopTurn],
  desktopConnectionOptions: [controlPlaneQueryKeys.desktopConnectionOptions()],
  projects: [
    controlPlaneQueryKeys.projects,
    controlPlaneQueryKeys.instanceBoard,
  ],
  images: [
    controlPlaneQueryKeys.images,
    controlPlaneQueryKeys.imageOptions,
    controlPlaneQueryKeys.nodeImageCatalog(),
    controlPlaneQueryKeys.instanceBoard,
  ],
  market: [
    controlPlaneQueryKeys.marketCatalog,
    controlPlaneQueryKeys.imageOptions,
    controlPlaneQueryKeys.nodeImageCatalog(),
  ],
  models: [controlPlaneQueryKeys.models],
  nodeState: [controlPlaneQueryKeys.nodes],
  nodeEnrollment: [controlPlaneQueryKeys.nodeJoinInviteStatus()],
  nodeTopology: [
    controlPlaneQueryKeys.nodes,
    controlPlaneQueryKeys.nodeRuntimes,
    controlPlaneQueryKeys.nodeLocalFolders(),
    controlPlaneQueryKeys.nodeImageCatalog(),
    controlPlaneQueryKeys.instanceBoard,
    controlPlaneQueryKeys.models,
  ],
  nodeRuntimeState: [
    controlPlaneQueryKeys.nodeRuntimes,
    controlPlaneQueryKeys.instanceBoard,
  ],
  nodeTrust: [controlPlaneQueryKeys.nodeControlPlaneTrust()],
  cloudNodeRelay: [
    controlPlaneQueryKeys.cloudNodeBinding,
    controlPlaneQueryKeys.cloudAccountNodes,
    controlPlaneQueryKeys.cloudNodeRelay,
  ],
  nodeFolders: [controlPlaneQueryKeys.nodeLocalFolders()],
  stories: [controlPlaneQueryKeys.stories()],
  agents: [controlPlaneQueryKeys.agents(), controlPlaneQueryKeys.agentRuns],
  controlPlaneProxy: [
    controlPlaneQueryKeys.controlPlaneProxyInvites,
    controlPlaneQueryKeys.controlPlaneProxyBindings,
    controlPlaneQueryKeys.controlPlaneProxyDiagnostics,
    controlPlaneQueryKeys.controlPlaneProxyPendingClaims,
  ],
  instances: [controlPlaneQueryKeys.instanceBoard, controlPlaneQueryKeys.instanceDirectory],
  thMiniApps: [controlPlaneQueryKeys.thMiniApps()],
  chat: [controlPlaneQueryKeys.chatBridges, controlPlaneQueryKeys.chatStatus],
};

for (const [domain, expected] of Object.entries(expectedDomains)) {
  test(`${domain} invalidates its authoritative query projections`, () => {
    assert.deepEqual(controlPlaneDomainQueryKeys([domain]), expected);
  });
}

test("parameterized query factories expose domain prefixes when no id is provided", () => {
  assert.deepEqual(controlPlaneQueryKeys.nodeLocalFolders(), ["control-plane-node-local-folders"]);
  assert.deepEqual(controlPlaneQueryKeys.nodeImageCatalog(), ["node-image-catalog"]);
  assert.deepEqual(controlPlaneQueryKeys.nodeControlPlaneTrust(), ["control-plane-node-control-plane-trust"]);
  assert.deepEqual(controlPlaneQueryKeys.thMiniApps(), ["control-plane-th-mini-apps"]);
  assert.deepEqual(controlPlaneQueryKeys.thMiniApps("ins_1"), ["control-plane-th-mini-apps", "ins_1"]);
  assert.deepEqual(controlPlaneQueryKeys.nodeLocalFolders("node-1"), ["control-plane-node-local-folders", "node-1"]);
  assert.deepEqual(controlPlaneQueryKeys.nodeImageCatalog("node-1"), ["node-image-catalog", "node-1"]);
  assert.deepEqual(controlPlaneQueryKeys.nodeControlPlaneTrust("node-1"), ["control-plane-node-control-plane-trust", "node-1"]);
  assert.deepEqual(controlPlaneQueryKeys.storyAgentEntries("node-1", "story-1").slice(0, 1), controlPlaneQueryKeys.agents());
  // story.decision.changed events invalidate the stories domain prefix, which must cover the shared decisions snapshot.
  assert.deepEqual(controlPlaneQueryKeys.storyDecisions("node-1", "story-1").slice(0, 1), controlPlaneQueryKeys.stories());
});

test("manual refresh covers every domain and manual-only query exactly once", () => {
  const actual = controlPlaneDomainQueryKeys(["manual"]);
  const expected = [
    controlPlaneQueryKeys.status,
    controlPlaneQueryKeys.settings,
    ...Object.values(expectedDomains).flat(),
  ];
  assert.deepEqual(new Set(actual.map(key)), new Set(expected.map(key)));
  assert.equal(actual.length, new Set(actual.map(key)).size);
});

test("combined domains invalidate overlapping query projections once", async () => {
  const invalidated = [];
  const queryClient = {
    invalidateQueries(options) {
      invalidated.push(options.queryKey);
      return Promise.resolve();
    },
  };

  await invalidateControlPlaneDomains(queryClient, ["projects", "images", "instances", "images"]);

  assert.deepEqual(invalidated, [
    controlPlaneQueryKeys.projects,
    controlPlaneQueryKeys.instanceBoard,
    controlPlaneQueryKeys.images,
    controlPlaneQueryKeys.imageOptions,
    controlPlaneQueryKeys.nodeImageCatalog(),
    controlPlaneQueryKeys.instanceDirectory,
  ]);
});

test("node.checked invalidates only Node state instead of the full topology", () => {
  assert.deepEqual(controlPlaneEventDomains([{ type: "node.checked", topic: "node.state" }]), ["nodeState"]);
  assert.deepEqual(
    controlPlaneDomainQueryKeys(controlPlaneEventDomains([{ type: "node.checked", topic: "node.state" }])),
    [controlPlaneQueryKeys.nodes],
  );
});

test("agent definition events invalidate only the Agent catalog", () => {
  assert.deepEqual(controlPlaneEventDomains([{ type: "agent.definition.changed", topic: "agents" }]), ["agents"]);
  assert.deepEqual(
    controlPlaneDomainQueryKeys(controlPlaneEventDomains([{ type: "agent.definition.changed", topic: "agents" }])),
    expectedDomains.agents,
  );
});

test("th-mini-app events invalidate only the instance App domain", () => {
  assert.deepEqual(controlPlaneEventDomains([{ type: "th-mini-app.changed", topic: "th-mini-apps" }]), ["thMiniApps"]);
  assert.deepEqual(
    controlPlaneDomainQueryKeys(controlPlaneEventDomains([{ type: "th-mini-app.snapshot-changed", topic: "th-mini-apps" }])),
    [controlPlaneQueryKeys.thMiniApps()],
  );
});

test("control-plane proxy events invalidate only proxy management projections", () => {
  assert.deepEqual(controlPlaneEventDomains([{ topic: "control-plane-proxy" }]), ["controlPlaneProxy"]);
  assert.deepEqual(
    controlPlaneDomainQueryKeys(controlPlaneEventDomains([{ topic: "control-plane-proxy" }])),
    expectedDomains.controlPlaneProxy,
  );
});

test("node joined events invalidate authoritative topology", () => {
  assert.deepEqual(controlPlaneEventDomains([{ type: "node.joined", topic: "nodes" }]), ["nodeTopology"]);
  assert.deepEqual(
    controlPlaneDomainQueryKeys(controlPlaneEventDomains([{ type: "node.joined", topic: "nodes" }])),
    expectedDomains.nodeTopology,
  );
});

test("browser events are consumed by browser surfaces without global query invalidation", () => {
  assert.deepEqual(controlPlaneEventDomains([{ type: "browser.access.request.changed", topic: "browser" }]), []);
  assert.deepEqual(controlPlaneDomainQueryKeys(controlPlaneEventDomains([{ type: "browser.access.request.changed", topic: "browser" }])), []);
});


test("TURN configuration and account events recover their own authoritative snapshots", () => {
  assert.deepEqual(controlPlaneEventDomains([{ type: "desktop-turn.updated", topic: "system" }]), ["desktopTurn"]);
  assert.deepEqual(controlPlaneEventDomains([{ type: "desktop-connection-options.changed", topic: "desktop-connection-options" }]), ["desktopConnectionOptions"]);
});

test("terminal app operations recover the instance board app inventory", () => {
  for (const state of ["succeeded", "failed", "cancelled", "interrupted"]) {
    assert.equal(appManagementEventChangesInstanceInventory({ job: { state } }), true);
  }
  for (const state of ["queued", "running"]) {
    assert.equal(appManagementEventChangesInstanceInventory({ job: { state } }), false);
  }
  assert.equal(appManagementEventChangesInstanceInventory({}), false);
  assert.equal(appManagementEventChangesInstanceInventory(undefined), false);
});
