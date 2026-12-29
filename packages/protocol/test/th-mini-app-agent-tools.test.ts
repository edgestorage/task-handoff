import assert from "node:assert/strict";
import test from "node:test";
import {
  TH_MINI_APP_AGENT_TOOL_NAMES,
  TH_MINI_APP_AGENT_TOOL_SCHEMAS,
  ThMiniAppAgentCreateInputSchema,
  ThMiniAppAgentUpdateInputSchema,
} from "../src/th-mini-app-agent-tools.ts";
import { AI_SESSION_AGENT_TOOL_NAMES, sanitizeInstanceAgentToolResolution } from "../src/ai-session-agent-tools.ts";
import { ControlledInstanceSchema, UpdateInstanceInputSchema, supportsNodeBuiltInAgentToolSettings } from "../src/control-plane.ts";

test("v0.0.84 instance configs keep all four groups enabled and only capable nodes accept edits", () => {
  for (const config of [undefined, {}, { openCodeBriefToolUpdates: false }]) {
    const stored = ControlledInstanceSchema.shape.config.parse(config);
    assert.equal(stored.sessionTriggerToolsEnabled, true);
    assert.equal(stored.thMiniAppToolsEnabled, true);
    assert.equal(stored.notificationToolsEnabled, true);
    assert.equal(stored.thctlConnectionToolsEnabled, true);
  }
  const config = { sessionTriggerToolsEnabled: false, thMiniAppToolsEnabled: false, notificationToolsEnabled: false, thctlConnectionToolsEnabled: false };
  assert.deepEqual(UpdateInstanceInputSchema.parse({ config: { ...config, future: true } }), { config });
  const stored = ControlledInstanceSchema.shape.config.parse(config);
  for (const field of Object.keys(config) as (keyof typeof config)[]) {
    assert.equal(stored[field], false);
    assert.equal(UpdateInstanceInputSchema.safeParse({ config: { [field]: "false" } }).success, false);
  }
  assert.equal(supportsNodeBuiltInAgentToolSettings({}), false);
  assert.equal(supportsNodeBuiltInAgentToolSettings({ builtInAgentToolSettings: true }), true);
});

test("TH App tool resolution ignores unknown future tools and deduplicates known tools", () => {
  const value = sanitizeInstanceAgentToolResolution({
    enabledTools: ["th_mini_app_list", "future_tool", "th_mini_app_debug_access", "th_mini_app_update", "th_mini_app_list"],
    future: true,
  });
  assert.deepEqual(value.enabledTools, ["th_mini_app_list", "th_mini_app_debug_access", "th_mini_app_update"]);
  assert.deepEqual(
    sanitizeInstanceAgentToolResolution({ enabledTools: TH_MINI_APP_AGENT_TOOL_NAMES }).enabledTools,
    TH_MINI_APP_AGENT_TOOL_NAMES,
  );
  assert.throws(() => sanitizeInstanceAgentToolResolution({ enabledTools: [1] }));
});

test("TH App create and update expose Story binding as optional metadata", () => {
  assert.equal(ThMiniAppAgentCreateInputSchema.safeParse({ projectPath: "/workspace/app" }).success, true);
  assert.equal(ThMiniAppAgentCreateInputSchema.safeParse({
    projectPath: "/workspace/app",
    storyId: "story_1",
  }).success, true);
  assert.equal(ThMiniAppAgentUpdateInputSchema.safeParse({ appId: "th_mini_app_1", expectedRevision: 1 }).success, false);
  assert.equal(ThMiniAppAgentUpdateInputSchema.safeParse({
    appId: "th_mini_app_1",
    expectedRevision: 1,
    projectPath: "/workspace/app",
  }).success, true);
  assert.equal(ThMiniAppAgentUpdateInputSchema.safeParse({
    appId: "th_mini_app_1",
    expectedRevision: 1,
    projectPath: "/workspace/app",
    storyId: null,
  }).success, true);
  assert.equal("frontendPath" in ThMiniAppAgentUpdateInputSchema.parse({
    appId: "th_mini_app_1",
    expectedRevision: 1,
    projectPath: "/workspace/app",
    frontendPath: "/workspace/app/frontend",
  }), false);
});

test("TH App tools are part of the generic agent tool union but not Story policy tools", () => {
  assert.deepEqual(TH_MINI_APP_AGENT_TOOL_NAMES, [
    "th_mini_app_list",
    "th_mini_app_describe",
    "th_mini_app_present",
    "th_mini_app_call",
    "th_mini_app_close",
    "th_mini_app_create",
    "th_mini_app_update",
    "th_mini_app_save",
    "th_mini_app_checkout",
    "th_mini_app_fork",
    "th_mini_app_debug_access",
  ]);
  assert.ok(TH_MINI_APP_AGENT_TOOL_NAMES.every((name) => AI_SESSION_AGENT_TOOL_NAMES.includes(name)));
  assert.deepEqual(Object.keys(TH_MINI_APP_AGENT_TOOL_SCHEMAS), [...TH_MINI_APP_AGENT_TOOL_NAMES]);
});

test("TH App debug access is a non-read-only MCP tool with an explicit result contract", () => {
  const schema = TH_MINI_APP_AGENT_TOOL_SCHEMAS.th_mini_app_debug_access;
  assert.equal(schema.input.safeParse({ appId: "th_mini_app_1", expectedRevision: 1 }).success, true);
  assert.equal(schema.input.safeParse({ requestRef: "request_1" }).success, true);
  assert.equal(schema.input.safeParse({ instanceId: "instance_1" }).success, false);
  assert.equal(schema.output.safeParse({
    status: "ready",
    requestRef: "request_1",
    debugSessionRef: "debug_1",
    targetRef: "target_1",
    appId: "th_mini_app_1",
    revision: 1,
    cdpWebSocketUrl: "wss://control-plane.example.com/th-mini-app-debug/target_1",
    token: "token_1",
    expiresAt: "2026-11-29T12:10:00.000Z",
    protocolVersion: "2026-11-29",
    profile: "th-mini-app-cdp@1",
  }).success, true);
});
