import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as vue from "vue";

function compile(file) {
  const source = readFileSync(new URL(`../src/apps/control-plane/${file}`, import.meta.url), "utf8");
  return ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
}

function load(compiled, modules) {
  const exports = {};
  new Function("require", "exports", "window", compiled)((name) => {
    assert.ok(name in modules, `Unexpected import: ${name}`);
    return modules[name];
  }, exports, { setTimeout, clearTimeout });
  return exports;
}

const compiledFork = compile("useAiSessionFork.ts");
const projection = load(compile("ai-session-projection.ts"), { vue });
const result = { aiSessionId: "forked-session", providerSessionId: "forked-provider" };
const source = { id: "source-session", actions: { fork: true }, status: "idle" };

function setup() {
  const requests = [];
  const errors = [];
  const selected = [];
  const projected = vue.ref();
  let failNext = false;
  let requestCount = 0;
  const { useAiSessionFork } = load(compiledFork, {
    vue,
    "vue-i18n": { useI18n: () => ({ t: (key) => key }) },
    "../../api/queries": { forkAiSession: async (...args) => {
      requests.push(args);
      if (failNext) {
        failNext = false;
        throw new Error("Request failed");
      }
      return result;
    } },
    "../../i18n/apiError": { translateApiError: (error) => error.message },
    "../../lib/random-id": { createBrowserUuid: () => `request-${++requestCount}` },
    "./ai-session-projection": projection,
    "./useControlPlaneToasts": {
      showControlPlaneToast: (message) => errors.push(message),
      showDelayedControlPlaneLoadingToast: () => ({ dismiss() {} }),
    },
  });
  const fork = useAiSessionFork();
  const request = (session, mode, throughTurnId) => fork.requestFork(
    "instance", session, mode,
    (response) => projected.value?.id === response.aiSessionId && projected.value.providerSessionId === response.providerSessionId ? projected.value : undefined,
    (session) => selected.push(session.id),
    throughTurnId,
  );
  return { ...fork, request, requests, errors, projected, selected, failNext: () => { failNext = true; } };
}

test("current-workspace fork waits for the matching authoritative session", async () => {
  const fork = setup();
  const pending = fork.request(source, "current");
  await Promise.resolve();
  assert.equal(fork.isForking("instance", source.id), true);
  assert.equal(fork.request(source, "current"), undefined);
  assert.deepEqual(fork.requests, [["instance", source.id, { clientRequestId: "request-1", workspace: { mode: "current" } }]]);
  fork.projected.value = { id: result.aiSessionId, providerSessionId: "wrong-provider" };
  await Promise.resolve();
  assert.deepEqual(fork.selected, []);
  fork.projected.value = { id: result.aiSessionId, providerSessionId: result.providerSessionId };
  await pending;
  assert.deepEqual(fork.selected, [result.aiSessionId]);
  assert.equal(fork.isForking("instance", source.id), false);
});

test("a running session needs confirmation before forking into a worktree", async () => {
  const fork = setup();
  const running = { ...source, status: "running" };
  fork.request(running, "managed-worktree");
  assert.ok(fork.pendingBusyFork.value);
  assert.deepEqual(fork.requests, []);
  fork.pendingBusyFork.value = undefined;
  await fork.confirmBusyFork();
  assert.deepEqual(fork.requests, []);
  fork.request(running, "managed-worktree");
  fork.projected.value = { id: result.aiSessionId, providerSessionId: result.providerSessionId };
  await fork.confirmBusyFork();
  assert.deepEqual(fork.requests, [["instance", source.id, { clientRequestId: "request-1", workspace: { mode: "managed-worktree" } }]]);
  assert.deepEqual(fork.selected, [result.aiSessionId]);
});

test("unsupported forks are ignored and retrying a historical fork preserves its request ID", async () => {
  const fork = setup();
  await fork.request({ ...source, actions: { fork: false } }, "current");
  assert.deepEqual(fork.requests, []);
  const running = { ...source, status: "running" };
  fork.failNext();
  await fork.request(running, "current", "completed-turn");
  assert.equal(fork.pendingBusyFork.value, undefined);
  assert.deepEqual(fork.errors, ["Request failed"]);
  fork.projected.value = { id: result.aiSessionId, providerSessionId: result.providerSessionId };
  await fork.request(running, "current", "completed-turn");
  assert.equal(fork.requests.length, 2);
  assert.deepEqual(fork.requests[0], ["instance", source.id, { clientRequestId: "request-1", throughTurnId: "completed-turn", workspace: { mode: "current" } }]);
  assert.deepEqual(fork.requests[1], fork.requests[0]);
  assert.deepEqual(fork.selected, [result.aiSessionId]);
});
