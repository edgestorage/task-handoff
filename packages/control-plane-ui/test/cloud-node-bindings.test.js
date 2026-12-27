import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as vue from "vue";
import * as candidates from "../src/apps/control-plane/settings/cloudAccountNodeCandidates.ts";
import * as keys from "../src/api/queryKeys.ts";

const source = readFileSync(new URL("../src/apps/control-plane/settings/useCloudNodeBindings.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;

function setup() {
  const directory = vue.toRefs(vue.reactive({ isPending: true, isFetching: true, error: null, data: undefined }));
  const queries = vue.ref([]);
  const modules = {
    vue,
    "vue-i18n": { useI18n: () => ({ t: (key) => key }) },
    "@tanstack/vue-query": { useQueries: () => queries, useQueryClient: () => ({}) },
    "../../../api/queries": { useCloudAccountNodesQuery: () => directory },
    "../../../api/queryKeys": keys,
    "../../../api/sharedClient": {},
    "./cloudAccountNodeCandidates": candidates,
  };
  const exports = {};
  new Function("require", "exports", compiled)((key) => modules[key], exports);
  const online = { id: "one", status: "online", connectionPath: { kind: "direct" } };
  const slow = { ...online, id: "two" };
  const offline = { ...online, id: "three", status: "offline" };
  const enabled = vue.ref(true);
  const { publication } = exports.useCloudNodeBindings(() => [online, slow, offline], () => ({}), () => enabled.value);
  return { directory, queries, publication, online, slow, offline, enabled };
}

test("cloud publication waits for both queries independently and never acts on a refreshing cache", () => {
  const { directory, queries, publication, online, slow, offline, enabled } = setup();
  const checking = { label: "nodeChecking", actionable: false };
  const unverified = { label: "nodeUnverified", actionable: false };
  const ready = { isSuccess: true, isFetching: false, data: { bound: false } };
  assert.deepEqual(publication(online), checking);
  queries.value = [ready, { isPending: true, isFetching: true }, { isPending: true, isFetching: false }];
  assert.deepEqual(publication(offline), unverified);
  assert.deepEqual(publication(online), checking);
  directory.data.value = { signedIn: true, items: [], nodeRelay: { channels: [] } };
  directory.isPending.value = false;
  assert.deepEqual(publication(online), checking);
  directory.isFetching.value = false;
  assert.deepEqual(publication(online), { label: "nodeAdd", actionable: true });
  assert.deepEqual(publication(slow), checking);
  queries.value[0] = { ...ready, isFetching: true };
  assert.deepEqual(publication(online), checking);
  queries.value[0] = { ...ready, isSuccess: false, isError: true };
  assert.deepEqual(publication(online), unverified);
  queries.value[0] = ready;
  directory.error.value = new Error("directory unavailable");
  assert.deepEqual(publication(online), unverified);
  directory.error.value = null;
  enabled.value = false;
  assert.deepEqual(publication(online), unverified);
});
