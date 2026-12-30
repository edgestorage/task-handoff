import assert from "node:assert/strict";
import test from "node:test";
import { supportsNodeStoryAutomationSessionMode } from "../src/node-agent-capabilities.ts";
import {
  StoryActionSchema,
  StoryActionInputSchema,
  StoryAutomationInputSchema,
  StoryAutomationScheduleSchema,
  StoryAutomationUpdateInputSchema,
  StoryAutomationWithActionInputSchema,
  StorySessionPresetSchema,
} from "../src/stories.ts";

test("Story Action treats braces literally and ignores removed parameters", () => {
  const action = StoryActionSchema.parse({ id: "action_1", title: "Deploy", promptTemplate: "Deploy {{environment}}" });
  assert.equal(action.promptTemplate, "Deploy {{environment}}");
  assert.equal("parameters" in StoryActionSchema.parse({ ...action, parameters: [] }), false);
});

test("Action writes allow an assistant-derived target while v0.0.32 records remain readable", () => {
  const historical = { id: "action_1", title: "Deploy", promptTemplate: "Deploy" };
  assert.equal(StoryActionSchema.safeParse(historical).success, true);
  assert.equal(StoryActionInputSchema.safeParse({ title: "Deploy", promptTemplate: "Deploy" }).success, true);
  assert.equal(StoryActionInputSchema.safeParse({ title: "Deploy", promptTemplate: "Deploy", targetInstanceId: "instance_1" }).success, true);
});

test("Story Action presets persist existing worktree selections without mixing legacy Git selection", () => {
  const workspaceSelection = { type: "existing-worktree", repositoryContextId: "repo-context-1", worktreeId: "wt-1" } as const;
  assert.deepEqual(StorySessionPresetSchema.parse({ agent: "codex", workspaceSelection }), { agent: "codex", workspaceSelection });
  assert.throws(() => StorySessionPresetSchema.parse({
    gitSelection: { mode: "worktree", branch: "feature/legacy" },
    workspaceSelection,
  }));
});

test("Story Automation owns schedule and policy wire models without parameter values", () => {
  const input = {
    storyId: "story_1",
    actionId: "action_1",
    schedule: { scheduleKind: "interval", intervalMs: 60_000 },
    enabled: true,
    policy: { maxConcurrentRuns: 1, whenBusy: "queue" },
  };
  assert.equal(StoryAutomationInputSchema.safeParse(input).success, true);
  assert.deepEqual(StoryAutomationInputSchema.parse({ ...input, parameterValues: { environment: "prod" } }), input);
  assert.equal(StoryAutomationScheduleSchema.safeParse({ scheduleKind: "interval", intervalMs: 59_999 }).success, false);
  assert.equal(StoryAutomationScheduleSchema.safeParse({ scheduleKind: "monthly", dayOfMonth: 15, timeOfDay: "09:00", timezone: "UTC" }).success, true);
  assert.equal(StoryAutomationScheduleSchema.safeParse({ scheduleKind: "monthly", dayOfMonth: -1, timeOfDay: "09:00", timezone: "UTC" }).success, true);
  assert.equal(StoryAutomationScheduleSchema.safeParse({ scheduleKind: "monthly", dayOfMonth: -2, timeOfDay: "09:00", timezone: "UTC" }).success, true);
  assert.equal(StoryAutomationScheduleSchema.safeParse({ scheduleKind: "monthly", dayOfMonth: -3, timeOfDay: "09:00", timezone: "UTC" }).success, true);
  assert.equal(StoryAutomationScheduleSchema.safeParse({ scheduleKind: "monthly", dayOfMonth: 0, timeOfDay: "09:00", timezone: "UTC" }).success, false);
  assert.equal(StoryAutomationScheduleSchema.safeParse({ scheduleKind: "monthly", dayOfMonth: 32, timeOfDay: "09:00", timezone: "UTC" }).success, false);
});

test("Story Automation mode is optional for v0.0.85 nodes and only accepts explicit supported choices", () => {
  assert.equal(supportsNodeStoryAutomationSessionMode({ stories: { enabled: true } }), false);
  assert.equal(supportsNodeStoryAutomationSessionMode({ stories: { automationSessionMode: true } }), true);
  assert.equal(supportsNodeStoryAutomationSessionMode({ stories: { automationSessionMode: "true" } }), false);
  for (const sessionMode of ["new", "reuse"]) {
    assert.equal(StoryAutomationUpdateInputSchema.parse({ policy: { sessionMode } }).policy?.sessionMode, sessionMode);
  }
  assert.equal(StoryAutomationUpdateInputSchema.safeParse({ policy: { sessionMode: "random" } }).success, false);
});

test("Story Automation ownership cannot be changed by an update", () => {
  assert.equal(StoryAutomationUpdateInputSchema.safeParse({ storyId: "story_2" }).success, false);
  assert.deepEqual(StoryAutomationUpdateInputSchema.parse({ enabled: false }), { enabled: false });
});

test("Story Automation with Action has one create command input", () => {
  const input = {
    action: { id: "action_1", title: "Deploy", promptTemplate: "Deploy", targetInstanceId: "instance_1" },
    automation: { schedule: { scheduleKind: "interval", intervalMs: 60_000 }, enabled: true, policy: { maxConcurrentRuns: 1, whenBusy: "skip" } },
  };
  assert.equal(StoryAutomationWithActionInputSchema.safeParse(input).success, true);
  assert.deepEqual(StoryAutomationWithActionInputSchema.parse({ ...input, automation: { ...input.automation, storyId: "story_1" } }), input);
});
