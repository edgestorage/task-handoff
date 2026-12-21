import assert from "node:assert/strict";
import { randomBytes } from 'node:crypto';
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { NodeAgentState } from "../src/state.ts";
import { NodeAgentIdentityService } from '../src/identity/service.ts';
import { createNodeAgentRepository } from '../src/persistence/repository.ts';
import { openNodeAgentDatabaseSync } from '../src/persistence/database.ts';
import { CONTROL_PLANE_PROTOCOL_VERSION, ControlledInstanceSchema } from "@task-handoff/protocol/control-plane";
import { createNodeAgentApp } from '../src/app.ts';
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

test('legacy SQLite profile acquires the verified claim UID without minting a new node or runtime', async (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'th-kubernetes-profile-recovery-'));
  const paths = nodeAgentStorePaths(directory);
  const reopen = () => {
    const repository = createNodeAgentRepository(openNodeAgentDatabaseSync(paths));
    const nodeId = new NodeAgentIdentityService(paths, repository.access).resolveNodeId();
    const state = new NodeAgentState(paths, nodeId, undefined, undefined, 8091, 'linux', repository, false);
    state.init();
    return state;
  };
  let state = reopen();
  context.after(async () => { await state.persistence.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const original = state.configureKubernetesRuntime(profile(), 'original');
  state.persistence.topology.kubernetesProfile.put(original.id, { ...profile(), future: true });
  for (const iteration of [1, 2]) {
    await state.persistence.close();
    state = reopen();
    assert.equal(state.nodeId, original.nodeId);
    if (iteration === 2) assert.throws(() => state.configureKubernetesRuntime(profile(), 'other'), { code: 'KUBERNETES_STORAGE_CHANGED' });
    assert.equal(state.configureKubernetesRuntime(profile(), 'original').id, original.id);
    assert.deepEqual(state.persistence.topology.kubernetesProfile.get(), {
      runtimeId: original.id, profile: { ...profile(), agentClaimUid: 'original' },
    });
  }
});

function liveInstance(runtime: { id: string; nodeId: string }, id: string) {
  const timestamp = "2026-11-20T00:00:00.000Z";
  return ControlledInstanceSchema.parse({
    id,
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
    nodeId: runtime.nodeId,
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
    registrationToken: randomBytes(32).toString('hex'),
    stateRevision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

test('Kubernetes instance credentials remain scoped on the shared Agent HTTP listener', async context => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-kubernetes-http-'));
  const app = await createNodeAgentApp({ dataDir, logger: false, token: randomBytes(32).toString('hex') });
  context.after(async () => {
    try { await app.close(); }
    finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
  });
  const state = app.nodeAgentState!;
  const runtime = state.configureKubernetesRuntime(profile(), 'agent-pvc');
  const first = state.controlledInstances.put(liveInstance(runtime, 'inst_first'));
  const second = state.controlledInstances.put(liveInstance(runtime, 'inst_second'));
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  const report = { protocolVersion: CONTROL_PLANE_PROTOCOL_VERSION, appInventory: { items: [], issues: [], observedAt: new Date().toISOString() } };
  for (const [caller, other] of [[first, second], [second, first]]) {
    const request = async (route: string, status: number, body?: object) => {
      const response = await fetch(`${origin}/api/node-agent/${route}`, {
        headers: { authorization: `Bearer ${caller.registrationToken}`, 'content-type': 'application/json' },
        method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), signal: AbortSignal.timeout(5000),
      });
      const text = await response.text();
      assert.equal(response.status, status, route);
      assert.ok(!text.includes(caller.registrationToken!) && !text.includes(other.registrationToken!));
      if (status === 403) assert.equal(JSON.parse(text).error.code, 'INSTANCE_REGISTRATION_TOKEN_INVALID');
    };
    await request(`instances/${caller.id}/capabilities`, 200);
    await request(`instances/${other.id}/capabilities`, 403);
    await request(`instances/${other.id}/register`, 403, { ...report, instanceId: other.id });
    await request(`instances/${other.id}/heartbeat`, 403, report);
    await request('instances', 401);
    await request('health', 401);
    await request('ready', 401);
    await request(`instances/${other.id}/stop`, 401, {});
    assert.equal(state.requireInstance(other.id).stateRevision, other.stateRevision);
  }
});

test("Agent restart invalidates persisted Kubernetes endpoint authority before background sync", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "th-kubernetes-restart-observation-"));
  const paths = nodeAgentStorePaths(directory);
  const first = new NodeAgentState(paths, "node_restart", undefined, undefined, 8091, "linux", undefined, false);
  first.init();
  const runtime = first.configureKubernetesRuntime(profile(), 'agent-pvc');
  const reachable = first.controlledInstances.put(liveInstance(runtime, 'inst_restart'));
  const claims = first.persistence.topology.kubernetesClaims;
  assert.equal(claims.get(reachable.id), undefined);
  claims.bind(reachable.id, "original-claim");
  assert.throws(() => claims.bind(reachable.id, "replacement"), { code: "KUBERNETES_STORAGE_CHANGED" });
  await first.persistence.close();

  const restarted = new NodeAgentState(paths, "node_restart", undefined, undefined, 8091, "linux", undefined, false);
  restarted.init();
  assert.throws(() => restarted.configureKubernetesRuntime(profile(), 'replaced-pvc'), { code: 'KUBERNETES_STORAGE_CHANGED' });
  const recovered = restarted.configureKubernetesRuntime(profile(), 'agent-pvc');
  assert.equal(recovered.id, runtime.id);
  assert.equal(recovered.nodeId, runtime.nodeId);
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
