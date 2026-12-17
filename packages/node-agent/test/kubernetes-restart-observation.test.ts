import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { NodeAgentState } from "../src/state.ts";
import { ControlledInstanceSchema } from "@task-handoff/protocol/control-plane";
import { nodeAgentStorePaths } from "../src/persistence/paths.ts";
import { KubernetesProfileSchema } from "../src/runtimes/kubernetes/profile.ts";

function profile() {
  return KubernetesProfileSchema.parse({
    version: 1,
    namespace: "taskhandoff-workloads",
    architecture: "arm64",
    serviceAccountName: "taskhandoff-instance",
    storage: { storageClassName: "csi-rwop", capacity: "20Gi" },
    resources: { requests: { cpu: "100m", memory: "256Mi" }, limits: { cpu: "2", memory: "2Gi" } },
    security: { podSecurity: "baseline", uid: 1000, gid: 1000 },
  });
}

test("Agent restart invalidates persisted Kubernetes endpoint authority before background sync", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "th-kubernetes-restart-observation-"));
  const paths = nodeAgentStorePaths(directory);
  const first = new NodeAgentState(paths, "node_restart", undefined, undefined, 8091, "linux", undefined, false);
  first.init();
  const runtime = first.configureKubernetesRuntime(profile(), true)!;
  const timestamp = "2026-11-20T00:00:00.000Z";
  const reachable = first.controlledInstances.put(ControlledInstanceSchema.parse({
    id: "inst_restart",
    name: "restart",
    source: {
      type: "git-repository",
      url: "https://example.test/repository.git",
      ref: { type: "branch", name: "main" },
      auth: { type: "none" },
      clone: { submodules: false, lfs: false, subdirectory: "" },
    },
    sourceSnapshot: {},
    modelSelection: {},
    nodeId: "node_restart",
    runtimeId: runtime.id,
    status: "running",
    health: "ok",
    connectionStatus: "online",
    agentStatus: "online",
    ready: true,
    targetStatus: "reachable",
    uiAccessStatus: "reachable",
    controlMode: "controlled",
    capabilities: {},
    config: {},
    workspace: { status: "ready", path: "/workspace" },
    target: { strategy: "node-proxy", status: "reachable", web: "http://instance.test:8080" },
    apps: { runningCount: 0, problemCount: 0 },
    aiSessions: { runningCount: 0, waitingCount: 0, sessions: [], updatedAt: timestamp },
    runtime: { kind: "kubernetes", labels: {} },
    registrationToken: "registration-token",
    stateRevision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  }));
  const claims = first.persistence.topology.kubernetesClaims;
  assert.equal(claims.get(reachable.id), undefined);
  claims.bind(reachable.id, "original-claim");
  assert.throws(() => claims.bind(reachable.id, "replacement"), { code: "KUBERNETES_STORAGE_CHANGED" });
  await first.persistence.close();

  const restarted = new NodeAgentState(paths, "node_restart", undefined, undefined, 8091, "linux", undefined, false);
  restarted.init();
  restarted.configureKubernetesRuntime(profile(), true);
  const observed = restarted.requireInstance(reachable.id);
  assert.equal(restarted.persistence.topology.kubernetesClaims.get(reachable.id)?.claimUid, "original-claim");
  t.after(async () => {
    await restarted.persistence.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  assert.equal(observed.status, "running");
  assert.equal(observed.connectionStatus, "online");
  assert.equal(observed.targetStatus, "unknown");
  assert.equal(observed.uiAccessStatus, "unknown");
  assert.equal(observed.target.status, "unknown");
  assert.equal(observed.target.web, "http://instance.test:8080");
  assert.ok(observed.stateRevision > reachable.stateRevision);
});
