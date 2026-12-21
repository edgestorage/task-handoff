import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { EventEmitter } from "node:events";
import WebSocket from "ws";
import type { V1Deployment } from "@kubernetes/client-node";
import { KubernetesRuntimeAdapter } from "../src/runtimes/kubernetes/adapter.ts";
import { NodeAgentInstanceEventForwarder } from "../src/events.ts";
import { KubernetesProfileSchema } from "../src/runtimes/kubernetes/profile.ts";
import { instanceResourceName, instanceSelector } from "../src/runtimes/kubernetes/ownership.ts";
import { buildInstanceDeployment, buildInstanceService, kubernetesOwner, KUBERNETES_OPERATION_ANNOTATION, KUBERNETES_TERMINATION_GRACE_PERIOD_SECONDS } from "../src/runtimes/kubernetes/builders.ts";
import type { ExecutorContext } from "../src/runtimes/contracts.ts";
import { registerRuntimeAdapterContractTests } from "./support/runtime-adapter-contract.ts";

const profile = KubernetesProfileSchema.parse({ version: 1, namespace: "workloads", architecture: "arm64", serviceAccountName: "instance",
  storage: { storageClassName: "csi-rwop", capacity: "10Gi" }, resources: { requests: {}, limits: {} }, security: { podSecurity: "baseline", uid: 1000, gid: 1000 } });
const artifact = { identity: { packageName: "@task-handoff/controlled-instance", version: "0.0.56", platform: "linux", arch: "universal", formatVersion: 1, launcherAbi: 1, entrypoint: "dist/cli.js", sha256: "a".repeat(64) }, archivePath: "/bundled/release.tar.gz", cacheHit: true };
const bootstrapImage = `registry.example.test/node-agent@sha256:${"b".repeat(64)}`;
function context(): ExecutorContext {
  return { instance: { id: "inst_legacy.UPPER+opaque", name: "test", stateRevision: 10, runtime: {}, source: { type: "git-repository" } },
    node: { id: "node_test" }, runtime: { id: "runtime_test", type: "kubernetes" },
    image: { id: "img_test", requestedReference: "example.test/environment:tested", pullPolicy: "if-not-present" },
    project: { id: "project_test", workspacePolicy: { mode: "git-clone", path: "/workspace", readOnly: false }, source: { type: "git-repository", url: "https://git.example.test/team/repo", ref: { type: "branch", name: "main" }, clone: { submodules: false, lfs: false, subdirectory: "" } } },
    operationIntent: { action: "start", requestRevision: 10 } } as ExecutorContext;
}
function harness(t?: test.TestContext) {
  const objects = new Map<string, Map<string, any>>(["Deployment", "Pod", "Service", "Secret", "PersistentVolumeClaim"].map((kind) => [kind, new Map()]));
  const calls: any[] = [];
  const listeners = new Set<() => void>();
  let enabled = true, current = true, stale = false, autoTerminate = true, confirmed = true, uid = 0;
  let onVerify: (() => void) | undefined;
  const notify = () => { for (const listener of listeners) listener(); };
  const client = {
    onChange(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn); },
    snapshot(kind: string) { return { objects: new Map(objects.get(kind)), stale }; },
    confirmNoPods: async () => confirmed && objects.get("Pod")!.size === 0,
    confirmClaimUnused: async () => confirmed,
    resources: {
      async create(spec: any) {
        assert.equal(objects.get(spec.kind)!.has(spec.metadata.name), false);
        return this.apply(spec);
      },
      async read(spec: any) { return structuredClone(objects.get(spec.kind)!.get(spec.metadata.name)); },
      async apply(spec: any) {
        calls.push(structuredClone(spec));
        const previous = objects.get(spec.kind)!.get(spec.metadata.name);
        const value = { ...structuredClone(spec), metadata: { ...spec.metadata, uid: previous?.metadata.uid ?? `uid-${++uid}`, resourceVersion: String(calls.length), generation: (previous?.metadata.generation ?? 0) + 1 } };
        if (spec.kind === "Deployment") {
          value.status = { observedGeneration: value.metadata.generation };
          if (spec.spec.replicas === 0 && autoTerminate) objects.get("Pod")!.clear();
          if (spec.spec.replicas === 1) {
            const name = `pod-${uid}-${calls.length}`;
            objects.get("Pod")!.set(name, { apiVersion: "v1", kind: "Pod", metadata: { name, namespace: profile.namespace, uid: name, resourceVersion: "1", ...structuredClone(spec.spec.template.metadata) },
              status: { phase: "Running", conditions: [{ type: "Ready", status: "True" }] } });
          }
        }
        if (spec.kind === "Service") value.spec.clusterIP = "10.0.0.8";
        objects.get(spec.kind)!.set(spec.metadata.name, value); notify(); return structuredClone(value);
      },
      async delete(spec: any) { calls.push({ delete: spec.kind }); objects.get(spec.kind)!.delete(spec.metadata.name); notify(); },
    },
  };
  let identity: { allocationId: string | null; claimUid: string | null } | undefined = { allocationId: "alloc_test", claimUid: null };
  const claims = { get: () => identity, bind: (_id: string, claimUid: string) => { identity = { allocationId: identity?.allocationId ?? null, claimUid }; } };
  const adapter = new KubernetesRuntimeAdapter({ profile, claims, client: client as never, bootstrapImage: async () => bootstrapImage, artifact: async () => artifact,
    nodeAgentUrl: "http://node-agent.system.svc:8091", enabled: () => enabled, operationCurrent: () => current,
    registered: (_context, incarnation) => incarnation === "process-current", verifyActive: async () => { onVerify?.(); return { identity: artifact.identity, processIncarnationId: "process-current" }; }, timeoutMs: 40 });
  const ctx = context();
  if (t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "th-kube-adapter-"));
    ctx.privateConfigPath = path.join(directory, "private.json"); fs.writeFileSync(ctx.privateConfigPath, '{"instanceCredential":"private-only"}');
    t.after(() => { adapter.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  }
  return { adapter, ctx, objects, calls, notify, client,
    legacy: () => { identity = undefined; },
    setEnabled(value: boolean) { enabled = value; }, setCurrent(value: boolean) { current = value; notify(); },
    setStale(value: boolean) { stale = value; notify(); }, setAutoTerminate(value: boolean) { autoTerminate = value; },
    setConfirmed(value: boolean) { confirmed = value; }, onVerify(callback: () => void) { onVerify = callback; } };
}

registerRuntimeAdapterContractTests("Kubernetes", () => {
  const { adapter, ctx, objects } = harness();
  const service = buildInstanceService(kubernetesOwner(ctx), profile);
  objects.get('Service')!.set(service.metadata!.name!, { ...service,
    metadata: { ...service.metadata, uid: 'service', resourceVersion: '1' }, spec: { ...service.spec, clusterIP: '10.0.0.8' } });
  objects.get('Pod')!.set('pod', { metadata: { labels: instanceSelector(kubernetesOwner(ctx)) },
    status: { conditions: [{ type: 'Ready', status: 'True' }] } });
  return { adapter, runtime: ctx.runtime,
    expectedAdapterOrigin: `http://${service.metadata!.name}.workloads.svc:8080`,
    contextWithPort: (port) => ({ ...ctx, instance: { ...ctx.instance, runtime: { port } } }), contextWithoutPort: () => ctx };
});

test("independent Kubernetes workspace uses the PVC without any Git initialization inputs", () => {
  const managed = context();
  managed.project.source = { type: "local-folder", path: "/workspace" };
  managed.project.workspacePolicy = { path: "/workspace", mode: "persistent-volume", readOnly: false };
  const input = { context: managed, profile, bootstrapImage, artifact: artifact.identity, nodeAgentUrl: "http://node-agent.system.svc:8091", replicas: 1 as const };
  const pod = buildInstanceDeployment(input).spec!.template.spec!;
  assert.ok(pod.containers[0].volumeMounts!.some((mount) => mount.name === "persistent" && mount.subPath === "workspace"));
  for (const container of [...pod.initContainers!, ...pod.containers]) {
    const env = Object.fromEntries(container.env!.map((item) => [item.name, item.value]));
    assert.equal(env.TASK_HANDOFF_WORKSPACE_MODE, "persistent-volume");
    assert.equal(env.TASK_HANDOFF_PROJECT_SOURCE, undefined);
    assert.equal(env.TASK_HANDOFF_WORKSPACE_GIT_URL, undefined);
  }
  managed.project.workspacePolicy.mode = "local-bind";
  assert.throws(() => buildInstanceDeployment(input), { code: "CAPABILITY_UNAVAILABLE" });
});

test("single PVC supplies four directories; Pod carries no instance credential or token", () => {
  const plan = buildInstanceDeployment({ context: context(), profile, bootstrapImage, artifact: artifact.identity, nodeAgentUrl: "http://node-agent.system.svc:8091", replicas: 1 });
  assert.equal(plan.spec!.strategy!.type, "Recreate");
  assert.equal(plan.spec!.template.spec!.terminationGracePeriodSeconds, 10);
  assert.equal(KUBERNETES_TERMINATION_GRACE_PERIOD_SECONDS, 10);
  assert.equal(plan.spec!.template.spec!.automountServiceAccountToken, false);
  assert.equal(plan.spec!.template.spec!.initContainers![0].volumeMounts![0].subPath, undefined);
  assert.deepEqual(plan.spec!.template.spec!.containers[0].volumeMounts!.filter((mount) => mount.name === "persistent").map((mount) => mount.subPath), ["data", "agent-home", "workspace", "runtime"]);
  assert.equal(plan.spec!.template.spec!.containers[0].volumeMounts!.find((mount) => mount.subPath === "runtime")!.readOnly, true);
  assert.equal(JSON.stringify(plan).includes("instanceCredential"), false);
  assert.equal(JSON.stringify(plan).includes("registrationToken"), false);
  assert.equal(plan.spec!.template.spec!.initContainers![0].image, bootstrapImage);
  assert.equal(plan.metadata!.ownerReferences, undefined);
  const environment = Object.fromEntries(plan.spec!.template.spec!.containers[0].env!.map((item) => [item.name, item.value]));
  assert.equal(environment.TASK_HANDOFF_RUNTIME_KIND, 'kubernetes');
  assert.equal(environment.TASK_HANDOFF_CONFIG, '/data/task-handoff/config.json');
  assert.equal(environment.TASK_HANDOFF_DATA_DIR, '/data/task-handoff');
  assert.equal(environment.TASK_HANDOFF_WORKSPACE, '/workspace');
});

test("start, Agent reattachment, stop and start retain one PVC and expose the Service event origin", async (t) => {
  const h = harness(t);
  const started = await h.adapter.start(h.ctx);
  const firstPod = [...h.objects.get("Pod")!.keys()][0];
  const web = `http://${instanceResourceName(kubernetesOwner(h.ctx), "service")}.workloads.svc:8080`;
  assert.deepEqual(started.target, { strategy: "node-proxy", status: "unknown", web, api: `${web}/api` });
  await h.adapter.start({ ...h.ctx, operationIntent: { action: "start", requestRevision: 11 } });
  assert.equal([...h.objects.get("Pod")!.keys()][0], firstPod);
  assert.match(await h.adapter.resolveInstanceWeb(h.ctx), /^http:\/\/th-[a-f0-9]+-service\.workloads\.svc:8080$/);
  await h.adapter.stop(h.ctx);
  assert.equal(h.objects.get("Pod")!.size, 0);
  assert.equal(h.objects.get("PersistentVolumeClaim")!.size, 1);
  await h.adapter.start(h.ctx);
  assert.notEqual([...h.objects.get("Pod")!.keys()][0], firstPod);
});

test("lost or replaced storage cannot be silently recreated, adopted or deleted", async (context) => {
  const runtime = harness(context);
  await runtime.adapter.start(runtime.ctx);
  await runtime.adapter.stop(runtime.ctx);
  const claims = runtime.objects.get("PersistentVolumeClaim")!;
  const [name, claim] = [...claims.entries()][0];
  claims.clear();
  for (const action of ["repairMissingResources", "start", "restart"] as const) {
    await assert.rejects(runtime.adapter[action](runtime.ctx), { code: "KUBERNETES_STORAGE_MISSING" });
    assert.equal(claims.size, 0);
  }
  claims.set(name, { ...claim, metadata: { ...claim.metadata, uid: "replacement" } });
  await assert.rejects(runtime.adapter.start(runtime.ctx), { code: "KUBERNETES_STORAGE_CHANGED" });
  await assert.rejects(runtime.adapter.delete(runtime.ctx, { deleteVolumes: false }), { code: 'KUBERNETES_STORAGE_CHANGED' });
  await assert.rejects(runtime.adapter.delete(runtime.ctx, { deleteVolumes: true }), { code: "KUBERNETES_STORAGE_CHANGED" });
  assert.equal(claims.size, 1);
});

test('cleanup never commits an intent for a busy or replaced claim, and removes only the retained UID', async (context) => {
  const runtime = harness(context);
  await runtime.adapter.start(runtime.ctx);
  const result = await runtime.adapter.delete(runtime.ctx, { deleteVolumes: false });
  const claims = runtime.objects.get('PersistentVolumeClaim')!;
  const claim = claims.get(result.retainedVolumes[0].name);
  const owner = kubernetesOwner(runtime.ctx);
  const record = { id: 'storage_test', storageOwnerId: owner.instanceId, allocationId: 'alloc_test', claimUid: claim.metadata.uid,
    recovery: { name: 'original', runtimeId: owner.runtimeId, source: { type: 'local-folder' as const, path: '/workspace' } },
    retainedAt: new Date().toISOString(), deleting: false };
  let attempts = 0;
  const cleanup = () => runtime.adapter.cleanupRetained(owner.nodeId, record, () => { attempts++; });
  runtime.setConfirmed(false);
  await assert.rejects(cleanup(), { code: 'KUBERNETES_STORAGE_IN_USE' });
  runtime.setConfirmed(true);
  claim.metadata.uid = 'another-uid';
  await assert.rejects(cleanup(), { code: 'KUBERNETES_STORAGE_CHANGED' });
  assert.equal(attempts, 0);
  claim.metadata.uid = record.claimUid;
  await cleanup();
  assert.equal(attempts, 1);
  assert.equal(claims.size, 0);
});

test('restored workloads keep only the original storage identity and use a new private Secret and web token', () => {
  const ctx = context();
  const storageOwner = kubernetesOwner(ctx);
  ctx.instance.id = 'inst_restored';
  const plan = buildInstanceDeployment({ context: ctx, storageOwner, profile, bootstrapImage, artifact: artifact.identity,
    nodeAgentUrl: 'http://agent.system.svc:8091', replicas: 1 });
  const pod = plan.spec!.template.spec!;
  assert.equal(pod.volumes![0].persistentVolumeClaim!.claimName, instanceResourceName(storageOwner, 'storage'));
  assert.equal(pod.volumes![1].secret!.secretName, instanceResourceName(kubernetesOwner(ctx), 'private-config'));
  const env = Object.fromEntries(pod.initContainers![0].env!.map(({ name, value }) => [name, value]));
  assert.equal(env.TASK_HANDOFF_STORAGE_OWNER_ID, storageOwner.instanceId);
  assert.equal(env.TASK_HANDOFF_INSTANCE_ID, ctx.instance.id);
  assert.match(env.TASK_HANDOFF_WEB_TOKEN_FILE!, /inst_restored$/);
});

test("a historical record without allocation authority cannot provision empty storage", async (context) => {
  const runtime = harness(context);
  runtime.legacy();
  await assert.rejects(runtime.adapter.start(runtime.ctx), { code: "KUBERNETES_STORAGE_MISSING" });
  assert.equal(runtime.calls.length, 0);
});

test("Kubernetes start origin feeds the Node Agent authoritative app-session stream", async (t) => {
  const h = harness(t);
  const started = await h.adapter.start(h.ctx);
  const instance = { id: h.ctx.instance.id, target: started.target };
  const urls: string[] = [];
  class TestSocket extends EventEmitter {
    readyState = WebSocket.CONNECTING;
    bufferedAmount = 0;
    sent: Record<string, any>[] = [];
    send(value: string) { this.sent.push(JSON.parse(value)); }
    close() { this.readyState = WebSocket.CLOSED; this.emit("close"); }
  }
  const instanceSocket = new TestSocket();
  const output = new TestSocket();
  output.readyState = WebSocket.OPEN;
  const forwarder = new NodeAgentInstanceEventForwarder(
    { listInstances: () => [instance] },
    undefined,
    {
      createSocket: (url) => { urls.push(url); return instanceSocket as never; },
      setIntervalFn: () => ({ kind: "interval" }) as never,
      clearIntervalFn: () => undefined,
    },
  );
  t.after(() => forwarder.stop());
  forwarder.addOutput(output as never);
  forwarder.start();

  assert.equal(urls.length, 1);
  const eventUrl = new URL(urls[0]!);
  assert.equal(eventUrl.pathname, "/api/events");
  assert.equal(eventUrl.protocol, "ws:");
  assert.equal(eventUrl.host, new URL(started.target!.web).host);

  instanceSocket.readyState = WebSocket.OPEN;
  instanceSocket.emit("open");
  instanceSocket.emit("message", JSON.stringify({
    v: 1,
    id: "evt_app_created",
    seq: 13,
    type: "app-session.patch",
    topic: "app.sessions",
    createdAt: "2026-11-20T00:00:00.000Z",
    scope: { instanceId: instance.id },
    payload: {
      meta: {
        instanceId: instance.id,
        streamId: "aps_instance_events",
        revision: 13,
        previousRevision: 12,
        traceId: "aps_evt_instance_events",
        generatedAt: "2026-11-20T00:00:00.000Z",
        reason: "app-session-created",
      },
      session: { id: "app_terminal", appId: "terminal-tty", status: "running", bindings: [] },
    },
  }));

  assert.ok(output.sent.some((frame) => frame.type === "node-agent.event.forwarded"
    && frame.event?.type === "app-session.patch"
    && frame.event?.payload?.session?.id === "app_terminal"));
});

test("restart replay is idempotent for a captured request; a new POST revision replaces once", async (t) => {
  const h = harness(t); await h.adapter.start(h.ctx);
  const before = h.calls.length;
  await h.adapter.prepareRuntime(h.ctx, artifact);
  assert.equal(h.calls.length, before);
  const restarted = { ...h.ctx, operationIntent: { action: "restart" as const, requestRevision: 20 } };
  await h.adapter.restart(restarted);
  const pod = [...h.objects.get("Pod")!.keys()][0];
  await h.adapter.restart(restarted);
  assert.equal([...h.objects.get("Pod")!.keys()][0], pod);
  await h.adapter.restart({ ...restarted, operationIntent: { action: "restart", requestRevision: 21 } });
  assert.notEqual([...h.objects.get("Pod")!.keys()][0], pod);
});

test("an accepted start waits through a watch reconnect during readiness without becoming disabled or replacing again", async (t) => {
  const h = harness(t);
  h.setStale(true);
  await assert.rejects(h.adapter.start(h.ctx), { code: "KUBERNETES_OBSERVATION_STALE" });
  assert.equal(h.calls.length, 0, "no writes while observations are stale");
  h.setStale(false);
  h.onVerify(() => {
    h.setStale(true);
    setImmediate(() => h.setStale(false));
  });
  await h.adapter.start(h.ctx);
  assert.equal(h.calls.filter((call) => call.kind === "Deployment" && call.spec.replicas === 1).length, 1);
  assert.equal(h.objects.get("Pod")!.size, 1);
});

test("a delayed failure from the previous Pod template cannot fail readiness of its replacement", async (t) => {
  const h = harness(t); await h.adapter.start(h.ctx);
  const pod = [...h.objects.get("Pod")!.values()][0];
  const annotation = pod.metadata.annotations[KUBERNETES_OPERATION_ANNOTATION];
  pod.metadata.annotations[KUBERNETES_OPERATION_ANNOTATION] = "previous-request";
  pod.status.initContainerStatuses = [{ name: "prepare", state: { terminated: { exitCode: 1 } } }];
  const pending = h.adapter.start(h.ctx);
  setImmediate(() => {
    pod.metadata.annotations[KUBERNETES_OPERATION_ANNOTATION] = annotation;
    delete pod.status.initContainerStatuses;
    h.notify();
  });
  await pending;
});

test("unconfirmed old Pod deletion blocks stop and replacement; no force operation", async (t) => {
  const h = harness(t); await h.adapter.start(h.ctx);
  h.setAutoTerminate(false);
  const keepAlive = setTimeout(() => undefined, 100);
  await assert.rejects(h.adapter.stop(h.ctx), { code: "KUBERNETES_OPERATION_TIMEOUT" });
  clearTimeout(keepAlive);
  assert.equal(h.objects.get("Pod")!.size, 1);
  assert.equal(h.calls.some((call) => call.delete === "Pod"), false);
});

test("fresh snapshots cannot bypass the final authoritative Pod absence check", async (t) => {
  const h = harness(t); await h.adapter.start(h.ctx); h.setConfirmed(false);
  await assert.rejects(h.adapter.stop(h.ctx), { code: "KUBERNETES_OPERATION_PENDING" });
});

test("revoking a restart during the final Deployment read preserves the running Pod and rescue operations", async (context) => {
  const runtime = harness(context);
  await runtime.adapter.start(runtime.ctx);
  const podNames = [...runtime.objects.get("Pod")!.keys()];
  const writes = runtime.calls.length;
  runtime.ctx.operationIntent = { action: "restart", requestRevision: 11 };
  let reads = 0;
  const read = runtime.client.resources.read;
  context.mock.method(runtime.client.resources, "read", async (spec: V1Deployment) => {
    const resource = await read(spec);
    if (spec.kind === "Deployment" && ++reads === 2) runtime.setEnabled(false);
    return resource;
  });
  await assert.rejects(runtime.adapter.restart(runtime.ctx), { code: "CAPABILITY_UNAVAILABLE" });
  assert.equal(reads, 2);
  assert.equal(runtime.calls.length, writes);
  assert.deepEqual([...runtime.objects.get("Pod")!.keys()], podNames);
  await runtime.adapter.resolveInstanceWeb(runtime.ctx);
  await runtime.adapter.stop(runtime.ctx);
  assert.equal((await runtime.adapter.delete(runtime.ctx, { deleteVolumes: false })).completed, true);
});

test("disabled flag denies start/restart/prepare but permits explicit stop and delete", async (t) => {
  const h = harness(t); await h.adapter.start(h.ctx); h.setEnabled(false);
  await assert.rejects(h.adapter.start(h.ctx), { code: "CAPABILITY_UNAVAILABLE" });
  await assert.rejects(h.adapter.restart(h.ctx), { code: "CAPABILITY_UNAVAILABLE" });
  await assert.rejects(h.adapter.prepareRuntime(h.ctx, artifact), { code: "CAPABILITY_UNAVAILABLE" });
  await h.adapter.stop(h.ctx);
  const deleted = await h.adapter.delete(h.ctx, { deleteVolumes: false });
  assert.equal(deleted.completed, true);
  assert.equal(h.objects.get("PersistentVolumeClaim")!.size, 1);
  assert.equal(new Set(deleted.volumeResults.map((volume) => volume.name)).size, 1);
  assert.equal(deleted.retainedVolumes.length, 3);
});

test("delete removes the shared PVC exactly once and projects all three public roles", async (t) => {
  const h = harness(t); await h.adapter.start(h.ctx);
  const result = await h.adapter.delete(h.ctx, { deleteVolumes: true });
  assert.equal(result.completed, true);
  assert.equal(result.deletedVolumes.length, 3);
  assert.equal(h.calls.filter((call) => call.delete === "PersistentVolumeClaim").length, 1);
});

test("foreign Service selector and a stale API snapshot fail closed", async (t) => {
  const h = harness(t); await h.adapter.start(h.ctx);
  const service = h.objects.get("Service")!.get(instanceResourceName(kubernetesOwner(h.ctx), "service"));
  service.spec.selector = { app: "foreign" };
  await assert.rejects(h.adapter.resolveInstanceWeb(h.ctx), { code: "NODE_INSTANCE_WEB_ENDPOINT_INVALID" });
  h.setStale(true);
  assert.equal(await h.adapter.runtimeState(h.ctx), "unknown");
  await assert.rejects(h.adapter.resolveInstanceWeb(h.ctx), { code: "KUBERNETES_OBSERVATION_STALE" });
});

test('private settings update the Secret without replacing the workload; unchanged contexts do not write', async (t) => {
  const h = harness(t); await h.adapter.start(h.ctx);
  const pod = [...h.objects.get('Pod')!.keys()][0];
  const before = h.calls.filter((v) => v.kind === 'Secret').length;
  await h.adapter.syncPrivateConfig(h.ctx);
  assert.equal(h.calls.filter((v) => v.kind === 'Secret').length, before);
  fs.writeFileSync(h.ctx.privateConfigPath!, '{"instanceCredential":"private-only","environment":{"MODEL":"updated"}}');
  await h.adapter.syncPrivateConfig(h.ctx);
  assert.equal(h.calls.filter((v) => v.kind === 'Secret').length, before + 1);
  assert.equal([...h.objects.get('Pod')!.keys()][0], pod);
});

test('active verification waits for the Pod matching the observed Deployment template', async (t) => {
  const h = harness(t); await h.adapter.start(h.ctx);
  assert.equal(await h.adapter.inspectRuntime(h.ctx, artifact.identity), true);
  const pod = [...h.objects.get('Pod')!.values()][0];
  pod.metadata.annotations[KUBERNETES_OPERATION_ANNOTATION] = 'old';
  await assert.rejects(h.adapter.inspectRuntime(h.ctx, artifact.identity), { code: 'KUBERNETES_OPERATION_PENDING' });
});

test('watch reconciliation restores a missing Service or private Secret without replacing a healthy Pod or writing repeatedly', async (t) => {
  const h = harness(t); await h.adapter.start(h.ctx);
  const pod = [...h.objects.get('Pod')!.keys()][0];
  const before = h.calls.length;
  await h.adapter.repairMissingResources(h.ctx);
  assert.equal(h.calls.length, before);
  h.objects.get('Service')!.clear(); h.objects.get('Secret')!.clear();
  await h.adapter.repairMissingResources(h.ctx);
  assert.equal(h.objects.get('Service')!.size, 1);
  assert.equal(h.objects.get('Secret')!.size, 1);
  assert.equal([...h.objects.get('Pod')!.keys()][0], pod);
  const repaired = h.calls.length;
  await h.adapter.repairMissingResources(h.ctx);
  assert.equal(h.calls.length, repaired);
});
