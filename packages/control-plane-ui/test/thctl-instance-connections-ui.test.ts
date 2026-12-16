import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import type { ThctlInstanceConnectionSnapshot } from "@task-handoff/protocol/thctl-instance-connections";
import {
  projectThctlInstanceConnectionRequestItems,
  thctlConnectionEventNeedsSnapshot,
  type ThctlConnectionInstance,
} from "../src/apps/control-plane/action-inbox/thctlInstanceConnectionProjection.ts";
import {
  dropThctlConnectionSnapshot,
  thctlConnectionInstancesForMode,
} from "../src/apps/control-plane/action-inbox/thctlInstanceConnectionProjection.ts";

const snapshot: ThctlInstanceConnectionSnapshot = {
  protocolVersion: "2026-11-26",
  instanceId: "inst_one",
  generation: "generation-2",
  revision: 9,
  defaultControlPlaneRevision: 0,
  pendingRequests: [
    {
      requestRef: "request-b",
      revision: 4,
      requesterSessionId: "session-b",
      scope: "instance",
      createdAt: "2026-11-26T02:00:00.000Z",
      expiresAt: "2026-11-26T02:10:00.000Z",
    },
    {
      requestRef: "request-a",
      revision: 3,
      requesterSessionId: "session-a",
      scope: "instance",
      createdAt: "2026-11-26T01:00:00.000Z",
      expiresAt: "2026-11-26T01:10:00.000Z",
    },
  ],
  connections: [],
};

test("connection notifications recover only on a newer revision or a new generation", () => {
  assert.equal(thctlConnectionEventNeedsSnapshot(undefined, {
    type: "thctl.instance-connections.changed",
    instanceId: "inst_one",
    generation: "generation-2",
    revision: 9,
  }), true);
  assert.equal(thctlConnectionEventNeedsSnapshot(snapshot, {
    type: "thctl.instance-connections.changed",
    instanceId: "inst_one",
    generation: "generation-2",
    revision: 9,
  }), false);
  assert.equal(thctlConnectionEventNeedsSnapshot(snapshot, {
    type: "thctl.instance-connections.changed",
    instanceId: "inst_one",
    generation: "generation-2",
    revision: 8,
  }), false);
  assert.equal(thctlConnectionEventNeedsSnapshot(snapshot, {
    type: "thctl.instance-connections.changed",
    instanceId: "inst_one",
    generation: "generation-2",
    revision: 10,
  }), true);
  assert.equal(thctlConnectionEventNeedsSnapshot(snapshot, {
    type: "thctl.instance-connections.changed",
    instanceId: "inst_one",
    generation: "generation-3",
    revision: 1,
  }), true);
});

test("standalone instance detail subscribes only to its target instance", () => {
  const instances: ThctlConnectionInstance[] = [
    { id: "inst_one", name: "One" },
    { id: "inst_two", name: "Two" },
  ];

  assert.deepEqual(thctlConnectionInstancesForMode(instances, false, "inst_two"), instances);
  assert.deepEqual(thctlConnectionInstancesForMode(instances, true, "inst_two"), [instances[1]]);
  assert.deepEqual(thctlConnectionInstancesForMode(instances, true, ""), []);
});

test("approval projections combine all instances in stable request order", () => {
  const instances: ThctlConnectionInstance[] = [
    {
      id: "inst_one",
      name: "Remote one",
      aiSessions: { sessions: [{ id: "session-b", title: "Second request" }] },
    },
    {
      id: "inst_two",
      name: "Remote two",
      aiSessions: { sessions: [{ id: "session-c", title: "Other instance" }] },
    },
  ];
  const secondSnapshot: ThctlInstanceConnectionSnapshot = {
    ...snapshot,
    instanceId: "inst_two",
    pendingRequests: [{
      ...snapshot.pendingRequests[0],
      requestRef: "request-c",
      requesterSessionId: "session-c",
      createdAt: "2026-11-26T00:30:00.000Z",
    }],
  };
  const items = projectThctlInstanceConnectionRequestItems(instances, {
    inst_one: snapshot,
    inst_two: secondSnapshot,
  });

  assert.deepEqual(items.map((item) => item.key), [
    "thctl-instance-connection-request:inst_two:request-c",
    "thctl-instance-connection-request:inst_one:request-a",
    "thctl-instance-connection-request:inst_one:request-b",
  ]);
  assert.equal(items[1]?.sessionTitle, undefined);
  assert.equal(items[2]?.sessionTitle, "Second request");
  assert.equal(items[0]?.generation, "generation-2");
});

test("the session toolbar owns the bot entry, default selection, and internal revisions stay out of the panel", () => {
  const panel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");
  const popover = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/ThctlInstanceConnectionsPopover.vue", import.meta.url), "utf8");
  const workbench = fs.readFileSync(new URL("../src/apps/control-plane/ControlPlaneWorkbench.vue", import.meta.url), "utf8");

  assert.match(panel, /<\/DropdownMenu>\s*<ThctlInstanceConnectionsPopover[\s\S]*?:capabilities="instance\.capabilities"/);
  assert.match(workbench, /provide\(thctlInstanceConnectionsContextKey, thctlConnections\)/);
  assert.match(popover, /sharedControlPlaneClient\.auth\.identity\(\)/);
  assert.match(popover, /context\.revoke\(props\.instanceId, connection\)/);
  assert.doesNotMatch(popover, /authorizationRevision/);
  assert.doesNotMatch(popover, /requestRevision/);
  assert.match(popover, /context\.setDefault\(props\.instanceId\)/);
  assert.match(popover, /supportsThctlInstanceDefaultSelection\(props\.capabilities\)/);
  assert.match(popover, /snapshot\?\.defaultControlPlaneId/);
  assert.match(popover, /class="thctl-connections-popover p-0"/);
  assert.match(popover, /PopoverContent[\s\S]*?:collision-padding="12"/);
  assert.match(popover, /var\(--reka-popover-content-available-width/);
  assert.match(popover, /var\(--reka-popover-content-available-height/);
  assert.match(popover, /font-size: 12px/);
  assert.match(popover, /<Popover v-if="supported && connectionCount > 0"/);
  const styles = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.css", import.meta.url), "utf8");
  assert.match(popover, /<PopoverTrigger as-child>\s*<Button[^>]*variant="ghost"[^>]*size="icon-sm"[^>]*class="thctl-connections-trigger\b/);
  assert.match(styles, /\.session-ai-detail-head-actions :deep\(\.thctl-connections-trigger\),\s*\.session-ai-detail-head-actions button\s*\{/);
  assert.match(popover, /<span v-if="connectionCount >= 2" class="thctl-connections-count"/);
  assert.doesNotMatch(popover, /\{\{\s*connection\.controlPlaneId\s*\}\}/);
  assert.doesNotMatch(popover, /authorizationScopes/);
  assert.match(popover, /<small v-if="connection.address"[^>]*>\{\{ connection.address \}\}<\/small>/);
});

test("snapshot recovery drops only the failed instance", () => {
  const current = { inst_one: snapshot, inst_two: { ...snapshot, instanceId: "inst_two" } };
  const recovered = dropThctlConnectionSnapshot(current, "inst_one");
  assert.equal(recovered.inst_one, undefined);
  assert.equal(recovered.inst_two?.instanceId, "inst_two");
  assert.equal(current.inst_one, snapshot, "the previous snapshot map is not mutated in place");

});
