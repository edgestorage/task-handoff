import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { AiSessionProviderCapability } from "@task-handoff/protocol/control-plane";
import {
  type AgentSubscriptionAdapter,
  type AgentSubscriptionNotification,
  type AgentSubscriptionState,
  type AgentSubscriptionStatus,
} from "../src/agent-subscription-adapter.ts";
import { AiSessionController, type AiSessionControlProvider } from "../src/ai-session-control.ts";
import { AiSessionDiscoveryCoordinator } from "../src/ai-session-discovery.ts";
import { AiSessionProviderRegistry } from "../src/ai-session-provider-registry.ts";
import { AiSessionRegistry } from "../src/ai-session-registry.ts";

class PlainProvider implements AiSessionControlProvider {
  constructor(readonly agent: string) {}

  async interrupt(): Promise<never> {
    throw new Error("not used");
  }
}

class FakeSubscriptionAdapter implements AgentSubscriptionAdapter {
  private readonly listeners = new Set<(notification: AgentSubscriptionNotification) => void>();
  private state: AgentSubscriptionState = "unverified";
  disposed = false;

  async readStatus(): Promise<AgentSubscriptionStatus> {
    return { state: this.state };
  }

  subscribe(listener: (notification: AgentSubscriptionNotification) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  publish(state: AgentSubscriptionState) {
    this.state = state;
    for (const listener of [...this.listeners]) listener({ type: "status", status: { state } });
  }

  async dispose() {
    this.disposed = true;
    this.listeners.clear();
  }
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-subscription-adapter-"));
  const sessions = new AiSessionRegistry({ dir });
  const providers = new AiSessionProviderRegistry(
    new AiSessionController(sessions),
    new AiSessionDiscoveryCoordinator(),
  );
  return { dir, sessions, providers };
}

function providerWithCapability(agent: string): AiSessionControlProvider {
  return Object.assign(new PlainProvider(agent), {
    capability: { agent } as AiSessionProviderCapability,
  });
}

test("subscription adapter routes without a session and disposes independently of its provider", async (t) => {
  const { dir, sessions, providers } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const adapter = new FakeSubscriptionAdapter();
  providers.register({
    agent: "codex",
    controlProvider: providerWithCapability("codex"),
    capability: { agent: "codex" } as AiSessionProviderCapability,
    subscription: adapter,
  });

  assert.equal(sessions.all().length, 0);
  assert.equal(providers.subscription("codex"), adapter);
  assert.equal(providers.requireSubscription("codex"), adapter);
  assert.equal(adapter.startLogin, undefined);
  assert.equal(adapter.logout, undefined);
  assert.equal(adapter.listModels, undefined);
  assert.equal(adapter.readUsage, undefined);
  assert.deepEqual(await adapter.readStatus(), { state: "unverified" });

  const notifications: AgentSubscriptionNotification[] = [];
  const unsubscribe = adapter.subscribe((notification) => notifications.push(notification));
  adapter.publish("authenticated");
  assert.deepEqual(notifications, [{ type: "status", status: { state: "authenticated" } }]);
  unsubscribe();
  adapter.publish("not-authenticated");
  assert.equal(notifications.length, 1);

  await providers.dispose();
  assert.equal(adapter.disposed, true);
});

test("agents without a subscription adapter keep their existing provider behavior", async (t) => {
  const { dir, providers } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  providers.register({
    agent: "gemini",
    controlProvider: providerWithCapability("gemini"),
    capability: { agent: "gemini" } as AiSessionProviderCapability,
  });

  assert.equal(providers.subscription("gemini"), undefined);
  assert.equal(providers.subscription("opencode"), undefined);
  assert.equal(providers.capability("gemini")?.agent, "gemini");
  assert.throws(
    () => providers.requireSubscription("gemini"),
    (error: unknown) => (error as { code?: string }).code === "AGENT_SUBSCRIPTION_UNSUPPORTED",
  );
  assert.throws(
    () => providers.require("opencode"),
    (error: unknown) => (error as { code?: string }).code === "AI_SESSION_PROVIDER_UNAVAILABLE",
  );
});
