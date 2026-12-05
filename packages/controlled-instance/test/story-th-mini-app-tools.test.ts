import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ThMiniAppAgentToolService } from "../src/web/th-mini-app-agent-tools.ts";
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

test("th-mini-app Agent tools resolve package paths inside the session workspace without requiring a Story", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-th-mini-app-tools-"));
  const calls: Array<{ tool: string; args: any }> = [];
  const nodeAgent = {
    enabled: () => true,
    async invokeThMiniAppAgentTool(_sessionId: string, tool: string, args: unknown) {
      calls.push({ tool, args });
      return { ok: true };
    },
  };
  const service = new ThMiniAppAgentToolService(nodeAgent as never);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-th-mini-app-outside-"));
  try {
    fs.mkdirSync(path.join(root, "app"));
    const current = session(root);

    await service.invoke(current, "th_mini_app_list", {});
    await service.invoke(current, "th_mini_app_create", {
      projectPath: "app",
      storyId: "story_1",
    });
    await service.invoke(current, "th_mini_app_update", {
      appId: "th_mini_app_1",
      expectedRevision: 1,
      projectPath: "app",
      storyId: null,
    });
    await service.invoke(current, "th_mini_app_describe", { appId: "th_mini_app_1" });
    await service.invoke(current, "th_mini_app_present", { appId: "th_mini_app_1" });
    await service.invoke(current, "th_mini_app_read", {
      appId: "th_mini_app_1",
      name: "workspace.read",
      arguments: { path: "README.md" },
    });
    await service.invoke(current, "th_mini_app_invoke", {
      appId: "th_mini_app_1",
      name: "workspace.write",
    });
    await service.invoke(current, "th_mini_app_close", {});

    assert.deepEqual(calls[0], { tool: "th_mini_app_list", args: { page: 1, pageSize: 20 } });
    assert.deepEqual(calls[1]?.args, {
      projectPath: fs.realpathSync(path.join(root, "app")),
      storyId: "story_1",
    });
    assert.deepEqual(calls[2]?.args, {
      appId: "th_mini_app_1",
      expectedRevision: 1,
      projectPath: fs.realpathSync(path.join(root, "app")),
      storyId: null,
    });
    assert.deepEqual(calls.slice(3), [
      { tool: "th_mini_app_describe", args: { appId: "th_mini_app_1" } },
      { tool: "th_mini_app_present", args: { appId: "th_mini_app_1" } },
      { tool: "th_mini_app_read", args: { appId: "th_mini_app_1", name: "workspace.read", arguments: { path: "README.md" } } },
      { tool: "th_mini_app_invoke", args: { appId: "th_mini_app_1", name: "workspace.write", arguments: {} } },
      { tool: "th_mini_app_close", args: {} },
    ]);

    await assert.rejects(
      () => service.invoke(current, "th_mini_app_update", { appId: "th_mini_app_1", expectedRevision: 1 }),
      (error: any) => error.name === "ZodError",
    );
    await assert.rejects(
      () => service.invoke(current, "th_mini_app_create", {
        projectPath: outside,
      }),
      (error: any) => error.code === "STORY_RUNTIME_PATH_OUTSIDE_WORKSPACE" && error.statusCode === 403,
    );
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("th-mini-app tools fail closed without a managed Node Agent while Story tools still require a Story", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-th-mini-app-scope-"));
  const disabledNodeAgent = { enabled: () => false };
  const thMiniAppService = new ThMiniAppAgentToolService(disabledNodeAgent as never);
  const storyService = new StoryAgentToolService({
    enabled: () => true,
    async invokeStoryAgentTool() { return { ok: true }; },
    async listStoryContent() { return { documents: [], pagination: { totalItems: 0 } }; },
  } as never);
  try {
    await assert.rejects(
      () => thMiniAppService.invoke(session(root), "th_mini_app_list", {}),
      (error: any) => error.code === "TH_MINI_APP_NODE_AGENT_REQUIRED" && error.statusCode === 409,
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
