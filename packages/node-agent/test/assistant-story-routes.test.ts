import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { ASSISTANT_STORY_TITLE, AssistantStorySnapshotSchema } from "@task-handoff/protocol/assistant-stories";
import { StorySchema } from "@task-handoff/protocol/stories";
import { registerNodeStoryRoutes } from "../src/stories/routes.ts";

const timestamp = "2026-11-29T00:00:00.000Z";
const assistantStory = StorySchema.parse({
  id: "story_assistant",
  ownerNodeId: "node_1",
  title: ASSISTANT_STORY_TITLE,
  actions: [],
  documents: [],
  createdAt: timestamp,
  updatedAt: timestamp,
});
const ordinaryStory = StorySchema.parse({
  ...assistantStory,
  id: "story_ordinary",
  title: "Ordinary",
});
const snapshot = AssistantStorySnapshotSchema.parse({
  protocolVersion: "2026-11-29",
  nodeId: "node_1",
  story: assistantStory,
  assistant: {
    storyId: assistantStory.id,
    targetInstanceId: "instance_1",
    cwdFolderId: "folder_assistant",
    revision: 2,
    createdAt: timestamp,
    updatedAt: timestamp,
  },
});

test("assistant Story routes expose the snapshot, mutations, filtering, and execution policy", async () => {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const authenticated: string[] = [];
  const hidden = {
    ...snapshot,
    assistant: { ...snapshot.assistant, hiddenAt: timestamp, revision: 3 },
  };
  const shown = { ...snapshot, assistant: { ...snapshot.assistant, revision: 4 } };
  const updated = {
    ...snapshot,
    assistant: { ...snapshot.assistant, targetInstanceId: "instance_2", revision: 3 },
  };
  const app = Fastify();
  try {
    registerNodeStoryRoutes(app, {
      node: { id: "node_1" },
      authenticateInstance: (instanceId: string, token?: string) => {
        authenticated.push(`${instanceId}:${token}`);
        return { id: instanceId, nodeId: "node_1", aiSessions: { sessions: [] } };
      },
      listInstances: () => [],
    } as never, {
      list: async () => [ordinaryStory, assistantStory],
    } as never, {
      assistantStories: {
        snapshot: async () => snapshot,
        updateWorkspace: async (...args: unknown[]) => {
          calls.push({ method: "updateWorkspace", args });
          return updated;
        },
        hide: async (...args: unknown[]) => {
          calls.push({ method: "hide", args });
          return hidden;
        },
        show: async (...args: unknown[]) => {
          calls.push({ method: "show", args });
          return shown;
        },
        assistantStoryIds: async () => new Set([assistantStory.id]),
        executionPolicy: async (...args: unknown[]) => {
          calls.push({ method: "executionPolicy", args });
          return {
            storyId: assistantStory.id,
            nodeId: "node_1",
            targetInstanceId: "instance_1",
            cwdFolderId: "folder_assistant",
            runtimeCwd: "/runtime/assistant",
            revision: 2,
          };
        },
      } as never,
    });

    const current = await app.inject({ method: "GET", url: "/api/node-agent/assistant-stories/default" });
    assert.equal(current.statusCode, 200, current.body);
    assert.equal(current.json().data.story.id, assistantStory.id);

    const workspace = await app.inject({
      method: "PUT",
      url: "/api/node-agent/assistant-stories/default/workspace",
      payload: { expectedRevision: 2, targetInstanceId: "instance_2", cwdFolderId: "folder_assistant" },
    });
    assert.equal(workspace.statusCode, 200, workspace.body);
    assert.equal(workspace.json().data.assistant.targetInstanceId, "instance_2");
    assert.equal(workspace.json().data.assistant.cwdFolderId, "folder_assistant");

    const hide = await app.inject({ method: "POST", url: "/api/node-agent/assistant-stories/default/hide", payload: { expectedRevision: 2 } });
    const show = await app.inject({ method: "POST", url: "/api/node-agent/assistant-stories/default/show", payload: { expectedRevision: 3 } });
    assert.equal(hide.statusCode, 200, hide.body);
    assert.equal(show.statusCode, 200, show.body);

    const allStories = await app.inject({ method: "GET", url: "/api/node-agent/stories" });
    const ordinaryStories = await app.inject({ method: "GET", url: "/api/node-agent/stories?excludeAssistantStories=true" });
    assert.deepEqual(allStories.json().data.stories.map((story: { id: string }) => story.id), [ordinaryStory.id, assistantStory.id]);
    assert.deepEqual(ordinaryStories.json().data.stories.map((story: { id: string }) => story.id), [ordinaryStory.id]);

    const policy = await app.inject({
      method: "GET",
      url: `/api/node-agent/instances/instance_1/assistant-story-policy?storyId=${assistantStory.id}`,
      headers: { authorization: "Bearer instance-token" },
    });
    assert.equal(policy.statusCode, 200, policy.body);
    assert.equal(policy.json().data.assistant, true);
    assert.equal(policy.json().data.cwdFolderId, "folder_assistant");
    assert.deepEqual(authenticated, ["instance_1:instance-token"]);
    assert.deepEqual(calls, [
      { method: "updateWorkspace", args: [{ expectedRevision: 2, targetInstanceId: "instance_2", cwdFolderId: "folder_assistant" }] },
      { method: "hide", args: [{ expectedRevision: 2 }] },
      { method: "show", args: [{ expectedRevision: 3 }] },
      { method: "executionPolicy", args: [assistantStory.id, "instance_1"] },
    ]);
  } finally {
    await app.close();
  }
});
