import assert from "node:assert/strict";
import test from "node:test";
import {
  MINI_APP_AGENT_TOOL_NAMES,
  MINI_APP_AGENT_TOOL_SCHEMAS,
  MiniAppAgentCreateInputSchema,
  MiniAppAgentUpdateInputSchema,
  sanitizeMiniAppAgentToolResolution,
} from "../src/mini-app-agent-tools.ts";
import { AI_SESSION_AGENT_TOOL_NAMES } from "../src/ai-session-agent-tools.ts";

test("mini app tool resolution ignores unknown future tools and deduplicates known tools", () => {
  const value = sanitizeMiniAppAgentToolResolution({
    enabledTools: ["mini_app_list", "future_tool", "mini_app_update", "mini_app_list"],
    future: true,
  });
  assert.deepEqual(value.enabledTools, ["mini_app_list", "mini_app_update"]);
  assert.throws(() => sanitizeMiniAppAgentToolResolution({ enabledTools: [1] }));
});

test("mini app create and update expose Story binding as optional metadata", () => {
  assert.equal(MiniAppAgentCreateInputSchema.safeParse({ projectPath: "/workspace/app" }).success, true);
  assert.equal(MiniAppAgentCreateInputSchema.safeParse({
    projectPath: "/workspace/app",
    storyId: "story_1",
  }).success, true);
  assert.equal(MiniAppAgentUpdateInputSchema.safeParse({ appId: "mini_app_1", expectedRevision: 1 }).success, false);
  assert.equal(MiniAppAgentUpdateInputSchema.safeParse({
    appId: "mini_app_1",
    expectedRevision: 1,
    projectPath: "/workspace/app",
  }).success, true);
  assert.equal(MiniAppAgentUpdateInputSchema.safeParse({
    appId: "mini_app_1",
    expectedRevision: 1,
    projectPath: "/workspace/app",
    storyId: null,
  }).success, true);
  assert.equal(MiniAppAgentUpdateInputSchema.safeParse({
    appId: "mini_app_1",
    expectedRevision: 1,
    projectPath: "/workspace/app",
    frontendPath: "/workspace/app/frontend",
  }).success, false);
});

test("mini app tools are part of the generic agent tool union but not Story policy tools", () => {
  assert.deepEqual(MINI_APP_AGENT_TOOL_NAMES, ["mini_app_list", "mini_app_create", "mini_app_update"]);
  assert.ok(MINI_APP_AGENT_TOOL_NAMES.every((name) => AI_SESSION_AGENT_TOOL_NAMES.includes(name)));
  assert.deepEqual(Object.keys(MINI_APP_AGENT_TOOL_SCHEMAS), [...MINI_APP_AGENT_TOOL_NAMES]);
});
