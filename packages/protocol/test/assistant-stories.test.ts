import assert from "node:assert/strict";
import test from "node:test";
import {
  ASSISTANT_STORY_PROTOCOL_VERSION,
  ASSISTANT_STORY_TITLE,
  AssistantStoryChangedEventSchema,
  AssistantStorySchema,
  AssistantStorySnapshotSchema,
  AssistantStoryVisibilityInputSchema,
  AssistantStoryWorkspaceUpdateInputSchema,
  sanitizeAssistantStory,
  sanitizeAssistantStoryChangedEvent,
  sanitizeAssistantStoryExecutionPolicy,
  sanitizeAssistantStorySnapshot,
} from "../src/assistant-stories.ts";
import { normalizeNodeAgentCapabilities, supportsNodeAssistantStories } from "../src/node-agent-capabilities.ts";
import { sanitizeLocalAssistantStoryEntry } from "../src/local-assistant-story.ts";
import { StoryListSchema, StorySchema } from "../src/stories.ts";

const timestamp = "2026-11-29T00:00:00.000Z";
const story = {
  id: "story_1",
  ownerNodeId: "node_1",
  title: ASSISTANT_STORY_TITLE,
  documents: [],
  actions: [],
  createdAt: timestamp,
  updatedAt: timestamp,
};
const assistant = {
  storyId: "story_1",
  targetInstanceId: "instance_1",
  cwdFolderId: "folder_1",
  revision: 1,
  createdAt: timestamp,
  updatedAt: timestamp,
};
const snapshot = {
  protocolVersion: ASSISTANT_STORY_PROTOCOL_VERSION,
  nodeId: "node_1",
  story,
  assistant,
};

test("assistant records keep workspace and visibility state outside the base Story model", () => {
  assert.deepEqual(AssistantStorySchema.parse(assistant), assistant);
  assert.deepEqual(AssistantStorySnapshotSchema.parse(snapshot), snapshot);
  assert.equal("assistant" in StorySchema.parse({ ...story, assistant }), false);
  assert.equal("assistant" in StoryListSchema.parse({ stories: [story], assistant }), false);
});

test("assistant writes ignore unknown fields and are revision checked", () => {
  assert.equal(AssistantStoryWorkspaceUpdateInputSchema.safeParse({
    expectedRevision: 2,
    targetInstanceId: "instance_2",
    cwdFolderId: "folder_2",
  }).success, true);
  assert.equal("workspacePath" in AssistantStoryWorkspaceUpdateInputSchema.parse({
    expectedRevision: 2,
    targetInstanceId: "instance_2",
    cwdFolderId: "folder_2",
    workspacePath: "/private/path",
  }), false);
  assert.equal(AssistantStoryVisibilityInputSchema.safeParse({ expectedRevision: 0 }).success, false);
  assert.equal(AssistantStoryVisibilityInputSchema.safeParse({ expectedRevision: 3 }).success, true);
});

test("assistant consumers ignore additive fields but keep the Story payload validated", () => {
  const sanitized = sanitizeAssistantStorySnapshot({
    ...snapshot,
    future: "ignored",
    assistant: { ...assistant, future: "ignored" },
  });
  assert.equal(sanitized.future, undefined);
  assert.equal("future" in sanitized.assistant, false);
  assert.equal(sanitizeAssistantStory({ ...assistant, future: "ignored" }).future, undefined);
  assert.throws(() => sanitizeAssistantStorySnapshot({ ...snapshot, story: { ...story, ownerNodeId: "" } }));
});

test("local assistant entries ignore additive fields and keep the snapshot required", () => {
  const sanitized = sanitizeLocalAssistantStoryEntry({
    status: "available",
    snapshot: { ...snapshot, future: "ignored" },
    future: "ignored",
  });
  assert.equal(sanitized.status, "available");
  assert.equal("future" in sanitized, false);
  assert.deepEqual(sanitizeLocalAssistantStoryEntry({ status: "unavailable", reason: "local-node-offline", nodeId: "node_1", future: true }), {
    status: "unavailable",
    reason: "local-node-offline",
    nodeId: "node_1",
  });
  assert.throws(() => sanitizeLocalAssistantStoryEntry({ status: "available" }));
});

test("assistant events carry only the authoritative identity and revision", () => {
  const event = { storyId: "story_1", nodeId: "node_1", change: "hidden", revision: 4 };
  assert.deepEqual(AssistantStoryChangedEventSchema.parse(event), event);
  assert.equal(sanitizeAssistantStoryChangedEvent({ ...event, hiddenAt: timestamp }).hiddenAt, undefined);
  assert.equal(AssistantStoryChangedEventSchema.safeParse({ ...event, change: "deleted" }).success, false);
});

test("assistant execution policy consumers ignore additive fields", () => {
  const policy = {
    assistant: true,
    protocolVersion: ASSISTANT_STORY_PROTOCOL_VERSION,
    storyId: "story_1",
    nodeId: "node_1",
    targetInstanceId: "instance_1",
    cwdFolderId: "folder_1",
    runtimeCwd: "/runtime/assistant",
    revision: 4,
  };
  assert.deepEqual(sanitizeAssistantStoryExecutionPolicy({ ...policy, future: "ignored" }), policy);
  assert.deepEqual(sanitizeAssistantStoryExecutionPolicy({ assistant: false, future: "ignored" }), { assistant: false });
  assert.throws(() => sanitizeAssistantStoryExecutionPolicy({ ...policy, targetInstanceId: "" }));
});

test("assistant capability is additive, isolated, and queried through one predicate", () => {
  assert.equal(supportsNodeAssistantStories({}), false);
  assert.equal(supportsNodeAssistantStories({ stories: { enabled: true, assistantStories: { defaultEntry: true, workspaceUpdate: true } } }), false);
  assert.equal(supportsNodeAssistantStories({
    stories: { enabled: true, assistantStories: { defaultEntry: true, workspaceUpdate: true, visibility: true } },
  }), true);
  assert.deepEqual(normalizeNodeAgentCapabilities({
    controlPlaneTrust: true,
    stories: { enabled: true, assistantStories: { defaultEntry: true, workspaceUpdate: true, visibility: "yes" } },
  }).stories.assistantStories, { defaultEntry: false, workspaceUpdate: false, visibility: false });
  assert.equal(normalizeNodeAgentCapabilities({
    controlPlaneTrust: true,
    stories: { enabled: true, assistantStories: { defaultEntry: true, workspaceUpdate: true } },
  }).controlPlaneTrust, true);
});
