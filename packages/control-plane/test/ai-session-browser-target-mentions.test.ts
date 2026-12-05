import assert from "node:assert/strict";
import test from "node:test";
import type { ControlledInstance, NodeRuntime } from "@task-handoff/protocol/control-plane";
import { AiSessionActionService } from "../src/control-plane/sessions/ai-session-actions.ts";

const session = {
  id: "ais_browser_target",
  agent: "codex",
  status: "idle",
  phase: "unknown",
};

function instance(capabilities: Record<string, unknown>): ControlledInstance {
  return {
    id: "inst_browser_target",
    nodeId: "node_browser_target",
    config: {},
    capabilities,
    aiSessions: { sessions: [session], runningCount: 0 },
  } as unknown as ControlledInstance;
}

function serviceFor(value: ControlledInstance, requests: string[]) {
  return new AiSessionActionService({
    requireInstance: async () => value,
    requireRuntime: async () => ({} as NodeRuntime),
    request: async (_instance, route) => {
      requests.push(route);
      return {
        sessionId: session.id,
        query: "docs",
        candidates: [],
      };
    },
  });
}

test("browser target catalog proxies only when the instance and provider advertise the protocol", async () => {
  const requests: string[] = [];
  const supported = instance({
    features: {
      aiSessionBrowserTargetMentions: true,
      aiSessionProviders: [{
        agent: "codex",
        actions: {},
        timeline: {},
        mentions: {
          browserTabs: true,
          references: { browserTabs: true },
        },
      }],
    },
  });

  await serviceFor(supported, requests).browserTargetMentionCatalog(
    supported.id,
    session.id,
    "docs",
  );
  assert.deepEqual(requests, ["/ai-sessions/ais_browser_target/mentions/browser-targets?query=docs"]);
});

test("browser target catalog stays closed for an older instance or provider", async () => {
  for (const value of [
    instance({ features: { aiSessionBrowserTargetMentions: false } }),
    instance({
      features: {
        aiSessionBrowserTargetMentions: true,
        aiSessionProviders: [{
          agent: "codex",
          actions: {},
          timeline: {},
          mentions: {
            browserTabs: false,
            references: { browserTabs: false },
          },
        }],
      },
    }),
  ]) {
    const requests: string[] = [];
    await assert.rejects(
      serviceFor(value, requests).browserTargetMentionCatalog(value.id, session.id, ""),
      (error: { code?: string; statusCode?: number }) => (
        error.code === "AI_SESSION_BROWSER_TARGET_MENTIONS_UNSUPPORTED"
        && error.statusCode === 404
      ),
    );
    assert.deepEqual(requests, []);
  }
});
