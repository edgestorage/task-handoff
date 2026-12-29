import assert from "node:assert/strict";
import test from "node:test";
import { AI_SESSION_AGENT_TOOL_NAMES } from "@task-handoff/protocol/ai-session-agent-tools";
import {
  fallbackAgentToolSurface,
  resolveGlobalAgentTools,
  supportsScopedAgentToolVisibility,
} from "../src/web/agent-tool-scope.ts";

test("Codex and OpenCode use scoped tool visibility while other Agents receive the full surface", () => {
  assert.equal(supportsScopedAgentToolVisibility("codex"), true);
  assert.equal(supportsScopedAgentToolVisibility("opencode"), true);
  assert.equal(supportsScopedAgentToolVisibility("claude"), false);
  assert.deepEqual(fallbackAgentToolSurface(true, AI_SESSION_AGENT_TOOL_NAMES), [...AI_SESSION_AGENT_TOOL_NAMES]);
  assert.equal(fallbackAgentToolSurface(true, []).includes("set_session_trigger"), false);
  assert.equal(fallbackAgentToolSurface(true, []).includes("th_mini_app_call"), false);
  assert.equal(fallbackAgentToolSurface().includes("send_notification"), false);
  assert.equal(fallbackAgentToolSurface(true, []).includes("send_notification"), false);
  assert.equal(fallbackAgentToolSurface(true, []).includes("thctl_instance_connection"), false);
  assert.deepEqual(resolveGlobalAgentTools({ managed: true, instanceTools: [], thctlInstanceConnectionsReady: true }), ["browser_cdp_access"]);
});

test("managed thctl discovery requires both instance permission and runtime readiness", () => {
  const instanceTools = ["send_notification", "thctl_instance_connection"] as const;
  assert.deepEqual(resolveGlobalAgentTools({ managed: true, instanceTools, thctlInstanceConnectionsReady: false }),
    ["send_notification", "browser_cdp_access"]);
  assert.deepEqual(resolveGlobalAgentTools({ managed: true, instanceTools, thctlInstanceConnectionsReady: true }),
    [...instanceTools, "browser_cdp_access"]);
});

test("standalone global tools retain browser and thctl when TH Apps are unavailable", () => {
  assert.deepEqual(resolveGlobalAgentTools({
    instanceTools: [],
    thctlInstanceConnectionsReady: true,
  }), ["browser_cdp_access", "list_session_triggers", "set_session_trigger", "remove_session_trigger", "thctl_instance_connection"]);
});

test("global tools merge the th-mini-app capability without duplicating browser access", () => {
  assert.deepEqual(resolveGlobalAgentTools({
    instanceTools: ["th_mini_app_list", "th_mini_app_create", "th_mini_app_update"],
    thctlInstanceConnectionsReady: false,
  }), [
    "th_mini_app_list",
    "th_mini_app_create",
    "th_mini_app_update",
    "browser_cdp_access",
    "list_session_triggers",
    "set_session_trigger",
    "remove_session_trigger",
  ]);
});
