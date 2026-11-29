import assert from "node:assert/strict";
import test from "node:test";
import { StoryActionExecutionService } from "../src/stories/action-execution-service.ts";

function fixture(overrides: {
  archivedAt?: string;
  targetInstanceId?: string;
  instanceNodeId?: string;
  fetchImpl?: typeof fetch;
  cwdFolderId?: string;
  workspaceSelection?: { type: "existing-worktree"; repositoryContextId: string; worktreeId: string };
  assistant?: {
    targetInstanceId?: string;
    cwdFolderId?: string;
    runtimeCwd?: string;
  };
} = {}) {
  const instance = {
    id: "instance_1",
    nodeId: overrides.instanceNodeId || "node_1",
    registrationToken: "registration-token",
    runtimeId: "runtime_1",
    runtime: { workspacePath: "/runtime/workspace" },
    workspace: { path: "/legacy/workspace" },
    source: { type: "local-folder", path: "/host/workspace" },
  };
  const story = {
    id: "story_1",
    archivedAt: overrides.archivedAt,
    actions: [{
      id: "action_1",
      title: "Deploy",
      promptTemplate: "Deploy the current release",
      ...(overrides.targetInstanceId === undefined ? { targetInstanceId: "instance_1" } : overrides.targetInstanceId ? { targetInstanceId: overrides.targetInstanceId } : {}),
      sessionPreset: {
        agent: "codex",
        permissionMode: "auto-review",
        cwdFolderId: overrides.cwdFolderId || "folder_1",
        modelSelection: { modelEntityId: "model_1", modelName: "gpt-5" },
        ...(overrides.workspaceSelection ? { workspaceSelection: overrides.workspaceSelection } : {}),
      },
    }],
  };
  const requests: Array<{ url: string; body: unknown; authorization: string | null }> = [];
  const fetchImpl = overrides.fetchImpl || (async (url, init) => {
    requests.push({
      url: String(url),
      body: JSON.parse(String(init?.body)),
      authorization: new Headers(init?.headers).get("authorization"),
    });
    return new Response(JSON.stringify({ data: { disposition: "created", aiSessionId: "session_1" } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  const state = {
    node: { id: "node_1" },
    requireInstance: (id: string) => {
      if (id !== instance.id) throw Object.assign(new Error("Instance not found."), { code: "NODE_INSTANCE_NOT_FOUND", statusCode: 404 });
      return instance;
    },
    localFolders: { get: (id: string) => id === "folder_1" ? { id, path: "/host/workspace/packages/app" } : undefined },
    resolveLocalFolder: (id: string) => id === "folder_1" ? { id, path: "/host/workspace/packages/app" } : undefined,
    requireRuntime: () => ({ type: "docker" }),
  };
  const stories = { automationContext: async (id: string) => id === story.id ? story : undefined };
  const assistantStories = overrides.assistant ? {
    assistantForStory: async (id: string) => id === story.id ? {
      storyId: story.id,
      targetInstanceId: overrides.assistant!.targetInstanceId || instance.id,
      cwdFolderId: overrides.assistant!.cwdFolderId || "folder_assistant",
      revision: 2,
      createdAt: "2026-11-29T00:00:00.000Z",
      updatedAt: "2026-11-29T00:00:00.000Z",
    } : undefined,
    executionPolicy: async (id: string, instanceId: string) => id === story.id ? {
      storyId: story.id,
      nodeId: "node_1",
      targetInstanceId: instanceId,
      cwdFolderId: overrides.assistant!.cwdFolderId || "folder_assistant",
      runtimeCwd: overrides.assistant!.runtimeCwd || "/runtime/assistant",
      revision: 2,
    } : undefined,
  } : undefined;
  return {
    requests,
    service: new StoryActionExecutionService(state as never, stories as never, fetchImpl, async () => "http://instance.local", assistantStories as never),
  };
}

test("Story Action execution resolves the persisted target and preset into one private create request", async () => {
  const { service, requests } = fixture();
  assert.deepEqual(await service.run("story_1", "action_1", "request_1"), {
    targetInstanceId: "instance_1",
    aiSessionId: "session_1",
  });
  assert.equal(requests[0]?.url, "http://instance.local/api/internal/node-agent/story-automation/ai-sessions");
  assert.equal(requests[0]?.authorization, "Bearer registration-token");
  assert.deepEqual(requests[0]?.body, {
    agent: "codex",
    cwd: { type: "runtime-path", path: "/runtime/workspace/packages/app" },
    cwdFolderId: "folder_1",
    message: "Deploy the current release",
    permissionMode: "auto-review",
    clientRequestId: "request_1",
    modelSelection: { modelEntityId: "model_1", modelName: "gpt-5" },
    storyId: "story_1",
  });
});

test("Story Action execution preserves the client request id across retries", async () => {
  const { service, requests } = fixture();
  await service.run("story_1", "action_1", "stable_request");
  await service.run("story_1", "action_1", "stable_request");
  assert.deepEqual(requests.map((request) => (request.body as { clientRequestId: string }).clientRequestId), ["stable_request", "stable_request"]);
});

test("Story Action execution forwards an existing worktree selection", async () => {
  const workspaceSelection = { type: "existing-worktree" as const, repositoryContextId: "repo-context-1", worktreeId: "wt-1" };
  const { service, requests } = fixture({ workspaceSelection });
  await service.run("story_1", "action_1", "request_1");
  assert.deepEqual((requests[0]?.body as { workspaceSelection?: unknown }).workspaceSelection, workspaceSelection);
});

test("historical targetless, archived, and cross-node Actions fail before dispatch", async () => {
  const cases = [
    { fixture: fixture({ targetInstanceId: "" }), code: "STORY_ACTION_TARGET_REQUIRED" },
    { fixture: fixture({ archivedAt: "2026-09-19T00:00:00.000Z" }), code: "STORY_ARCHIVED" },
    { fixture: fixture({ instanceNodeId: "node_2" }), code: "STORY_NODE_MISMATCH" },
  ];
  for (const entry of cases) {
    await assert.rejects(
      () => entry.fixture.service.run("story_1", "action_1", "request_1"),
      (error: any) => error.code === entry.code,
    );
    assert.equal(entry.fixture.requests.length, 0);
  }
});

test("assistant Action execution uses the bound workspace and rejects conflicting workspace settings", async () => {
  const valid = fixture({
    targetInstanceId: "",
    cwdFolderId: "folder_assistant",
    assistant: { runtimeCwd: "/runtime/assistant/project" },
  });
  await valid.service.run("story_1", "action_1", "request_1");
  assert.deepEqual(valid.requests[0]?.body, {
    agent: "codex",
    cwd: { type: "runtime-path", path: "/runtime/assistant/project" },
    cwdFolderId: "folder_assistant",
    message: "Deploy the current release",
    permissionMode: "auto-review",
    clientRequestId: "request_1",
    modelSelection: { modelEntityId: "model_1", modelName: "gpt-5" },
    storyId: "story_1",
  });

  const cases = [
    { fixture: fixture({ assistant: { targetInstanceId: "instance_2" } }), code: "ASSISTANT_STORY_ACTION_INSTANCE_CONFLICT" },
    { fixture: fixture({ cwdFolderId: "folder_conflict", assistant: {} }), code: "ASSISTANT_STORY_ACTION_FOLDER_CONFLICT" },
    {
      fixture: fixture({
        workspaceSelection: { type: "existing-worktree", repositoryContextId: "repo-context-1", worktreeId: "wt-1" },
        assistant: {},
      }),
      code: "ASSISTANT_STORY_WORKTREE_UNSUPPORTED",
    },
  ];
  for (const entry of cases) {
    await assert.rejects(
      () => entry.fixture.service.run("story_1", "action_1", "request_1"),
      (error: any) => error.code === entry.code,
    );
    assert.equal(entry.fixture.requests.length, 0);
  }
});
