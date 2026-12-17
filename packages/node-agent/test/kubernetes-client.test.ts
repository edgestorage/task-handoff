import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { KubeConfig, type V1Pod } from "@kubernetes/client-node";
import type { RuntimeArtifactIdentity } from "@task-handoff/protocol/control-plane";
import { KubernetesRuntimeClient, KUBERNETES_WATCH_KINDS, resolveBootstrapImage } from "../src/runtimes/kubernetes/client.ts";
import { parseKubernetesProfile } from "../src/runtimes/kubernetes/profile.ts";

const digest = `registry.example.invalid/agent@sha256:${"a".repeat(64)}`;
const identity = { name: "agent-pod", namespace: "system", uid: "current-pod-uid", packageVersion: "1.2.3", platform: "linux", arch: "arm64" };
const artifact: RuntimeArtifactIdentity = {
  packageName: "@task-handoff/controlled-instance", version: "1.2.3", platform: "linux", arch: "universal",
  formatVersion: 1, launcherAbi: 1, entrypoint: "dist/cli.js", sha256: "b".repeat(64),
};
function selfPod(): V1Pod {
  return {
    metadata: { name: identity.name, namespace: identity.namespace, uid: identity.uid },
    spec: { containers: [{ name: "sidecar", image: "sidecar:latest" }, { name: "node-agent", image: digest }] },
  };
}

test("init image comes from the current Pod's named main container and matching bundled artifact", () => {
  assert.equal(resolveBootstrapImage(selfPod(), identity, artifact), digest);
  for (const pod of [
    { ...selfPod(), metadata: { ...selfPod().metadata, uid: "replacement-pod" } },
    { ...selfPod(), metadata: { ...selfPod().metadata, namespace: "other-system" } },
    { ...selfPod(), spec: { containers: [{ name: "node-agent", image: "agent:latest" }] } },
    { ...selfPod(), spec: { containers: [{ name: "sidecar", image: digest }] } },
  ]) assert.throws(() => resolveBootstrapImage(pod, identity, artifact), { code: "KUBERNETES_BOOTSTRAP_IDENTITY_INVALID" });
  for (const changed of [
    { ...artifact, version: "older" }, { ...artifact, arch: "x64" }, { ...artifact, launcherAbi: 99 },
  ]) assert.throws(() => resolveBootstrapImage(selfPod(), identity, changed), { code: "KUBERNETES_BOOTSTRAP_IDENTITY_INVALID" });
  assert.equal(resolveBootstrapImage(selfPod(), { ...identity, arch: "x64" }, artifact), digest);
  assert.throws(() => resolveBootstrapImage(selfPod(), { ...identity, arch: "s390x" }, artifact), { code: "KUBERNETES_BOOTSTRAP_IDENTITY_INVALID" });
});

test("maintained SDK lists and watches all five kinds with independent revisions and namespace/owner scope", { timeout: 10_000 }, async (t) => {
  const requests: URL[] = [];
  const watchResponses: http.ServerResponse[] = [];
  const server = http.createServer((request, response) => {
    const url = new URL(request.url!, "http://cluster.invalid");
    requests.push(url);
    const plural = url.pathname.split("/").at(-1)!;
    response.writeHead(200, { "content-type": "application/json" });
    if (!url.searchParams.has('labelSelector')) {
      const secondPage = url.searchParams.has('continue');
      const spec = { volumes: [{ name: 'data', persistentVolumeClaim: { claimName: `${plural}-claim` } }] };
      response.end(JSON.stringify({ apiVersion: 'v1', kind: 'List', metadata: secondPage ? {} : { continue: 'next' },
        items: secondPage ? [{ metadata: { name: 'unlabelled' }, spec: plural === 'pods' ? spec : { template: { spec } } }] : [] }));
      return;
    }
    if (url.searchParams.get("watch") === "true") {
      watchResponses.push(response);
      response.flushHeaders();
      response.write(`${JSON.stringify({ type: "BOOKMARK", object: { metadata: { resourceVersion: `${plural}:bookmark` } } })}\n`);
    } else response.end(JSON.stringify({
      apiVersion: "v1", kind: "List", metadata: { resourceVersion: `${plural}:initial` },
      items: [{ metadata: { name: "owned", namespace: "workloads", uid: `${plural}-uid`, resourceVersion: `${plural}:object` },
        ...(plural === "secrets" ? { data: { private: "must-not-be-observed" } } : {}) }],
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  const config = new KubeConfig();
  config.loadFromOptions({
    // SDK 2 requires this explicit opt-in for the disposable HTTP API fixture.
    // Production configuration is loaded only by loadFromCluster().
    clusters: [{ name: "test", server: `http://127.0.0.1:${address.port}`, skipTLSVerify: true }],
    users: [{ name: "test" }], contexts: [{ name: "test", user: "test", cluster: "test" }], currentContext: "test",
  });
  const profile = parseKubernetesProfile({
    version: 1, namespace: "workloads", architecture: "arm64", serviceAccountName: "instances",
    storage: { storageClassName: "csi", capacity: "20Gi" }, resources: { requests: {}, limits: {} },
    security: { podSecurity: "baseline", uid: 1000, gid: 1000 },
  }, "system");
  const client = new KubernetesRuntimeClient(config, { profile, nodeId: "node", runtimeId: "runtime", changed: () => {} });
  t.after(async () => {
    for (const response of watchResponses) response.end();
    await client.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  client.start();
  for (let attempt = 0; attempt < 500 && !KUBERNETES_WATCH_KINDS.every((kind) => client.snapshot(kind).resourceVersion?.endsWith(":bookmark")); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(requests.length, 10);
  for (const kind of KUBERNETES_WATCH_KINDS) {
    const snapshot = client.snapshot(kind);
    assert.equal(snapshot.stale, false);
    assert.ok(snapshot.resourceVersion?.endsWith(":bookmark"));
    assert.equal(snapshot.objects.get("owned")!.kind, kind);
  }
  assert.equal(new Set(KUBERNETES_WATCH_KINDS.map((kind) => client.snapshot(kind).resourceVersion)).size, 5);
  assert.ok(!JSON.stringify([...client.snapshot("Secret").objects]).includes("must-not-be-observed"));
  for (const request of requests) {
    assert.ok(request.pathname.includes("/namespaces/workloads/"));
    assert.match(request.searchParams.get("labelSelector")!, /taskhandoff.com\/node-id=/);
    assert.match(request.searchParams.get("labelSelector")!, /taskhandoff.com\/runtime-id=/);
    if (request.searchParams.get("watch") === "true") {
      assert.equal(request.searchParams.get("resourceVersion"), `${request.pathname.split("/").at(-1)}:initial`);
    }
  }
  assert.equal(await client.confirmClaimUnused('pods-claim'), false);
  assert.equal(await client.confirmClaimUnused('deployments-claim'), false);
  assert.equal(await client.confirmClaimUnused('unused'), true);
  assert.ok(requests.slice(10).every((request) => request.pathname.includes('/namespaces/workloads/') && !request.searchParams.has('labelSelector')));
});
