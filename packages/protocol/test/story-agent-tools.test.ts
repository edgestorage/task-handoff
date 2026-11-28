import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_STORY_AGENT_TOOL_POLICY,
  normalizeStoryAgentToolPolicy,
  projectStoryAgentToolPolicyForNodeAgent,
  resolveStoryAgentToolNames,
  sanitizeStoryAgentMiniAppToolResolution,
  sanitizeStoryAgentToolResolution,
  sanitizeStoryAgentToolPolicySettings,
  storyAgentPagination,
  StoryAgentActionListResultSchema,
  StoryAgentAutomationCreateInputSchema,
  StoryAgentAutomationStatusSchema,
  StoryAgentAiSessionGetResultSchema,
  StoryAgentAiSessionTurnResultSchema,
  StoryAgentContentSetResultSchema,
  StoryAgentToolPolicySchema,
  StoryAgentToolPolicyUpdateInputSchema,
  StoryAgentMiniAppUpdateInputSchema,
  storyAgentToolPolicyRevisionSource,
} from "../src/story-agent-tools.ts";
import { nodeAgentCapabilitiesFromPublicNode, nodeStoryAgentToolCapabilities, normalizeNodeAgentCapabilities } from "../src/control-plane.ts";
import { supportsNodeStoryDecisionTools, supportsNodeStoryMiniAppTools } from "../src/node-agent-capabilities.ts";

test("Story Agent Tool policy is strict on input and tolerant on consumer reads", () => {
  assert.equal(StoryAgentToolPolicySchema.safeParse({ ...DEFAULT_STORY_AGENT_TOOL_POLICY, unknown: true }).success, false);
  assert.equal(StoryAgentToolPolicyUpdateInputSchema.safeParse({ policy: DEFAULT_STORY_AGENT_TOOL_POLICY, unknown: true }).success, false);
  assert.deepEqual(normalizeStoryAgentToolPolicy({ content: false, actions: true, future: true }), {
    content: false,
    actions: true,
    automations: false,
    aiSessions: false,
    decisions: false,
    miniApps: false,
  });
  // 读方缺失的类别只能归一为“不支持”，不能套用新建 Story 的默认策略。
  assert.deepEqual(normalizeStoryAgentToolPolicy(undefined), {
    content: false,
    actions: false,
    automations: false,
    aiSessions: false,
    decisions: false,
    miniApps: false,
  });
  assert.equal(DEFAULT_STORY_AGENT_TOOL_POLICY.content, true);
  assert.equal(DEFAULT_STORY_AGENT_TOOL_POLICY.decisions, true);
  assert.equal(DEFAULT_STORY_AGENT_TOOL_POLICY.miniApps, false);
  assert.equal(DEFAULT_STORY_AGENT_TOOL_POLICY.actions, false);
});

test("Story Agent Tool policy tolerates old payloads and writers project unsupported categories", () => {
  const revision = "c".repeat(64);
  // Compatibility for v0.0.35: 旧 node-agent 的策略响应没有 decisions 字段，读方按不支持归一。
  assert.deepEqual(sanitizeStoryAgentToolPolicySettings({
    policy: { content: true, actions: true, automations: false, aiSessions: false },
    revision,
    future: true,
  }), {
    policy: { content: true, actions: true, automations: false, aiSessions: false, decisions: false, miniApps: false },
    revision,
  });
  // baseline 类别仍然必填：缺失即视为 payload 不完整，不能静默关闭整个策略。
  assert.throws(() => sanitizeStoryAgentToolPolicySettings({
    policy: { content: true, actions: true, aiSessions: false },
    revision,
  }));

  const policy = { content: true, actions: true, automations: false, aiSessions: false, decisions: true, miniApps: true };
  const legacyCapabilities = { stories: { enabled: true, agentTools: true, agentToolCapabilities: { policy: true } } };
  const decisionCapabilities = { stories: { enabled: true, agentTools: true, agentToolCapabilities: { policy: true, decisions: true } } };
  const currentCapabilities = { stories: { enabled: true, agentTools: true, agentToolCapabilities: { policy: true, decisions: true, miniApps: true } } };
  // Compatibility for v0.0.35 / v0.0.62: 旧节点 strict 请求模型不认识新类别，写方必须整体剥离。
  assert.deepEqual(projectStoryAgentToolPolicyForNodeAgent(policy, legacyCapabilities), {
    content: true,
    actions: true,
    automations: false,
    aiSessions: false,
  });
  assert.deepEqual(projectStoryAgentToolPolicyForNodeAgent(policy, decisionCapabilities), {
    content: true,
    actions: true,
    automations: false,
    aiSessions: false,
    decisions: true,
  });
  assert.deepEqual(projectStoryAgentToolPolicyForNodeAgent(policy, currentCapabilities), policy);
});

test("Story Agent Tool categories resolve deterministically and archive removes mutations", () => {
  const policy = { content: true, actions: true, automations: true, aiSessions: false, decisions: false };
  assert.deepEqual(resolveStoryAgentToolNames(policy), [
    "story_list_content", "story_get_content", "story_set_content", "story_delete_content",
    "story_list_actions", "story_run_action",
    "story_list_automations", "story_create_automation", "story_update_automation",
    "story_delete_automation", "story_run_automation", "story_list_automation_runs",
  ]);
  assert.deepEqual(resolveStoryAgentToolNames(policy, { archived: true }), [
    "story_list_content", "story_get_content", "story_list_actions",
    "story_list_automations", "story_list_automation_runs",
  ]);
  assert.equal(storyAgentToolPolicyRevisionSource(policy), storyAgentToolPolicyRevisionSource({ ...policy }));
  assert.deepEqual(resolveStoryAgentToolNames({ ...policy, decisions: true }), [
    "story_list_content", "story_get_content", "story_set_content", "story_delete_content",
    "story_list_actions", "story_run_action",
    "story_list_automations", "story_create_automation", "story_update_automation",
    "story_delete_automation", "story_run_automation", "story_list_automation_runs",
    "story_request_decision",
  ]);
  assert.deepEqual(resolveStoryAgentToolNames({ ...policy, decisions: true }, { archived: true }), [
    "story_list_content", "story_get_content", "story_list_actions",
    "story_list_automations", "story_list_automation_runs",
  ]);
  assert.deepEqual(resolveStoryAgentToolNames({ ...policy, miniApps: true }), [
    "story_list_content", "story_get_content", "story_set_content", "story_delete_content",
    "story_list_actions", "story_run_action",
    "story_list_automations", "story_create_automation", "story_update_automation",
    "story_delete_automation", "story_run_automation", "story_list_automation_runs",
    "mini_app_list", "mini_app_create", "mini_app_update",
  ]);
  assert.deepEqual(resolveStoryAgentToolNames({ ...policy, miniApps: true }, { archived: true }), [
    "story_list_content", "story_get_content", "story_list_actions", "story_list_automations",
    "story_list_automation_runs", "mini_app_list",
  ]);
});

test("Story Agent Tool resolution ignores unknown tool names", () => {
  const value = sanitizeStoryAgentToolResolution({
    storyId: "story_1",
    policy: DEFAULT_STORY_AGENT_TOOL_POLICY,
    revision: "a".repeat(64),
    enabledTools: ["story_list_content", "story_future_tool"],
    future: true,
  });
  assert.deepEqual(value.enabledTools, ["story_list_content"]);
  assert.deepEqual(value.agentInvocation, { enabledTools: [], allowedTargets: [] });
});

test("mini app tool resolution ignores unknown future tools and deduplicates known tools", () => {
  const value = sanitizeStoryAgentMiniAppToolResolution({
    enabledTools: ["mini_app_list", "future_tool", "mini_app_update", "mini_app_list"],
    future: true,
  });
  assert.deepEqual(value.enabledTools, ["mini_app_list", "mini_app_update"]);
  assert.throws(() => sanitizeStoryAgentMiniAppToolResolution({ enabledTools: [1] }));
});

test("mini app update requires one project path and rejects legacy split package input", () => {
  assert.equal(StoryAgentMiniAppUpdateInputSchema.safeParse({ appId: "mini_app_1", expectedRevision: 1 }).success, false);
  assert.equal(StoryAgentMiniAppUpdateInputSchema.safeParse({
    appId: "mini_app_1",
    expectedRevision: 1,
    projectPath: "/workspace/app",
  }).success, true);
  assert.equal(StoryAgentMiniAppUpdateInputSchema.safeParse({
    appId: "mini_app_1",
    expectedRevision: 1,
    frontendPath: "/workspace/app/frontend",
  }).success, false);
  assert.equal(StoryAgentMiniAppUpdateInputSchema.safeParse({
    appId: "mini_app_1",
    expectedRevision: 1,
    projectPath: "/workspace/app",
    storyId: "story_1",
  }).success, false);
});

test("Automation tool creation only accepts an existing action reference", () => {
  assert.equal(StoryAgentAutomationCreateInputSchema.safeParse({
    actionId: "action_1",
    schedule: { scheduleKind: "interval", intervalMs: 60_000 },
  }).success, true);
  assert.equal(StoryAgentAutomationCreateInputSchema.safeParse({
    action: { id: "action_1", title: "Action", promptTemplate: "Run" },
    schedule: { scheduleKind: "interval", intervalMs: 60_000 },
  }).success, false);
});

test("Story Agent output schemas expose only bounded domain projections", () => {
  assert.deepEqual(StoryAgentContentSetResultSchema.parse({
    title: "Release notes",
    storyPath: "release.md",
    revision: "a".repeat(64),
    size: 42,
  }), {
    title: "Release notes",
    storyPath: "release.md",
    revision: "a".repeat(64),
    size: 42,
  });
  assert.equal(StoryAgentActionListResultSchema.safeParse({
    actions: [{
      id: "action_1",
      title: "Ship",
      promptPreview: "x".repeat(500),
      promptTruncated: true,
      executable: false,
      unavailableReason: "STORY_ACTION_TARGET_REQUIRED",
      targetInstanceId: "private",
    }],
    pagination: { totalItems: 1 },
  }).success, false);
  assert.equal(StoryAgentAutomationStatusSchema.safeParse({
    id: "automation_1",
    actionId: "action_1",
    schedule: { scheduleKind: "interval", intervalMs: 60_000 },
    enabled: true,
    policy: { maxConcurrentRuns: 1, whenBusy: "skip" },
    updatedAt: "2026-09-20T00:00:00.000Z",
    effectiveStatus: "scheduled",
    activeRunCount: 0,
    storyId: "story_1",
  }).success, false);
  assert.deepEqual(storyAgentPagination(21, 1, 20), { totalItems: 21, nextPage: 2 });
  assert.deepEqual(storyAgentPagination(501, 500, 1), { totalItems: 501 });
});

test("Story AI Session Agent outputs exclude Timeline and cache revision fields", () => {
  const ref = { instanceId: "instance_1", sessionId: "session_1" };
  const session = { cwd: "/workspace", modelName: "gpt-5" };
  const pagination = { totalItems: 1 };
  assert.equal(StoryAgentAiSessionGetResultSchema.safeParse({
    ref,
    session,
    turns: [{ id: "turn_1", status: "completed" }],
    pagination,
  }).success, true);
  assert.equal(StoryAgentAiSessionGetResultSchema.safeParse({
    ref,
    session: { ...session, id: "session_1" },
    turns: [{ id: "turn_1", status: "completed" }],
    pagination,
  }).success, false);
  assert.equal(StoryAgentAiSessionTurnResultSchema.safeParse({
    ref,
    turn: { id: "turn_1", status: "completed", userPrompt: "duplicate" },
    items: [{ id: "message_1", type: "user-message", text: "hello" }],
    pagination,
  }).success, false);
  assert.equal(StoryAgentAiSessionTurnResultSchema.safeParse({
    ref,
    turn: { id: "turn_1", status: "completed" },
    items: [{ id: "message_1", turnId: "turn_1", type: "user-message", text: "hello" }],
    pagination,
    timeline: { turnId: "turn_1" },
  }).success, false);
});

test("v0.0.32 capabilities normalize new Story tool domains to unsupported", () => {
  assert.deepEqual(nodeStoryAgentToolCapabilities({ stories: { enabled: true, agentTools: true } }), {
    policy: false,
    actions: false,
    automations: false,
    aiSessionRead: false,
    decisions: false,
    miniApps: false,
  });
  assert.equal(normalizeNodeAgentCapabilities({ stories: { enabled: true, agentTools: true } }).stories.agentTools, true);
});

test("the decisions capability gates only the decision domain", () => {
  const legacy = { stories: { enabled: true, agentTools: true, agentToolCapabilities: { policy: true, actions: true, automations: true, aiSessionRead: true } } };
  assert.equal(supportsNodeStoryDecisionTools(legacy), false);
  assert.equal(nodeStoryAgentToolCapabilities(legacy).policy, true);
  assert.equal(nodeStoryAgentToolCapabilities(legacy).aiSessionRead, true);
  assert.equal(nodeStoryAgentToolCapabilities(legacy).decisions, false);

  const current = { stories: { agentToolCapabilities: { policy: true, decisions: true } } };
  assert.equal(supportsNodeStoryDecisionTools(current), true);
  // capability 缺失只关闭 decision 功能域，不影响 Story 与 AI Session 的既有能力。
  assert.equal(nodeStoryAgentToolCapabilities({ stories: { enabled: true, agentTools: true } }).decisions, false);
  assert.equal(supportsNodeStoryMiniAppTools(current), false);
  assert.equal(supportsNodeStoryMiniAppTools({ stories: { agentToolCapabilities: { miniApps: true } } }), true);
});

test("public Node records expose only their nested node-agent capability document to feature queries", () => {
  const document = { stories: { agentToolCapabilities: { policy: true } } };
  assert.equal(nodeAgentCapabilitiesFromPublicNode({ agent: { capabilities: document } }), document);
  assert.equal(nodeAgentCapabilitiesFromPublicNode({ stories: document.stories }), undefined);
  assert.equal(nodeAgentCapabilitiesFromPublicNode({}), undefined);
});
