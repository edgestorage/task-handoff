import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import Fastify from "fastify";
import websocket from "@fastify/websocket";
import WebSocket from "ws";
import type {
  AgentSubscriptionAdapter,
  AgentSubscriptionModelPage,
  AgentSubscriptionNotification,
  AgentSubscriptionStatus,
  AgentSubscriptionUsage,
} from "@task-handoff/ai-session-runtime";
import {
  AgentSubscriptionEventTopic,
  AgentSubscriptionEventType,
  AgentSubscriptionSnapshotSchema,
  type AgentSubscriptionEventPayload,
} from "@task-handoff/protocol/agent-subscription";
import { AgentSubscriptionService } from "../src/web/agent-subscription-service.ts";
import { registerAgentSubscriptionRoutes } from "../src/web/agent-subscription-routes.ts";
import { WebEventBus } from "../src/web/events.ts";

class FakeSubscriptionAdapter implements AgentSubscriptionAdapter {
  status: AgentSubscriptionStatus = { state: "not-authenticated" };
  usage: AgentSubscriptionUsage = {
    windows: [{ id: "primary", usedPercent: 12, windowDurationMinutes: 300, resetsAt: "2026-12-22T12:00:00.000Z" }],
  };
  modelPage: AgentSubscriptionModelPage = {
    models: [
      { modelName: "GPT-5", modelUpstreamName: "gpt-5", isDefault: true, visible: true },
      { modelName: "Hidden", modelUpstreamName: "hidden-model", visible: false },
    ],
  };
  readonly listeners = new Set<(notification: AgentSubscriptionNotification) => void>();
  readonly calls: string[] = [];

  async readStatus() {
    return {
      ...this.status,
      ...(this.status.account ? { account: { ...this.status.account } } : {}),
    };
  }

  subscribe(listener: (notification: AgentSubscriptionNotification) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(notification: AgentSubscriptionNotification) {
    for (const listener of this.listeners) listener(notification);
  }

  async startLogin() {
    this.calls.push("startLogin");
    return { kind: "device-code" as const, verificationUrl: "https://chatgpt.com/device", userCode: "ABCD-EFGH" };
  }

  async cancelLogin() {
    this.calls.push("cancelLogin");
  }

  async logout() {
    this.calls.push("logout");
    this.status = { state: "not-authenticated" };
  }

  async listModels(input: { cursor?: string } = {}) {
    this.calls.push(`listModels:${input.cursor ?? ""}`);
    return this.modelPage;
  }

  async readUsage() {
    this.calls.push("readUsage");
    return this.usage;
  }

  reloadImpl?: () => Promise<AgentSubscriptionStatus>;

  async reload() {
    this.calls.push("reload");
    if (this.reloadImpl) return this.reloadImpl();
    this.status = { state: "authenticated", reloadRequired: false };
    return this.status;
  }

  dispose() {}
}

async function fixture(adapter = new FakeSubscriptionAdapter()) {
  const events = new WebEventBus();
  const service = new AgentSubscriptionService({
    instanceId: "inst_agent_subscription_test",
    registry: { subscription: (agent) => agent === "codex" ? adapter : undefined },
    publish: (payload, agent) => {
      events.publish(AgentSubscriptionEventType.Updated, payload, undefined, undefined, { agent });
    },
    streamId: () => "ags_test_stream",
  });
  const app = Fastify();
  await app.register(websocket);
  registerAgentSubscriptionRoutes({ app, service });
  app.get("/api/events", { websocket: true }, (socket) => {
    events.connect(socket);
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  assert.ok(address && typeof address === "object");
  return { app, service, adapter, port: address.port };
}

function waitForEvent(socket: WebSocket, predicate: (event: Record<string, any>) => boolean) {
  return new Promise<Record<string, any>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for a subscription event.")), 5_000);
    const listener = (raw: WebSocket.RawData) => {
      const event = JSON.parse(String(raw)) as Record<string, any>;
      if (!predicate(event)) return;
      clearTimeout(timer);
      socket.off("message", listener);
      resolve(event);
    };
    socket.on("message", listener);
  });
}

test("snapshot and login keep short-lived device codes out of events", async () => {
  const { app, adapter, port } = await fixture();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/events`);
  await once(socket, "open");
  try {
    const initial = await app.inject({ method: "GET", url: "/api/agent-subscriptions/codex" });
    assert.equal(initial.statusCode, 200, initial.body);
    assert.equal(initial.json().data.state, "not-authenticated");
    assert.equal(initial.json().data.loginPending, false);

    const eventPromise = waitForEvent(socket, (event) => event.type === AgentSubscriptionEventType.Updated);
    const login = await app.inject({ method: "POST", url: "/api/agent-subscriptions/codex/login", payload: {} });
    assert.equal(login.statusCode, 200, login.body);
    assert.equal(login.json().data.interaction.kind, "device-code");
    assert.equal(login.json().data.interaction.userCode, "ABCD-EFGH");

    const event = await eventPromise;
    assert.equal(event.topic, AgentSubscriptionEventTopic);
    assert.deepEqual(event.scope, { agent: "codex" });
    assert.equal(event.payload.revision, 1);
    assert.equal(event.payload.loginPending, true);
    assert.equal("account" in event.payload, false);
    assert.equal("interaction" in event.payload, false);
    assert.equal(JSON.stringify(event).includes("ABCD-EFGH"), false);

    const pending = await app.inject({ method: "GET", url: "/api/agent-subscriptions/codex" });
    assert.equal(pending.json().data.loginPending, true);
    assert.equal(pending.body.includes("ABCD-EFGH"), false);

    adapter.status = { state: "authenticated", account: { email: "user@example.com", planType: "plus" } };
    const authenticated = waitForEvent(socket, (event) => event.payload.revision === 2);
    adapter.emit({ type: "status", status: adapter.status });
    const authenticatedEvent = await authenticated;
    assert.equal(authenticatedEvent.payload.state, "authenticated");
    assert.equal("account" in authenticatedEvent.payload, false);

    const verified = await app.inject({ method: "GET", url: "/api/agent-subscriptions/codex" });
    assert.equal(verified.json().data.state, "authenticated");
    assert.deepEqual(verified.json().data.account, { email: "user@example.com", planType: "plus" });

    const unsupported = await app.inject({ method: "GET", url: "/api/agent-subscriptions/opencode" });
    assert.equal(unsupported.statusCode, 400);
    assert.equal(unsupported.json().error.code, "AGENT_SUBSCRIPTION_UNSUPPORTED");
  } finally {
    socket.close();
    await app.close();
  }
});

test("catalog, usage and operations advance one stream with revisioned snapshots", async () => {
  const { app, adapter } = await fixture();
  try {
    const initial = await app.inject({ method: "GET", url: "/api/agent-subscriptions/codex" });
    assert.equal(initial.statusCode, 200, initial.body);
    assert.equal(initial.json().data.revision, 0);
    assert.equal(initial.json().data.modelsRevision, 0);

    const catalog = await app.inject({ method: "GET", url: "/api/agent-subscriptions/codex/models?streamId=ags_test_stream&modelsRevision=0" });
    assert.equal(catalog.statusCode, 200, catalog.body);
    assert.deepEqual(catalog.json().data.models, [
      { modelName: "GPT-5", modelUpstreamName: "gpt-5", isDefault: true, visible: true },
      { modelName: "Hidden", modelUpstreamName: "hidden-model", visible: false },
    ]);

    adapter.emit({ type: "models-invalidated" });
    const invalidated = await app.inject({ method: "GET", url: "/api/agent-subscriptions/codex" });
    assert.equal(invalidated.json().data.modelsRevision, 1);
    assert.equal(invalidated.json().data.revision, 1);

    const staleCatalog = await app.inject({ method: "GET", url: "/api/agent-subscriptions/codex/models?streamId=ags_test_stream&modelsRevision=0" });
    assert.equal(staleCatalog.statusCode, 409);
    assert.equal(staleCatalog.json().error.code, "AGENT_SUBSCRIPTION_CATALOG_STALE");

    const usage = await app.inject({ method: "GET", url: "/api/agent-subscriptions/codex/usage" });
    assert.equal(usage.statusCode, 200, usage.body);
    assert.equal(usage.json().data.usageRevision, 1);
    assert.equal(usage.json().data.windows[0].usedPercent, 12);

    const repeatedUsage = await app.inject({ method: "GET", url: "/api/agent-subscriptions/codex/usage" });
    assert.equal(repeatedUsage.json().data.usageRevision, 1);
    const afterUsage = await app.inject({ method: "GET", url: "/api/agent-subscriptions/codex" });
    assert.equal(afterUsage.json().data.revision, 2);

    adapter.status = { state: "authenticated", account: { email: "user@example.com" } };
    await app.inject({ method: "GET", url: "/api/agent-subscriptions/codex" });
    const reauthRequired = await app.inject({ method: "POST", url: "/api/agent-subscriptions/codex/login", payload: {} });
    assert.equal(reauthRequired.statusCode, 409);
    assert.equal(reauthRequired.json().error.code, "AGENT_SUBSCRIPTION_REAUTH_REQUIRED");

    const reauthorize = await app.inject({ method: "POST", url: "/api/agent-subscriptions/codex/login", payload: { confirmReauthorize: true } });
    assert.equal(reauthorize.statusCode, 200, reauthorize.body);
    const cancel = await app.inject({ method: "POST", url: "/api/agent-subscriptions/codex/login/cancel" });
    assert.equal(cancel.statusCode, 200, cancel.body);
    assert.equal(cancel.json().data.canceled, true);

    const logout = await app.inject({ method: "POST", url: "/api/agent-subscriptions/codex/logout" });
    assert.equal(logout.statusCode, 200, logout.body);
    assert.equal(logout.json().data.snapshot.state, "not-authenticated");
    assert.deepEqual(
      adapter.calls.filter((call) => !call.startsWith("listModels") && call !== "readUsage"),
      ["startLogin", "cancelLogin", "logout"],
    );

    const snapshot = AgentSubscriptionSnapshotSchema.parse(logout.json().data.snapshot);
    assert.equal(snapshot.streamId, "ags_test_stream");
  } finally {
    await app.close();
  }
});

test("disabling an agent cancels only its pending login without creating a stream", async () => {
  const { app, service, adapter } = await fixture();
  try {
    await service.cancelPendingLoginIfAny("opencode");
    assert.deepEqual(adapter.calls, []);
    await app.inject({ method: "POST", url: "/api/agent-subscriptions/codex/login", payload: {} });
    await service.cancelPendingLoginIfAny("codex");
    assert.deepEqual(adapter.calls.filter((call) => call === "cancelLogin"), ["cancelLogin"]);
    const snapshot = await app.inject({ method: "GET", url: "/api/agent-subscriptions/codex" });
    assert.equal(snapshot.json().data.loginPending, false);
  } finally {
    await app.close();
  }
});

test("a full snapshot never carries a pending login exchange", async () => {
  const { app } = await fixture();
  try {
    await app.inject({ method: "POST", url: "/api/agent-subscriptions/codex/login", payload: {} });
    const response = await app.inject({ method: "GET", url: "/api/agent-subscriptions/codex" });
    const snapshot = AgentSubscriptionSnapshotSchema.parse(response.json().data);
    assert.equal(snapshot.loginPending, true);
    assert.equal("interaction" in snapshot, false);
    assert.equal("userCode" in snapshot, false);
    assert.equal("verificationUrl" in snapshot, false);
  } finally {
    await app.close();
  }
});

test("reload requires confirmation, reports busy conflicts, and returns the rebuilt snapshot", async () => {
  const { app, adapter } = await fixture();
  try {
    adapter.status = { state: "unverified", reloadRequired: true };
    const initial = await app.inject({ method: "GET", url: "/api/agent-subscriptions/codex" });
    assert.equal(initial.json().data.reloadRequired, true);
    const unconfirmed = await app.inject({ method: "POST", url: "/api/agent-subscriptions/codex/reload", payload: {} });
    assert.equal(unconfirmed.statusCode, 409);
    assert.equal(unconfirmed.json().error.code, "AGENT_SUBSCRIPTION_RELOAD_CONFIRMATION_REQUIRED");
    assert.equal(adapter.calls.includes("reload"), false);

    adapter.reloadImpl = async () => {
      throw Object.assign(new Error("Codex shared process is busy."), { code: "AGENT_SUBSCRIPTION_RELOAD_BUSY", statusCode: 409 });
    };
    const busy = await app.inject({ method: "POST", url: "/api/agent-subscriptions/codex/reload", payload: { confirmReload: true } });
    assert.equal(busy.statusCode, 409);
    assert.equal(busy.json().error.code, "AGENT_SUBSCRIPTION_RELOAD_BUSY");

    adapter.reloadImpl = async () => ({ state: "authenticated", account: { email: "user@example.com" }, reloadRequired: false });
    const reloaded = await app.inject({ method: "POST", url: "/api/agent-subscriptions/codex/reload", payload: { confirmReload: true } });
    assert.equal(reloaded.statusCode, 200, reloaded.body);
    assert.equal(reloaded.json().data.snapshot.state, "authenticated");
    assert.equal(reloaded.json().data.snapshot.reloadRequired, false);
    assert.equal(adapter.calls.filter((call) => call === "reload").length, 2);
  } finally {
    await app.close();
  }
});

test("versioned catalog diffs report upserts, removals, empty same-revision diffs, and reset gaps", async () => {
  const { app, adapter } = await fixture();
  try {
    const page = await app.inject({ method: "GET", url: "/api/agent-subscriptions/codex/models" });
    assert.equal(page.statusCode, 200, page.body);
    const streamId = page.json().data.streamId as string;

    adapter.modelPage = {
      models: [
        { modelName: "GPT-5", modelUpstreamName: "gpt-5", isDefault: true, visible: true },
        { modelName: "GPT-5.2", modelUpstreamName: "gpt-5.2", isDefault: false, visible: true },
      ],
    };
    adapter.emit({ type: "models-invalidated" });

    const diff = await app.inject({
      method: "GET",
      url: `/api/agent-subscriptions/codex/models/diff?streamId=${encodeURIComponent(streamId)}&fromRevision=0`,
    });
    assert.equal(diff.statusCode, 200, diff.body);
    assert.equal(diff.json().data.modelsRevision, 1);
    assert.deepEqual(diff.json().data.upserted, [
      { modelName: "GPT-5.2", modelUpstreamName: "gpt-5.2", isDefault: false, visible: true },
    ]);
    assert.deepEqual(diff.json().data.removed, ["hidden-model"]);

    const empty = await app.inject({
      method: "GET",
      url: `/api/agent-subscriptions/codex/models/diff?streamId=${encodeURIComponent(streamId)}&fromRevision=1`,
    });
    assert.equal(empty.statusCode, 200, empty.body);
    assert.deepEqual(empty.json().data.upserted, []);
    assert.deepEqual(empty.json().data.removed, []);

    const wrongStream = await app.inject({
      method: "GET",
      url: "/api/agent-subscriptions/codex/models/diff?streamId=ags_other&fromRevision=0",
    });
    assert.equal(wrongStream.statusCode, 409);
    assert.equal(wrongStream.json().error.code, "AGENT_SUBSCRIPTION_CATALOG_STALE");

    const missingRevision = await app.inject({ method: "GET", url: "/api/agent-subscriptions/codex/models/diff" });
    assert.equal(missingRevision.statusCode, 400);

    adapter.emit({ type: "models-invalidated" });
    const reset = await app.inject({
      method: "GET",
      url: `/api/agent-subscriptions/codex/models/diff?streamId=${encodeURIComponent(streamId)}&fromRevision=0`,
    });
    assert.equal(reset.statusCode, 409);
    assert.equal(reset.json().error.code, "AGENT_SUBSCRIPTION_CATALOG_RESET_REQUIRED");
  } finally {
    await app.close();
  }
});
