import assert from "node:assert/strict";
import { test } from "node:test";
import { effectScope, shallowRef } from "vue";
import { useWorkbenchFileSearch } from "../src/apps/control-plane/workbenchSearch.ts";

test("the latest workbench query owns results even if cancelled requests resolve late", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const scope = effectScope();
  context.after(() => scope.stop());
  const input = shallowRef();
  const calls = [];
  const results = scope.run(() => useWorkbenchFileSearch(() => input.value));
  const search = (query, signal) => new Promise((resolve) => calls.push({ query, signal, resolve }));

  input.value = { search, query: "obsolete before dispatch" };
  input.value = { search, query: "previous workspace" };
  context.mock.timers.tick(160);
  assert.deepEqual(calls.map((call) => call.query), ["previous workspace"]);
  input.value = { search, query: "current workspace" };
  assert.equal(calls[0].signal.aborted, true);
  context.mock.timers.tick(160);
  calls[1].resolve(["current.md"]);
  await Promise.resolve();
  calls[0].resolve(["previous.md"]);
  await Promise.resolve();
  assert.deepEqual(results.value, { phase: "ready", value: ["current.md"] });

  input.value = { search, query: "closing" };
  context.mock.timers.tick(160);
  input.value = undefined;
  assert.equal(calls[2].signal.aborted, true);
  calls[2].resolve(["closed.md"]);
  await Promise.resolve();
  assert.deepEqual(results.value, { phase: "idle" });
});

test("a failed file source has its own status", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const scope = effectScope();
  context.after(() => scope.stop());
  const input = shallowRef();
  const results = scope.run(() => useWorkbenchFileSearch(() => input.value));
  input.value = { query: "file", search: async () => { throw new Error("offline"); } };
  assert.deepEqual(results.value, { phase: "loading" });
  context.mock.timers.tick(160);
  await Promise.resolve();
  assert.deepEqual(results.value, { phase: "failed" });
});
