import assert from "node:assert/strict";
import { test } from "node:test";
import { effectScope, shallowRef } from "vue";
import { createWorkbenchHighlightIntent, useWorkbenchFileSearch } from "../src/apps/control-plane/workbenchSearch.ts";

test("the latest workbench query owns results even if cancelled requests resolve late", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const scope = effectScope();
  context.after(() => scope.stop());
  const input = shallowRef();
  const calls = [];
  const results = scope.run(() => useWorkbenchFileSearch(() => input.value));
  const search = (query, signal) => new Promise((resolve) => calls.push({ query, signal, resolve }));

  input.value = { key: "scope", search, query: "obsolete before dispatch" };
  input.value = { key: "scope", search, query: "previous workspace" };
  context.mock.timers.tick(160);
  assert.deepEqual(calls.map((call) => call.query), ["previous workspace"]);
  input.value = { key: "scope", search, query: "current workspace" };
  assert.equal(calls[0].signal.aborted, true);
  context.mock.timers.tick(160);
  calls[1].resolve(["current.md"]);
  await Promise.resolve();
  calls[0].resolve(["previous.md"]);
  await Promise.resolve();
  assert.deepEqual(results.value, { phase: "ready", value: ["current.md"] });

  input.value = { key: "scope", search, query: "closing" };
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
  input.value = { key: "scope", query: "file", search: async () => { throw new Error("offline"); } };
  assert.deepEqual(results.value, { phase: "loading" });
  context.mock.timers.tick(160);
  await Promise.resolve();
  assert.deepEqual(results.value, { phase: "failed" });
});

test("workbench file search ignores request object churn with the same scope and query", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const scope = effectScope();
  context.after(() => scope.stop());
  const input = shallowRef();
  const calls = [];
  const results = scope.run(() => useWorkbenchFileSearch(() => input.value));
  const search = async (query) => { calls.push(query); return [query]; };

  input.value = { key: "scope", query: "file", search };
  context.mock.timers.tick(160);
  await Promise.resolve();
  input.value = { key: "scope", query: "file", search: async (query) => { calls.push(`${query}:replacement`); return [query]; } };
  context.mock.timers.tick(160);
  await Promise.resolve();

  assert.deepEqual(calls, ["file"]);
  assert.deepEqual(results.value, { phase: "ready", value: ["file"] });
});

test("only user-originated result changes request first-item highlighting", () => {
  const intent = createWorkbenchHighlightIntent();

  assert.equal(intent.consume(true), false);
  intent.request();
  assert.equal(intent.consume(false), false);
  assert.equal(intent.consume(true), true);
  assert.equal(intent.consume(true), false);

  intent.request();
  intent.reset();
  assert.equal(intent.consume(true), false);
});
