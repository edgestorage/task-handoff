import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import {
  AgentSubscriptionSharedStore,
  consumeAgentSubscriptionEvent,
  createControlPlaneAgentSubscriptionsApi,
} from "../src/agent-subscriptions.ts";
import type { ControlPlaneClientTransport } from "../src/transport.ts";
import { COMPACT_EVENT_ENVELOPE_VERSION, normalizeEventEnvelope, projectEventEnvelope } from "@task-handoff/protocol/events";
import {
  AgentSubscriptionEventTopic,
  AgentSubscriptionEventType,
  type AgentSubscriptionCatalogModel,
  type AgentSubscriptionEventPayload,
  type AgentSubscriptionSnapshot,
  type AgentSubscriptionUsageSnapshot,
} from "@task-handoff/protocol/agent-subscription";

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => { resolve = next; });
  return { promise, resolve };
}
function wait(ms: number) { return new Promise<void>((resolve) => setTimeout(resolve, ms)); }

const updatedAt = "2026-12-22T12:00:00.000Z";
function snapshot(input: Partial<AgentSubscriptionSnapshot> = {}): AgentSubscriptionSnapshot {
  return {
    streamId: "ags_inst_codex_stream",
    revision: 0,
    state: "authenticated",
    loginPending: false,
    reloadRequired: false,
    account: { email: "person@example.com", planType: "plus" },
    modelsRevision: 0,
    usageRevision: 0,
    updatedAt,
    ...input,
  };
}
function payload(input: Partial<AgentSubscriptionEventPayload> = {}): AgentSubscriptionEventPayload {
  return {
    streamId: "ags_inst_codex_stream",
    revision: 1,
    state: "authenticated",
    loginPending: false,
    reloadRequired: false,
    modelsRevision: 0,
    usageRevision: 0,
    updatedAt,
    ...input,
  };
}
function frame(instanceId: string, agent: string, eventPayload: AgentSubscriptionEventPayload) {
  return {
    type: AgentSubscriptionEventType.Updated,
    topic: AgentSubscriptionEventTopic,
    scope: { instanceId, agent },
    payload: eventPayload,
  };
}
const model = (name: string, extra: Partial<AgentSubscriptionCatalogModel> = {}): AgentSubscriptionCatalogModel => ({
  modelName: name.toUpperCase(),
  modelUpstreamName: name,
  isDefault: false,
  visible: true,
  ...extra,
});
const usage = (revision: number, usedPercent = 12): AgentSubscriptionUsageSnapshot => ({
  streamId: "ags_inst_codex_stream",
  usageRevision: revision,
  windows: [{ id: "primary", usedPercent }],
  updatedAt,
});

test("compact login completion refreshes the pending account once without a page reload", async () => {
  const scope = { instanceId: "inst_a", agent: "codex" };
  let reads = 0;
  const store = new AgentSubscriptionSharedStore({
    async snapshot() {
      return ++reads === 1
        ? snapshot({ state: "not-authenticated", loginPending: true, account: undefined })
        : snapshot({ revision: 1 });
    },
    async models() { throw new Error("Unexpected catalog read"); },
    async modelsDiff() { throw new Error("Unexpected catalog diff"); },
    async usage() { throw new Error("Unexpected usage read"); },
  });
  await store.restore(scope);
  const wire = projectEventEnvelope({
    v: 1, id: "login-completed", seq: 1, createdAt: updatedAt,
    ...frame(scope.instanceId, scope.agent, payload()),
  }, COMPACT_EVENT_ENVELOPE_VERSION, { publicScope: true });
  const update = normalizeEventEnvelope(wire);
  assert.equal((await store.applyEvent(scope, update)).disposition, "applied");
  assert.deepEqual(store.state(scope).snapshot, snapshot({ revision: 1 }));
  assert.equal((await store.applyEvent(scope, update)).disposition, "stale");
  assert.equal(reads, 2);
});

test("sign-out removes account details, catalog and usage without fetching protected data", async () => {
  const scope = { instanceId: "inst_a", agent: "codex" };
  const store = new AgentSubscriptionSharedStore({
    async snapshot() { return snapshot(); },
    async models() { return { streamId: snapshot().streamId, modelsRevision: 0, models: [model("one")], updatedAt }; },
    async modelsDiff() { throw new Error("No catalog reads after sign-out"); },
    async usage() { return usage(0); },
  });
  await store.restore(scope);
  await store.refreshModels(scope);
  await store.refreshUsage(scope);
  await store.applyEvent(scope, frame(scope.instanceId, scope.agent, payload({ state: "not-authenticated", modelsRevision: 1, usageRevision: 1 })));
  const signedOut = store.state(scope);
  assert.equal(signedOut.snapshot?.account, undefined);
  assert.equal(signedOut.snapshot?.state, "not-authenticated");
  assert.equal(signedOut.models, undefined);
  assert.equal(signedOut.usage, undefined);
});

test("shared subscription client exposes snapshot, catalog diff, usage, auth and reload APIs", async () => {
  const requests: Array<{ path: string; method: string; body?: string }> = [];
  const transport: ControlPlaneClientTransport = {
    async request(path, schema, init) {
      requests.push({
        path,
        method: init?.method ?? "GET",
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
      });
      const body = path.includes("/models/diff")
        ? { streamId: "s", fromRevision: 0, modelsRevision: 1, upserted: [], removed: [], updatedAt }
        : path.includes("/models")
          ? { streamId: "s", modelsRevision: 1, models: [], updatedAt }
          : path.endsWith("/usage")
            ? usage(1)
            : path.endsWith("/login")
              ? { interaction: { kind: "device-code", verificationUrl: "https://chatgpt.com/device", userCode: "ABCD" } }
              : path.endsWith("/login/cancel")
                ? { canceled: true }
                : path.endsWith("/reload")
                  ? { snapshot: snapshot({ modelsRevision: 1, usageRevision: 1 }) }
                  : path.endsWith("/logout")
                    ? { snapshot: snapshot({ state: "not-authenticated" }) }
                    : snapshot();
      return schema.parse({ data: body }) as any;
    },
  };
  const api = createControlPlaneAgentSubscriptionsApi(transport);
  assert.equal((await api.snapshot("inst_a", "codex")).streamId, "ags_inst_codex_stream");
  await api.models("inst_a", "codex", { streamId: "s", modelsRevision: 1, cursor: "next" });
  assert.equal(requests.at(-1)?.path, "/api/controlled-instances/inst_a/agent-subscriptions/codex/models?cursor=next&streamId=s&modelsRevision=1");
  await api.modelsDiff("inst_a", "codex", { streamId: "s", fromRevision: 0 });
  assert.equal(requests.at(-1)?.path, "/api/controlled-instances/inst_a/agent-subscriptions/codex/models/diff?streamId=s&fromRevision=0");
  await api.usage("inst_a", "codex");
  await api.login("inst_a", "codex", { confirmReauthorize: true });
  assert.equal(requests.at(-1)?.method, "POST");
  assert.match(requests.at(-1)?.body ?? "", /confirmReauthorize/);
  await api.cancelLogin("inst_a", "codex");
  await api.logout("inst_a", "codex");
  await api.reload("inst_a", "codex", { confirmReload: true });
  assert.match(requests.at(-1)?.body ?? "", /confirmReload/);
  assert.equal(consumeAgentSubscriptionEvent(frame("inst_a", "codex", payload()))?.payload.revision, 1);
  assert.equal(consumeAgentSubscriptionEvent({ type: "other", topic: "other", payload: {} }), undefined);
});

test("shared store restores snapshots, applies versioned catalog diffs, and never polls", async () => {
  const calls: string[] = [];
  let pageCalls = 0;
  const api = {
    async snapshot() { calls.push("snapshot"); return snapshot(); },
    async models(_instanceId: string, _agent: string, query: { cursor?: string } = {}) {
      calls.push(`models:${query.cursor ?? ""}`);
      pageCalls += 1;
      if (!query.cursor) return { streamId: "ags_inst_codex_stream", modelsRevision: 0, models: [model("gpt-5", { isDefault: true }), model("old-a")], nextCursor: "p2", updatedAt };
      return { streamId: "ags_inst_codex_stream", modelsRevision: 0, models: [model("old-b")], updatedAt };
    },
    async modelsDiff(_instanceId: string, _agent: string, query: { fromRevision: number }) {
      calls.push(`diff:${query.fromRevision}`);
      assert.equal(query.fromRevision, 0);
      return { streamId: "ags_inst_codex_stream", fromRevision: 0, modelsRevision: 1, upserted: [model("gpt-5.2")], removed: ["old-b"], updatedAt };
    },
    async usage() { calls.push("usage"); return usage(1, 33); },
  };
  const scopedChanges: string[] = [];
  const store = new AgentSubscriptionSharedStore(api, (scope) => scopedChanges.push(`${scope.instanceId}/${scope.agent}`));
  const scope = { instanceId: "inst_a", agent: "codex" };
  const initial = await store.restore(scope);
  assert.equal(initial.revision, 0);
  assert.deepEqual(calls, ["snapshot"]);
  assert.equal(store.state(scope).models, undefined);

  await Promise.all([store.refreshModels(scope, { ifMissing: true }), store.refreshModels(scope, { ifMissing: true })]);
  assert.deepEqual(store.state(scope).models?.map((entry) => entry.modelUpstreamName), ["gpt-5", "old-a", "old-b"]);
  assert.equal(pageCalls, 2);
  await Promise.all([store.refreshUsage(scope, { ifMissing: true }), store.refreshUsage(scope, { ifMissing: true })]);
  assert.equal(calls.filter((call) => call === "usage").length, 1);
  assert.equal(store.state(scope).usageRevision, 1);
  calls.length = 0;

  const applied = await store.applyEvent(scope, frame("inst_a", "codex", payload({
    revision: 1,
    modelsRevision: 1,
    usageRevision: 1,
  })));
  assert.equal(applied.disposition, "applied");
  assert.deepEqual(calls, ["diff:0"]);
  assert.deepEqual(store.state(scope).models?.map((entry) => entry.modelUpstreamName), ["gpt-5", "old-a", "gpt-5.2"]);
  assert.equal(store.state(scope).modelsRevision, 1);
  assert.equal(store.state(scope).usage?.usageRevision, 1);
  assert.equal(store.state(scope).usage?.windows[0]?.usedPercent, 33);

  const stale = await store.applyEvent(scope, frame("inst_a", "codex", payload({ revision: 1, modelsRevision: 1, usageRevision: 1 })));
  assert.equal(stale.disposition, "stale");
  assert.deepEqual(calls, ["diff:0"]);
  await store.applyEvent(scope, frame("inst_a", "codex", payload({ revision: 2, modelsRevision: 1, usageRevision: 2 })));
  assert.deepEqual(calls, ["diff:0", "usage"]);
  const ignored = await store.applyEvent(scope, frame("inst_other", "codex", payload({ revision: 2 })));
  assert.equal(ignored.disposition, "ignored");
  await wait(30);
  assert.deepEqual(calls, ["diff:0", "usage"]);
  assert.equal(scopedChanges.at(-1), "inst_a/codex");
});

test("shared store reconciles revision gaps and reconnect stream replacement through HTTP snapshots", async () => {
  const calls: string[] = [];
  let snapshotCall = 0;
  let usageCall = 0;
  const api = {
    async snapshot() {
      calls.push(`snapshot:${snapshotCall}`);
      snapshotCall += 1;
      if (snapshotCall === 1) return snapshot({ streamId: "ags_old", revision: 0, modelsRevision: 0, usageRevision: 0 });
      if (snapshotCall === 2) return snapshot({ streamId: "ags_old", revision: 5, modelsRevision: 2, usageRevision: 2 });
      return snapshot({ streamId: "ags_new", revision: 9, modelsRevision: 1, usageRevision: 1, account: { email: "new@example.com" } });
    },
    async models(_instanceId: string, _agent: string, query: { streamId?: string; cursor?: string } = {}) {
      calls.push(`models:${query.streamId}:${query.cursor ?? ""}`);
      return { streamId: query.streamId ?? "ags_new", modelsRevision: query.streamId === "ags_old" ? 0 : 1, models: [query.streamId === "ags_old" ? model("old") : model("new")], updatedAt };
    },
    async modelsDiff(_instanceId: string, _agent: string, query: { streamId?: string; fromRevision: number }) {
      calls.push(`diff:${query.streamId}:${query.fromRevision}`);
      return { streamId: query.streamId ?? "ags_old", fromRevision: query.fromRevision, modelsRevision: 2, upserted: [model("changed")], removed: ["old"], updatedAt };
    },
    async usage() {
      calls.push(`usage:${usageCall}`);
      usageCall += 1;
      return usage(usageCall, usageCall * 10);
    },
  };
  const store = new AgentSubscriptionSharedStore(api);
  const scope = { instanceId: "inst_a", agent: "codex" };
  await store.restore(scope);
  await store.refreshModels(scope);
  await store.refreshUsage(scope);
  calls.length = 0;

  const gap = await store.applyEvent(scope, frame("inst_a", "codex", payload({
    streamId: "ags_old",
    revision: 5,
    modelsRevision: 2,
    usageRevision: 2,
  })));
  assert.equal(gap.disposition, "gap");
  assert.ok(calls.includes("snapshot:1"));
  assert.ok(calls.includes("diff:ags_old:0"));
  assert.ok(calls.includes("usage:1"));
  assert.equal(store.state(scope).modelsRevision, 2);
  assert.deepEqual(store.state(scope).models?.map((entry) => entry.modelUpstreamName), ["changed"]);
  calls.length = 0;

  const reconnected = await store.restore(scope);
  assert.equal(reconnected.streamId, "ags_new");
  assert.equal(store.state(scope).snapshot?.revision, 9);
  assert.equal(store.state(scope).snapshot?.account?.email, "new@example.com");
  assert.deepEqual(calls, ["snapshot:2", "models:ags_new:", "usage:2"]);
  assert.deepEqual(store.state(scope).models?.map((entry) => entry.modelUpstreamName), ["new"]);
  assert.equal(store.state(scope).modelsRevision, 1);
});

test("shared store discards late snapshot and catalog results after a newer generation", async () => {
  const snapshots = [deferred<AgentSubscriptionSnapshot>(), deferred<AgentSubscriptionSnapshot>(), deferred<AgentSubscriptionSnapshot>()];
  let snapshotCalls = 0;
  const diffDeferred = deferred<any>();
  const api = {
    async snapshot() {
      const current = snapshots[snapshotCalls];
      snapshotCalls += 1;
      return current!.promise;
    },
    async models() { return { streamId: "ags_inst_codex_stream", modelsRevision: 0, models: [model("gpt-5")], updatedAt }; },
    async modelsDiff() { return diffDeferred.promise; },
    async usage() { return usage(1); },
  };
  const store = new AgentSubscriptionSharedStore(api);
  const scope = { instanceId: "inst_a", agent: "codex" };
  const first = store.restore(scope);
  const second = store.restore(scope);
  snapshots[0].resolve(snapshot({ revision: 1, streamId: "ags_stale" }));
  await first;
  assert.equal(store.state(scope).snapshot, undefined);
  snapshots[1].resolve(snapshot({ revision: 2 }));
  await second;
  assert.equal(store.state(scope).snapshot?.revision, 2);
  assert.equal(store.state(scope).snapshot?.streamId, "ags_inst_codex_stream");

  await store.refreshModels(scope);
  const event = store.applyEvent(scope, frame("inst_a", "codex", payload({ revision: 3, modelsRevision: 1 })));
  await wait(10);
  const reconnect = store.restore(scope);
  diffDeferred.resolve({ streamId: "ags_inst_codex_stream", fromRevision: 0, modelsRevision: 1, upserted: [model("late")], removed: [], updatedAt });
  await event;
  snapshots[2].resolve(snapshot({ revision: 4, streamId: "ags_inst_codex_stream", modelsRevision: 0 }));
  await reconnect;
  assert.equal(store.state(scope).snapshot?.revision, 4);
  assert.deepEqual(store.state(scope).models?.map((entry) => entry.modelUpstreamName), ["gpt-5"]);
  assert.equal(store.state(scope).modelsRevision, 0);
});

test("shared store isolates instances and agents and falls back to the full catalog on reset", async () => {
  const calls: string[] = [];
  const stateByKey = new Map<string, AgentSubscriptionSnapshot>([
    ["inst_a/codex", snapshot({ streamId: "ags_a_codex", revision: 0 })],
    ["inst_a/opencode", snapshot({ streamId: "ags_a_opencode", revision: 0, account: { email: "other@example.com" } })],
  ]);
  const api = {
    async snapshot(instanceId: string, agent: string) { calls.push(`snapshot:${instanceId}/${agent}`); return stateByKey.get(`${instanceId}/${agent}`)!; },
    async models(_instanceId: string, _agent: string, query: { streamId?: string }) {
      calls.push(`models:${query.streamId}`);
      return { streamId: query.streamId ?? "ags_a_codex", modelsRevision: 1, models: [model("fresh")], updatedAt };
    },
    async modelsDiff() { calls.push("diff"); throw Object.assign(new Error("reset"), { code: "AGENT_SUBSCRIPTION_CATALOG_RESET_REQUIRED", statusCode: 409 }); },
    async usage() { calls.push("usage"); return usage(1); },
  };
  const store = new AgentSubscriptionSharedStore(api);
  const codex = { instanceId: "inst_a", agent: "codex" };
  const opencode = { instanceId: "inst_a", agent: "opencode" };
  await store.restore(codex);
  await store.restore(opencode);
  await store.refreshModels(codex);
  calls.length = 0;
  await store.applyEvent(codex, frame("inst_a", "codex", payload({ streamId: "ags_a_codex", revision: 1, modelsRevision: 1 })));
  assert.ok(calls.includes("diff"));
  assert.ok(calls.includes("models:ags_a_codex"));
  assert.deepEqual(store.state(codex).models?.map((entry) => entry.modelUpstreamName), ["fresh"]);
  assert.equal(store.state(opencode).snapshot?.revision, 0);
  assert.equal(store.state(opencode).snapshot?.account?.email, "other@example.com");
  assert.equal(calls.some((call) => call.includes("opencode") && call !== "snapshot:inst_a/opencode"), false);
});
