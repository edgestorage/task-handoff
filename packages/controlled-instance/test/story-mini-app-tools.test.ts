import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { MiniAppAgentToolService } from "../src/web/mini-app-agent-tools.ts";
import { StoryAgentToolService } from "../src/web/story-tools.ts";

const timestamp = "2026-11-26T00:00:00.000Z";

function session(cwd: string, storyId?: string) {
  return {
    id: "session_1",
    agent: "codex",
    ...(storyId ? { storyId } : {}),
    cwd,
    status: "idle",
    startedAt: timestamp,
    updatedAt: timestamp,
  } as never;
}

test("mini-app Agent tools resolve package paths inside the session workspace without requiring a Story", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-mini-app-tools-"));
  const calls: Array<{ tool: string; args: any }> = [];
  const nodeAgent = {
    enabled: () => true,
    async invokeMiniAppAgentTool(_sessionId: string, tool: string, args: unknown) {
      calls.push({ tool, args });
      return { ok: true };
    },
  };
  const service = new MiniAppAgentToolService(nodeAgent as never);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-mini-app-outside-"));
  try {
    fs.mkdirSync(path.join(root, "app"));
    const current = session(root);

    await service.invoke(current, "mini_app_list", {});
    await service.invoke(current, "mini_app_create", {
      projectPath: "app",
      storyId: "story_1",
    });
    await service.invoke(current, "mini_app_update", {
      appId: "mini_app_1",
      expectedRevision: 1,
      projectPath: "app",
      storyId: null,
    });

    assert.deepEqual(calls[0], { tool: "mini_app_list", args: { page: 1, pageSize: 20 } });
    assert.deepEqual(calls[1]?.args, {
      projectPath: fs.realpathSync(path.join(root, "app")),
      storyId: "story_1",
    });
    assert.deepEqual(calls[2]?.args, {
      appId: "mini_app_1",
      expectedRevision: 1,
      projectPath: fs.realpathSync(path.join(root, "app")),
      storyId: null,
    });

    await assert.rejects(
      () => service.invoke(current, "mini_app_update", { appId: "mini_app_1", expectedRevision: 1 }),
      (error: any) => error.name === "ZodError",
    );
    await assert.rejects(
      () => service.invoke(current, "mini_app_create", {
        projectPath: outside,
      }),
      (error: any) => error.code === "STORY_RUNTIME_PATH_OUTSIDE_WORKSPACE" && error.statusCode === 403,
    );
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("mini-app tools fail closed without a managed Node Agent while Story tools still require a Story", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-mini-app-scope-"));
  const disabledNodeAgent = { enabled: () => false };
  const miniAppService = new MiniAppAgentToolService(disabledNodeAgent as never);
  const storyService = new StoryAgentToolService({
    enabled: () => true,
    async invokeStoryAgentTool() { return { ok: true }; },
    async listStoryContent() { return { documents: [], pagination: { totalItems: 0 } }; },
  } as never);
  try {
    await assert.rejects(
      () => miniAppService.invoke(session(root), "mini_app_list", {}),
      (error: any) => error.code === "MINI_APP_NODE_AGENT_REQUIRED" && error.statusCode === 409,
    );
    await assert.rejects(
      () => storyService.invoke(session(root), "story_list_content", {}),
      (error: any) => error.code === "STORY_CONTEXT_REQUIRED" && error.statusCode === 409,
    );
    await storyService.invoke(session(root, "story_1"), "story_list_content", {});
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
