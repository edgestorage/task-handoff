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
  assert.deepEqual(fallbackAgentToolSurface(true), [...AI_SESSION_AGENT_TOOL_NAMES]);
  assert.equal(fallbackAgentToolSurface().includes("send_notification"), false);
  assert.ok(resolveGlobalAgentTools({ managed: true, thMiniAppTools: [], thctlInstanceConnectionsReady: false }).includes("send_notification"));
});

test("standalone global tools retain browser and thctl when TH Mini Apps are unavailable", () => {
  assert.deepEqual(resolveGlobalAgentTools({
    thMiniAppTools: [],
    thctlInstanceConnectionsReady: true,
  }), ["browser_cdp_access", "list_session_triggers", "set_session_trigger", "remove_session_trigger", "thctl_instance_connection"]);
});

test("global tools merge the th-mini-app capability without duplicating browser access", () => {
  assert.deepEqual(resolveGlobalAgentTools({
    thMiniAppTools: ["th_mini_app_list", "th_mini_app_create", "th_mini_app_update"],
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
