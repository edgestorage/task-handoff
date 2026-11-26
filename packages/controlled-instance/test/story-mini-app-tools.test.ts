import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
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

test("mini-app Agent tools resolve package paths inside the session workspace", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-mini-app-tools-"));
  const calls: Array<{ tool: string; args: any }> = [];
  const nodeAgent = {
    enabled: () => true,
    async invokeStoryAgentTool(_sessionId: string, tool: string, args: unknown) {
      calls.push({ tool, args });
      return { ok: true };
    },
  };
  const service = new StoryAgentToolService(nodeAgent as never);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-mini-app-outside-"));
  try {
    fs.mkdirSync(path.join(root, "frontend"));
    fs.mkdirSync(path.join(root, "instance"));
    const current = session(root);

    await service.invoke(current, "mini_app_list", {});
    await service.invoke(current, "mini_app_create", {
      name: "Panel",
      frontendPath: "frontend",
      instancePath: "instance",
    });
    await service.invoke(current, "mini_app_update", {
      appId: "mini_app_1",
      expectedRevision: 1,
      frontendPath: "frontend",
      instancePath: null,
    });

    assert.deepEqual(calls[0], { tool: "mini_app_list", args: { page: 1, pageSize: 20 } });
    assert.equal(calls[1]?.args.frontendPath, fs.realpathSync(path.join(root, "frontend")));
    assert.equal(calls[1]?.args.instancePath, fs.realpathSync(path.join(root, "instance")));
    assert.equal(calls[2]?.args.frontendPath, fs.realpathSync(path.join(root, "frontend")));
    assert.equal(calls[2]?.args.instancePath, null);

    await assert.rejects(
      () => service.invoke(current, "mini_app_update", { appId: "mini_app_1", expectedRevision: 1 }),
      (error: any) => error.code === "MINI_APP_UPDATE_EMPTY" && error.statusCode === 400,
    );
    await assert.rejects(
      () => service.invoke(current, "mini_app_create", {
        name: "Escape",
        frontendPath: outside,
      }),
      (error: any) => error.code === "STORY_RUNTIME_PATH_OUTSIDE_WORKSPACE" && error.statusCode === 403,
    );
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Story-only tools still require a Story while mini-app tools do not", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-mini-app-scope-"));
  const nodeAgent = {
    enabled: () => true,
    async invokeStoryAgentTool() { return { ok: true }; },
  };
  const service = new StoryAgentToolService(nodeAgent as never);
  try {
    await assert.rejects(
      () => service.invoke(session(root), "story_list_content", {}),
      (error: any) => error.code === "STORY_CONTEXT_REQUIRED" && error.statusCode === 409,
    );
    await service.invoke(session(root, "story_1"), "mini_app_list", {});
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
