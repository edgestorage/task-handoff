import assert from "node:assert/strict";
import test from "node:test";
import { sharedControlPlaneClient } from "../src/api/sharedClient.ts";
import { createThMiniAppWidgetStore } from "../src/apps/control-plane/instance-detail/useThMiniAppWidgetStore.ts";

const instanceId = "inst_0000000000001";
const sessionId = "ai_session_widget";
const appId = "th_mini_app_0000000000001";
const timestamp = "2026-12-05T00:00:00.000Z";

function widgetEvent(revision: number, appRevision: number, reason: "present" | "replaced" | "revision-changed" | "cleared") {
  return {
    type: "th-mini-app.session-widget.changed",
    instanceId,
    sessionId,
    revision,
    reason,
    widget: reason === "cleared" ? null : { appId, appRevision, updatedAt: timestamp },
  };
}

function invocationRequest(invocationId: string) {
  return {
    type: "th-mini-app.agent-invocation.requested",
    invocationId,
    instanceId,
    sessionId,
    appId,
    appRevision: 1,
    tool: "panel.select",
    mode: "read",
    arguments: {},
    expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
  };
}

function invocationCancellation(invocationId: string) {
  return {
    type: "th-mini-app.agent-invocation.cancelled",
    invocationId,
    instanceId,
    sessionId,
    appId,
    appRevision: 1,
    tool: "panel.select",
  };
}

test("session Widget events drive replacement, stale revision rejection, refresh, and dismissal", async () => {
  const client = sharedControlPlaneClient.thMiniApps as unknown as Record<string, unknown>;
  const original = {
    snapshot: client.snapshot,
    widgetEligibility: client.widgetEligibility,
    agentToolCatalog: client.agentToolCatalog,
    dismissSessionWidget: client.dismissSessionWidget,
  };
  client.snapshot = async () => ({ instanceId, revision: 1, apps: [] });
  client.widgetEligibility = async () => ({ instanceId, revision: 1, apps: [] });
  client.agentToolCatalog = async () => ({ instanceId, appId, appRevision: 1, manifestDigest: `sha256:${"0".repeat(64)}`, tools: [] });
  client.dismissSessionWidget = async () => ({
    snapshot: { instanceId, sessionId, revision: 2, widget: null },
    reason: "cleared",
    changed: true,
  });
  try {
    const store = createThMiniAppWidgetStore();
    assert.equal(store.applyEvent(widgetEvent(1, 1, "present")), true);
    assert.equal(store.sessions[`${instanceId}\u0000${sessionId}`]?.snapshot?.widget?.appRevision, 1);
    assert.equal(store.applyEvent(invocationRequest("invocation_1")), true);
    assert.equal(store.sessions[`${instanceId}\u0000${sessionId}`]?.pending.length, 1);

    assert.equal(store.applyEvent(widgetEvent(0, 1, "replaced")), true);
    assert.equal(store.sessions[`${instanceId}\u0000${sessionId}`]?.snapshot?.revision, 1);
    assert.equal(store.sessions[`${instanceId}\u0000${sessionId}`]?.pending.length, 1);

    assert.equal(store.applyEvent(widgetEvent(2, 2, "revision-changed")), true);
    assert.equal(store.sessions[`${instanceId}\u0000${sessionId}`]?.snapshot?.widget?.appRevision, 2);
    assert.equal(store.sessions[`${instanceId}\u0000${sessionId}`]?.pending.length, 0);

    const change = await store.dismiss(instanceId, sessionId, 2);
    assert.equal(change.snapshot.widget, null);
    assert.equal(store.sessions[`${instanceId}\u0000${sessionId}`]?.snapshot?.revision, 2);
  } finally {
    client.snapshot = original.snapshot;
    client.widgetEligibility = original.widgetEligibility;
    client.agentToolCatalog = original.agentToolCatalog;
    client.dismissSessionWidget = original.dismissSessionWidget;
  }
});

test("pending invocations notify mounted listeners and can be removed once", () => {
  const store = createThMiniAppWidgetStore();
  const received: string[] = [];
  const unsubscribe = store.subscribeInvocation(instanceId, sessionId, (request) => received.push(request.invocationId));
  assert.equal(store.applyEvent(invocationRequest("invocation_2")), true);
  assert.deepEqual(received, ["invocation_2"]);
  assert.equal(store.applyEvent(invocationRequest("invocation_2")), true);
  assert.deepEqual(received, ["invocation_2", "invocation_2"]);
  store.removePending(instanceId, sessionId, "invocation_2");
  assert.equal(store.sessions[`${instanceId}\u0000${sessionId}`]?.pending.length, 0);
  unsubscribe();
});

test("frontend invocation cancellation removes pending work and notifies the mounted Widget", () => {
  const store = createThMiniAppWidgetStore();
  const cancelled: string[] = [];
  const unsubscribe = store.subscribeCancellation(instanceId, sessionId, (event) => cancelled.push(event.invocationId));
  assert.equal(store.applyEvent(invocationRequest("invocation_cancel")), true);
  assert.equal(store.applyEvent(invocationCancellation("invocation_cancel")), true);
  assert.equal(store.sessions[`${instanceId}\u0000${sessionId}`]?.pending.length, 0);
  assert.deepEqual(cancelled, ["invocation_cancel"]);
  assert.equal(store.applyEvent(invocationCancellation("invocation_cancel")), true);
  assert.deepEqual(cancelled, ["invocation_cancel", "invocation_cancel"]);
  unsubscribe();
});

test("reconnect reloads authoritative session, Widget, catalog, and pending invocations once", async () => {
  const client = sharedControlPlaneClient.thMiniApps as unknown as Record<string, unknown>;
  const original = {
    snapshot: client.snapshot,
    widgetEligibility: client.widgetEligibility,
    agentToolCatalog: client.agentToolCatalog,
    sessionWidget: client.sessionWidget,
    agentInvocations: client.agentInvocations,
  };
  const calls = { snapshot: 0, eligibility: 0, catalog: 0, session: 0, invocations: 0 };
  const widget = { minHeight: 180, defaultHeight: 320, maxHeight: 640 };
  const otherWidget = { minHeight: 250, defaultHeight: 800, maxHeight: 1010 };
  const app = {
    id: appId,
    instanceId,
    name: "Widget",
    revision: 2,
    stateRevision: 2,
    retention: "saved",
    status: "active",
    frontend: { kind: "frontend", digest: `sha256:${"a".repeat(64)}`, sizeBytes: 10, fileCount: 1 },
    hasBackend: false,
    idleSinceAt: timestamp,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  client.snapshot = async () => { calls.snapshot += 1; return { instanceId, revision: 2, apps: [app] }; };
  client.widgetEligibility = async () => {
    calls.eligibility += 1;
    return { instanceId, revision: 2, apps: [
      { appId, appRevision: 2, surfaces: ["widget"], widget },
      { appId: "other", appRevision: 1, surfaces: ["widget"], widget: otherWidget },
    ] };
  };
  client.agentToolCatalog = async () => {
    calls.catalog += 1;
    return { instanceId, appId, appRevision: 2, manifestDigest: `sha256:${"b".repeat(64)}`, tools: [] };
  };
  client.sessionWidget = async () => {
    calls.session += 1;
    return { instanceId, sessionId, revision: 7, widget: { appId, appRevision: 2, updatedAt: timestamp } };
  };
  client.agentInvocations = async () => {
    calls.invocations += 1;
    return { instanceId, sessionId, invocations: [invocationRequest("invocation_reconnected")] };
  };
  try {
    const store = createThMiniAppWidgetStore();
    const received: string[] = [];
    const unsubscribe = store.subscribeInvocation(instanceId, sessionId, (request) => received.push(request.invocationId));
    await Promise.all([store.loadInstance(instanceId), store.load(instanceId, sessionId)]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, { snapshot: 1, eligibility: 1, catalog: 1, session: 1, invocations: 1 });
    assert.equal(store.sessions[`${instanceId}\u0000${sessionId}`]?.snapshot?.widget?.appRevision, 2);
    assert.equal(store.catalogs[`${instanceId}\u0000${appId}`]?.catalog?.appRevision, 2);
    assert.deepEqual(store.appWidgets[`${instanceId}\u0000${appId}`], widget);
    assert.deepEqual(store.appWidgets[`${instanceId}\u0000other`], otherWidget);

    store.appWidgets[`${instanceId}\u0000${appId}`] = undefined;
    await store.recoverOpen();
    assert.deepEqual(store.appWidgets[`${instanceId}\u0000${appId}`], widget);
    assert.deepEqual(store.appWidgets[`${instanceId}\u0000other`], otherWidget);
    assert.deepEqual(calls, { snapshot: 2, eligibility: 2, catalog: 2, session: 2, invocations: 2 });
    const pending = store.sessions[`${instanceId}\u0000${sessionId}`]?.pending ?? [];
    assert.deepEqual(pending.map((request) => request.invocationId), ["invocation_reconnected"]);
    assert.deepEqual(received, ["invocation_reconnected", "invocation_reconnected"]);
    unsubscribe();
  } finally {
    client.snapshot = original.snapshot;
    client.widgetEligibility = original.widgetEligibility;
    client.agentToolCatalog = original.agentToolCatalog;
    client.sessionWidget = original.sessionWidget;
    client.agentInvocations = original.agentInvocations;
  }
});
