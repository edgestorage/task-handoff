import assert from "node:assert/strict";
import test from "node:test";
import { KubernetesObjectApi, PatchStrategy, type KubernetesObject } from "@kubernetes/client-node";
import { instanceResourceName, resourceLabels } from "../src/runtimes/kubernetes/ownership.ts";
import { KubernetesOwnedResources } from "../src/runtimes/kubernetes/resources.ts";

const owner = { nodeId: "node_legacy/OPAQUE", runtimeId: "runtime_legacy", instanceId: "instance_with:arbitrary Unicode 空格" };
const desired = (): KubernetesObject => ({ apiVersion: "v1", kind: "Service", metadata: {
  name: instanceResourceName(owner, "service"), namespace: "workloads", labels: resourceLabels(owner, "service"),
} });
const live = (spec = desired()): KubernetesObject => ({ ...spec, metadata: { ...spec.metadata, uid: "uid-original", resourceVersion: "opaque:rv-a" } });
const error = (code: number) => Object.assign(new Error("api error"), { code });
type ObjectClient = Pick<KubernetesObjectApi, "read" | "create" | "patch" | "delete">;
function resources(api: Record<string, unknown>) {
  return new KubernetesOwnedResources(api as unknown as ObjectClient, "workloads");
}

test("Kubernetes naming projects opaque historical IDs into stable distinct DNS names and labels", () => {
  for (const role of ["deployment", "service", "private-config", "storage"] as const) {
    const name = instanceResourceName(owner, role);
    assert.match(name, /^[a-z0-9][-a-z0-9]*[a-z0-9]$/);
    assert.ok(name.length <= 63);
    for (const value of Object.values(resourceLabels(owner, role))) {
      assert.match(value, /^[A-Za-z0-9][-_.A-Za-z0-9]*[A-Za-z0-9]$/);
      assert.ok(value.length <= 63);
    }
    assert.notEqual(name, instanceResourceName({ ...owner, instanceId: owner.instanceId.toLowerCase() }, role));
  }
  assert.equal(instanceResourceName(owner, "storage"), instanceResourceName({ ...owner }, "storage"));
});

test("same-name foreign resources are never patched or deleted", async () => {
  let mutations = 0;
  const store = resources({
    read: async () => live({ ...desired(), metadata: { ...desired().metadata, labels: {} } }),
    patch: async () => { mutations++; }, delete: async () => { mutations++; },
  });
  for (const operation of [() => store.apply(desired()), () => store.delete(desired())]) {
    await assert.rejects(operation, { code: "KUBERNETES_RESOURCE_OWNERSHIP_CONFLICT" });
  }
  assert.equal(mutations, 0);
});

test("a foreign resource created between missing read and creation cannot be adopted by SSA", async () => {
  let reads = 0;
  let creates = 0;
  let patches = 0;
  const store = resources({
    read: async () => {
      if (++reads === 1) throw error(404);
      return live({ ...desired(), metadata: { ...desired().metadata, labels: {} } });
    },
    create: async () => { creates++; throw error(409); },
    patch: async () => { patches++; },
  });
  await assert.rejects(() => store.apply(desired()), { code: "KUBERNETES_RESOURCE_OWNERSHIP_CONFLICT" });
  assert.equal(creates, 1);
  assert.equal(patches, 0);
});

test("update carries UID/revision and rechecks ownership after a concurrent replacement", async () => {
  let reads = 0;
  const patches: unknown[][] = [];
  const store = resources({
    read: async () => ++reads === 1 ? live() : live({ ...desired(), metadata: { ...desired().metadata, labels: {} } }),
    patch: async (...args: unknown[]) => { patches.push(args); throw error(409); },
  });
  await assert.rejects(() => store.apply(desired()), { code: "KUBERNETES_RESOURCE_OWNERSHIP_CONFLICT" });
  assert.equal(patches.length, 1);
  assert.equal((patches[0][0] as KubernetesObject).metadata!.uid, "uid-original");
  assert.equal((patches[0][0] as KubernetesObject).metadata!.resourceVersion, "opaque:rv-a");
  assert.equal(patches[0][4], false, "never force another field manager's ownership");
});

test("a conflict retry cannot redirect deletion to a replacement with identical ownership labels", async () => {
  let attempts = 0;
  const store = resources({
    read: async () => attempts ? { ...live(), metadata: { ...live().metadata, uid: "replacement" } } : live(),
    delete: async () => { attempts++; throw error(409); },
  });
  await assert.rejects(store.delete(desired(), "uid-original"), { code: "KUBERNETES_STORAGE_CHANGED" });
  assert.equal(attempts, 1);
});

test("delete is guarded by UID and opaque resourceVersion, without forced termination", async () => {
  const calls: unknown[][] = [];
  const store = resources({ read: async () => live(), delete: async (...args: unknown[]) => { calls.push(args); } });
  await store.delete(desired());
  assert.equal(calls.length, 1);
  assert.equal(calls[0][3], undefined, "do not force gracePeriodSeconds=0");
  assert.deepEqual(calls[0][6], {
    preconditions: { uid: "uid-original", resourceVersion: "opaque:rv-a" }, propagationPolicy: "Foreground",
  });
});

test("API timeouts remain failures and system/cluster mutations fail before calling the client", async () => {
  const apiFailure = error(503);
  const store = resources({ read: async () => { throw apiFailure; } });
  await assert.rejects(() => store.apply(desired()), { code: "KUBERNETES_API_ERROR", statusCode: 503 });
  for (const spec of [
    { ...desired(), kind: "Pod" }, { ...desired(), kind: "Namespace" },
    { ...desired(), metadata: { ...desired().metadata, namespace: "system" } },
  ]) {
    await assert.rejects(() => store.apply(spec), { code: "KUBERNETES_RESOURCE_SCOPE_INVALID" });
  }
});

test("create ownership is promoted to SSA under UID/RV guards, preserving other managers and subresources", async () => {
  const external = { manager: "external", operation: "Update", apiVersion: "v1", fieldsType: "FieldsV1", fieldsV1: { "f:spec": { "f:external": {} } } };
  const status = { ...external, manager: "taskhandoff-node-agent", subresource: "status" };
  const owned = { manager: "taskhandoff-node-agent", operation: "Update", apiVersion: "v1", fieldsType: "FieldsV1", fieldsV1: { "f:metadata": { "f:labels": {} }, "f:spec": { "f:ports": {} } } };
  const applied = { ...owned, operation: "Apply", fieldsV1: { "f:spec": { "f:selector": {} } } };
  const original = { ...live(), metadata: { ...live().metadata, managedFields: [external, owned, status, applied] } };
  const originalJson = JSON.stringify(original);
  const calls: unknown[][] = [];
  const store = resources({ read: async () => original, patch: async (...args: unknown[]) => {
    calls.push(args);
    if (calls.length === 1) return { ...original, metadata: { ...original.metadata, resourceVersion: "rv-after-promotion" } };
    return args[0];
  } });
  await store.apply(desired());
  assert.equal(calls.length, 2);
  const metadata = (calls[0][0] as KubernetesObject).metadata!;
  assert.equal(metadata.uid, "uid-original");
  assert.equal(metadata.resourceVersion, "opaque:rv-a");
  assert.equal(calls[0][5], PatchStrategy.MergePatch);
  assert.deepEqual(metadata.managedFields, [external, { ...owned, operation: "Apply", fieldsV1: {
    "f:metadata": { "f:labels": {} }, "f:spec": { "f:ports": {}, "f:selector": {} },
  } }, status]);
  assert.equal((calls[1][0] as KubernetesObject).metadata!.resourceVersion, "rv-after-promotion");
  assert.equal(calls[1][4], false);
  assert.equal(calls[1][5], PatchStrategy.ServerSideApply);
  assert.equal(JSON.stringify(original), originalJson, "do not mutate the read snapshot");
});

test("ownership promotion conflict re-reads and refuses a foreign replacement", async () => {
  let reads = 0, patches = 0;
  const store = resources({ read: async () => ++reads === 1 ? { ...live(), metadata: { ...live().metadata,
    managedFields: [{ manager: "taskhandoff-node-agent", operation: "Update", fieldsType: "FieldsV1", fieldsV1: {} }],
  } } : live({ ...desired(), metadata: { ...desired().metadata, labels: {} } }),
  patch: async () => { patches++; throw error(409); } });
  await assert.rejects(() => store.apply(desired()), { code: "KUBERNETES_RESOURCE_OWNERSHIP_CONFLICT" });
  assert.equal(patches, 1);
});

test("revocation prevents the next write after either a conflict or an ownership promotion", async () => {
  for (const promote of [false, true]) {
    const original = live();
    if (promote) original.metadata!.managedFields = [{ manager: "taskhandoff-node-agent", operation: "Update", fieldsType: "FieldsV1", fieldsV1: {} }];
    let writes = 0;
    const store = resources({ read: async () => original, patch: async () => {
      writes++;
      if (!promote) throw error(409);
      return live();
    } });
    const revoked = Object.assign(new Error("revoked"), { code: "CAPABILITY_UNAVAILABLE", statusCode: 409 });
    await assert.rejects(store.apply(desired(), () => { if (writes) throw revoked; }), failure => failure === revoked);
    assert.equal(writes, 1);
  }
});

test("external SSA conflicts remain failures and SDK bodies/headers never escape", async () => {
  let patches = 0;
  const store = resources({ read: async () => live(), patch: async () => {
    patches++; throw Object.assign(new Error("Secret HTTP body contains credential-canary"), { code: 409, authorizationError: "credential-canary", body: { data: "credential-canary" }, headers: { credential: "credential-canary" } });
  } });
  await assert.rejects(() => store.apply(desired()), (failure: Error & { code?: string; statusCode?: number }) => {
    assert.equal(failure.code, "KUBERNETES_API_CONFLICT");
    assert.equal(failure.statusCode, 409);
    assert.doesNotMatch(String(failure) + JSON.stringify(failure), /credential-canary/);
    return true;
  });
  assert.equal(patches, 3);
});
