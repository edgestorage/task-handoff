import assert from "node:assert/strict";
import test from "node:test";
import {
  InstanceLifecycleSnapshotSchema,
  instanceLifecycleSignalKey,
} from "../src/control-plane.ts";
import {
  ControlPlaneInstanceDirectoryEntrySchema,
  ControlPlaneInstanceLifecycleDirectoryEventSchema,
} from "../src/control-plane-directory.ts";

const now = "2026-12-17T00:00:00.000Z";

function lifecycle(processIncarnationId?: string) {
  return {
    instanceId: "inst_incarnation",
    ...(processIncarnationId ? { processIncarnationId } : {}),
    revision: 4,
    updatedAt: now,
    status: "running" as const,
    health: "ok" as const,
    connectionStatus: "online" as const,
    accessStatus: "reachable" as const,
    workspace: { status: "ready" as const, path: "/workspace" },
    runtime: { pid: 42, labels: {} },
    ready: true,
    lastHeartbeatAt: now,
  };
}

test("lifecycle snapshots treat process incarnation as a directory signal", () => {
  const first = InstanceLifecycleSnapshotSchema.parse(lifecycle("incarnation-1"));
  const second = InstanceLifecycleSnapshotSchema.parse(lifecycle("incarnation-2"));
  const omitted = InstanceLifecycleSnapshotSchema.parse(lifecycle());

  assert.equal(first.processIncarnationId, "incarnation-1");
  assert.equal(second.processIncarnationId, "incarnation-2");
  assert.equal(omitted.processIncarnationId, undefined);
  assert.notEqual(instanceLifecycleSignalKey(first), instanceLifecycleSignalKey(second));
  assert.notEqual(instanceLifecycleSignalKey(first), instanceLifecycleSignalKey(omitted));
});

test("lifecycle directory events and public directory entries preserve process incarnation", () => {
  assert.equal(
    ControlPlaneInstanceLifecycleDirectoryEventSchema.parse(lifecycle("incarnation-1")).processIncarnationId,
    "incarnation-1",
  );

  const entry = ControlPlaneInstanceDirectoryEntrySchema.parse({
    id: "inst_incarnation",
    processIncarnationId: "incarnation-1",
    name: "Incarnation",
    nodeId: "node_a",
    status: "running",
    health: "ok",
    connectionStatus: "online",
    ready: true,
    modelSelection: {},
    observedAt: now,
    runtime: { id: "runtime_a" },
    workspace: { status: "ready" },
    protocol: { compatible: true },
    aiSessions: { updatedAt: now },
    availableAgents: [],
  });
  assert.equal(entry.processIncarnationId, "incarnation-1");
});
