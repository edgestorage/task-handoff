const assert = require("node:assert/strict");
const test = require("node:test");

async function helpers() {
  await import("../../../test/support/ts-esm-loader.mjs");
  return import("../src/runtime/kubernetes-workspace-identity.ts");
}

test("workspace identity survives Kubernetes environment reordering and old markers", async () => {
  const { kubernetesWorkspaceIdentity: identity, matchesKubernetesWorkspaceIdentity: matches } = await helpers();
  const env = { TASK_HANDOFF_INSTANCE_ID: "inst_opaque", TASK_HANDOFF_WORKSPACE_GIT_URL: "https://example.test/repo.git",
    TASK_HANDOFF_WORKSPACE_GIT_REF: "main", TASK_HANDOFF_WORKSPACE_GIT_DEPTH: "", TASK_HANDOFF_WORKSPACE_GIT_COMMIT: "",
    TASK_HANDOFF_WORKSPACE_GIT_SUBMODULES: "false", TASK_HANDOFF_WORKSPACE_GIT_LFS: "false" };
  const reordered = Object.fromEntries(Object.entries(env).reverse());
  const oldMarker = JSON.stringify({ instanceId: env.TASK_HANDOFF_INSTANCE_ID,
    source: Object.fromEntries(Object.entries(reordered).filter(([key]) => key.startsWith("TASK_HANDOFF_WORKSPACE_GIT_"))), future: true });
  assert.equal(identity(env), identity(reordered));
  assert.equal(matches(oldMarker, identity(env)), true);
  const restored = { ...env, TASK_HANDOFF_INSTANCE_ID: 'inst_fresh', TASK_HANDOFF_STORAGE_OWNER_ID: env.TASK_HANDOFF_INSTANCE_ID };
  assert.equal(matches(oldMarker, identity(restored)), true);
  assert.equal(matches(oldMarker, identity({ ...restored, TASK_HANDOFF_WORKSPACE_GIT_REF: 'unrelated' })), false);
  assert.equal(matches(oldMarker, identity({ ...env, TASK_HANDOFF_WORKSPACE_GIT_FUTURE_HINT: "ignored" })), true);
  for (const changes of [
    { TASK_HANDOFF_INSTANCE_ID: "inst_other" }, { TASK_HANDOFF_WORKSPACE_GIT_URL: "https://example.test/other.git" },
    { TASK_HANDOFF_WORKSPACE_GIT_REF: "different" }, { TASK_HANDOFF_WORKSPACE_GIT_COMMIT: "a".repeat(40) },
    { TASK_HANDOFF_WORKSPACE_GIT_DEPTH: "5" }, { TASK_HANDOFF_WORKSPACE_GIT_SUBMODULES: "true" },
    { TASK_HANDOFF_WORKSPACE_GIT_LFS: "true" }, { TASK_HANDOFF_WORKSPACE_SUBDIRECTORY: "other" },
  ]) assert.equal(matches(oldMarker, identity({ ...env, ...changes })), false);
  for (const marker of ["malformed", "null", "[]", '{"source":[]}', JSON.stringify({ instanceId: env.TASK_HANDOFF_INSTANCE_ID, source: { TASK_HANDOFF_WORKSPACE_GIT_URL: 5 } })]) {
    assert.equal(matches(marker, identity(env)), false);
  }
});
