import assert from "node:assert/strict";
import test from "node:test";
import { STORY_AGENT_TOOL_NAMES } from "@task-handoff/protocol/story-agent-tools";
import { AI_SESSION_AGENT_TOOL_NAMES } from "@task-handoff/protocol/ai-session-agent-tools";
import { codexThreadConfig } from "../src/codex-app-server/story-tool-config.ts";
import { openCodeSessionPermissionRules } from "../src/opencode/story-tool-permissions.ts";

test("Codex Story MCP config is isolated per thread allowlist", () => {
  assert.deepEqual(codexThreadConfig("high", ["story_list_content", "story_list_actions"]), {
    model_reasoning_effort: "high",
    "mcp_servers.task_handoff.enabled": true,
    "mcp_servers.task_handoff.enabled_tools": ["story_list_content", "story_list_actions"],
    "mcp_servers.th_mini_app.enabled": false,
  });
  assert.deepEqual(codexThreadConfig(undefined, []), {
    "mcp_servers.task_handoff.enabled": false,
    "mcp_servers.th_mini_app.enabled": false,
  });
});

test("OpenCode preserves base rules and appends exact Story allow and deny rules", () => {
  const rules = openCodeSessionPermissionRules(undefined, ["story_list_actions"], [
    { permission: "bash", pattern: "*", action: "ask" },
    { permission: "story_list_content", pattern: "*", action: "allow" },
  ]);

  assert.deepEqual(rules[0], { permission: "bash", pattern: "*", action: "ask" });
  assert.equal(rules.length, AI_SESSION_AGENT_TOOL_NAMES.length + 1);
  for (const name of AI_SESSION_AGENT_TOOL_NAMES) {
    assert.equal(rules.findLast((rule) => rule.permission === name)?.action, name === "story_list_actions" ? "allow" : "deny");
  }
});

test("OpenCode explicit permission mode remains ahead of Story-specific last-match rules", () => {
  const rules = openCodeSessionPermissionRules("full-access", []);
  assert.deepEqual(rules[0], { permission: "*", pattern: "*", action: "allow" });
  assert.equal(rules.at(-1)?.action, "deny");
});

test("OpenCode distinguishes omitted Story policy from an explicit empty allowlist", () => {
  assert.equal(openCodeSessionPermissionRules(undefined, undefined), undefined);

  const denied = openCodeSessionPermissionRules(undefined, [], [
    { permission: "bash", pattern: "*", action: "ask" },
    { permission: "story_list_content", pattern: "*", action: "allow" },
  ]);
  assert.equal(denied.length, AI_SESSION_AGENT_TOOL_NAMES.length + 1);
  assert.deepEqual(denied[0], { permission: "bash", pattern: "*", action: "ask" });
  assert.ok(AI_SESSION_AGENT_TOOL_NAMES.every((name) => denied.findLast((rule) => rule.permission === name)?.action === "deny"));
});

test("Agent invocation is projected into provider thread policy only when granted", () => {
  assert.equal(openCodeSessionPermissionRules(undefined, ["agent_run"]).findLast((rule) => rule.permission === "agent_run")?.action, "allow");
  assert.deepEqual(codexThreadConfig(undefined, ["agent_run"]), {
    "mcp_servers.task_handoff.enabled": true,
    "mcp_servers.task_handoff.enabled_tools": ["agent_run"],
    "mcp_servers.th_mini_app.enabled": false,
  });
});

test("Codex separates Mini App permissions by MCP server while OpenCode uses exact plugin names", () => {
  const tools = ["th_mini_app_list", "th_mini_app_create", "browser_cdp_access"] as const;
  const rules = openCodeSessionPermissionRules(undefined, tools);
  assert.equal(rules.findLast((rule) => rule.permission === "th_mini_app_list")?.action, "allow");
  assert.equal(rules.findLast((rule) => rule.permission === "th_mini_app_update")?.action, "deny");
  assert.equal(rules.findLast((rule) => rule.permission === "browser_cdp_access")?.action, "allow");
  assert.deepEqual(codexThreadConfig(undefined, [...tools], true), {
    "mcp_servers.task_handoff.enabled": true,
    "mcp_servers.task_handoff.enabled_tools": ["browser_cdp_access"],
    "mcp_servers.task_handoff.omit_tools_from": ["deferred", "code_mode"],
    "mcp_servers.th_mini_app.enabled": true,
    "mcp_servers.th_mini_app.enabled_tools": ["th_mini_app_list", "th_mini_app_create"],
  });
  assert.deepEqual(codexThreadConfig(undefined, ["th_mini_app_call"], true), {
    "mcp_servers.task_handoff.enabled": false,
    "mcp_servers.th_mini_app.enabled": true,
    "mcp_servers.th_mini_app.enabled_tools": ["th_mini_app_call"],
  });
});
