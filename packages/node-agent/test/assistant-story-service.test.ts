import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Fastify from "fastify";
import { ASSISTANT_STORY_TITLE } from "@task-handoff/protocol/assistant-stories";
import { AssistantStoryService } from "../src/stories/assistant-service.ts";
import { StoryAutomationStore } from "../src/stories/automation-store.ts";
import { StoryCommandService } from "../src/stories/command-service.ts";
import { registerNodeStoryRoutes } from "../src/stories/routes.ts";
import { NodeStoryStore } from "../src/stories/store.ts";
import { createStoryDatabaseFixture } from "./story-database-fixture.ts";

function assistantState(fixtures: {
  folders: Map<string, { id: string; path: string; name: string }>;
  instances: Array<{ id: string; nodeId: string; runtimeId: string; runtime: { workspacePath: string }; source: { type: "local-folder"; path: string } }>;
}) {
  return {
    node: { id: "node_1" },
    paths: { storyTrashDir: path.join(os.tmpdir(), "assistant-story-trash") },
    listInstances: () => fixtures.instances,
    requireInstance: (id: string) => {
      const instance = fixtures.instances.find((candidate) => candidate.id === id);
      if (!instance) throw Object.assign(new Error("Instance not found."), { statusCode: 404, code: "NODE_INSTANCE_NOT_FOUND" });
      return instance;
    },
    requireRuntime: (id: string) => ({ id, type: "local" }),
    listLocalFolders: () => [...fixtures.folders.values()],
    resolveLocalFolder: (id: string) => fixtures.folders.get(id),
    createLocalFolder: (input: { name: string; path: string }) => {
      const folder = { id: "folder_assistant", name: input.name, path: input.path };
      fixtures.folders.set(folder.id, folder);
      return folder;
    },
  } as any;
}

async function setup() {
  const fixture = await createStoryDatabaseFixture("task-handoff-assistant-story-");
  const assistantWorkspace = path.join(fixture.dataDir, "config", "th-assistant");
  const instance = {
    id: "instance_local",
    nodeId: "node_1",
    runtimeId: "runtime_local_host",
    runtime: { workspacePath: "/workspace" },
    source: { type: "local-folder" as const, path: "/tmp/workspace" },
  };
  const folders = new Map<string, { id: string; path: string; name: string }>();
  const state = assistantState({ folders, instances: [instance] });
  const stories = new NodeStoryStore(fixture.paths, "node_1", fixture.repository);
  await stories.init();
  const events: unknown[] = [];
  const service = new AssistantStoryService(state, stories, fixture.repository, {
    workspacePath: assistantWorkspace,
    publish: (event) => events.push(event),
  });
  return { ...fixture, assistantWorkspace, instance, folders, state, stories, service, events };
}

test("default assistant creation is atomic, idempotent, and uses the dedicated assistant folder", async () => {
  const context = await setup();
  try {
    const first = await context.service.initialize(context.instance.id);
    assert.equal(first.status, "created");
    assert.equal(first.snapshot.story.title, ASSISTANT_STORY_TITLE);
    assert.equal(first.snapshot.assistant.targetInstanceId, context.instance.id);
    assert.equal(first.snapshot.assistant.revision, 1);
    assert.equal(fs.existsSync(context.assistantWorkspace), true);
    const assistantFolder = context.folders.get(first.snapshot.assistant.cwdFolderId);
    assert.equal(assistantFolder?.path, context.assistantWorkspace);
    assert.equal(context.events.length, 1);

    const pointer = await context.repository.assistantStories.getDefault();
    assert.equal(pointer?.storyId, first.snapshot.story.id);
    assert.equal((await context.repository.assistantStories.list()).length, 1);
    assert.equal((await context.repository.stories.list()).length, 1);

    const restarted = new AssistantStoryService(context.state, context.stories, context.repository, {
      workspacePath: context.assistantWorkspace,
      publish: (event) => context.events.push(event),
    });
    const second = await restarted.initialize(context.instance.id);
    assert.equal(second.status, "already-initialized");
    assert.equal(second.snapshot.story.id, first.snapshot.story.id);
    assert.equal(second.snapshot.story.title, ASSISTANT_STORY_TITLE);
    assert.equal(context.events.length, 1);

    const hidden = await restarted.hide({ expectedRevision: 1 });
    assert.ok(hidden.assistant.hiddenAt);
    assert.equal(hidden.assistant.revision, 2);
    assert.equal((await context.repository.stories.get(first.snapshot.story.id))?.archivedAt, null);
    await assert.rejects(() => restarted.show({ expectedRevision: 1 }), (error: any) => error.code === "ASSISTANT_STORY_REVISION_CONFLICT");

    const shown = await restarted.show({ expectedRevision: 2 });
    assert.equal(shown.assistant.hiddenAt, undefined);
    assert.equal(shown.assistant.revision, 3);

    await assert.rejects(() => context.stories.archive(first.snapshot.story.id), (error: any) => error.code === "ASSISTANT_STORY_LIFECYCLE_FORBIDDEN");
    await assert.rejects(() => context.stories.deleteRecord(first.snapshot.story.id), (error: any) => error.code === "ASSISTANT_STORY_LIFECYCLE_FORBIDDEN");
    assert.equal((await context.repository.stories.get(first.snapshot.story.id))?.archivedAt, null);
  } finally {
    await context.close();
  }
});

test("assistant title is persisted and immutable while other Story settings remain editable", async () => {
  const context = await setup();
  try {
    const initialized = await context.service.initialize(context.instance.id);
    assert.equal((await context.repository.stories.get(initialized.snapshot.story.id))?.title, ASSISTANT_STORY_TITLE);

    await assert.rejects(
      () => context.stories.update(initialized.snapshot.story.id, { title: "Renamed Assistant" }),
      (error: any) => error.code === "ASSISTANT_STORY_NAME_IMMUTABLE" && error.statusCode === 409,
    );
    assert.equal((await context.repository.stories.get(initialized.snapshot.story.id))?.title, ASSISTANT_STORY_TITLE);

    const updated = await context.stories.update(initialized.snapshot.story.id, {
      description: "Still editable",
      actions: [{ title: "Review", promptTemplate: "Review the workspace." }],
    });
    assert.equal(updated.title, ASSISTANT_STORY_TITLE);
    assert.equal(updated.description, "Still editable");
    assert.equal(updated.actions[0]?.title, "Review");
  } finally {
    await context.close();
  }
});

test("assistant initialization normalizes a legacy persisted title", async () => {
  const context = await setup();
  try {
    const initialized = await context.service.initialize(context.instance.id);
    await context.repository.stories.update(initialized.snapshot.story.id, { title: "Assistant" });
    const restarted = new AssistantStoryService(context.state, context.stories, context.repository, {
      workspacePath: context.assistantWorkspace,
      publish: (event) => context.events.push(event),
    });
    const normalized = await restarted.initialize(context.instance.id);
    assert.equal(normalized.status, "already-initialized");
    assert.equal(normalized.snapshot.story.title, ASSISTANT_STORY_TITLE);
    assert.equal((await context.repository.stories.get(initialized.snapshot.story.id))?.title, ASSISTANT_STORY_TITLE);
  } finally {
    await context.close();
  }
});

test("assistant working folder is immutable and instance validation remains same-node", async () => {
  const context = await setup();
  try {
    const initialized = await context.service.initialize(context.instance.id);
    const secondFolder = { id: "folder_second", path: path.join(context.dataDir, "second"), name: "Second" };
    fs.mkdirSync(secondFolder.path, { recursive: true });
    context.folders.set(secondFolder.id, secondFolder);

    await assert.rejects(() => context.service.updateWorkspace({
      expectedRevision: initialized.snapshot.assistant.revision,
      targetInstanceId: context.instance.id,
      cwdFolderId: secondFolder.id,
    }), (error: any) => error.code === "ASSISTANT_STORY_FOLDER_IMMUTABLE");
    const unchanged = await context.service.updateWorkspace({
      expectedRevision: initialized.snapshot.assistant.revision,
      targetInstanceId: context.instance.id,
      cwdFolderId: initialized.snapshot.assistant.cwdFolderId,
    });
    assert.equal(unchanged.assistant.cwdFolderId, initialized.snapshot.assistant.cwdFolderId);
    assert.equal(unchanged.assistant.revision, initialized.snapshot.assistant.revision);
    assert.equal(context.events.length, 1);
    await assert.rejects(() => context.service.updateWorkspace({
      expectedRevision: initialized.snapshot.assistant.revision + 1,
      targetInstanceId: context.instance.id,
      cwdFolderId: initialized.snapshot.assistant.cwdFolderId,
    }), (error: any) => error.code === "ASSISTANT_STORY_REVISION_CONFLICT");
    await assert.rejects(() => context.service.updateWorkspace({
      expectedRevision: initialized.snapshot.assistant.revision,
      targetInstanceId: "instance_missing",
      cwdFolderId: initialized.snapshot.assistant.cwdFolderId,
    }), (error: any) => error.code === "NODE_INSTANCE_NOT_FOUND");
  } finally {
    await context.close();
  }
});

test("default assistant initialization selects the Local Runtime instance without an explicit id", async () => {
  const context = await setup();
  try {
    const docker = {
      id: "instance_docker",
      nodeId: "node_1",
      runtimeId: "runtime_docker",
      runtime: { workspacePath: "/workspace" },
      source: { type: "local-folder" as const, path: "/tmp/workspace" },
    };
    context.state.listInstances = () => [docker, context.instance];
    context.state.requireRuntime = (id: string) => ({ id, type: id === "runtime_docker" ? "docker" : "local" });
    const initialized = await context.service.initialize();
    assert.equal(initialized.snapshot.assistant.targetInstanceId, context.instance.id);
  } finally {
    await context.close();
  }
});

test("assistant initialization recovers a missing default Story without changing ordinary Stories", async () => {
  const context = await setup();
  try {
    const ordinary = await context.stories.create({ title: "Ordinary", actions: [] });
    const first = await context.service.initialize(context.instance.id);
    context.database.client.exec("PRAGMA foreign_keys = OFF");
    await context.repository.stories.delete(first.snapshot.story.id);
    context.database.client.exec("PRAGMA foreign_keys = ON");
    assert.ok(await context.repository.assistantStories.getDefault());

    const restarted = new AssistantStoryService(context.state, context.stories, context.repository, {
      workspacePath: context.assistantWorkspace,
      publish: (event) => context.events.push(event),
    });
    const recovered = await restarted.initialize(context.instance.id);
    assert.equal(recovered.status, "recovered");
    assert.notEqual(recovered.snapshot.story.id, first.snapshot.story.id);
    assert.equal((await context.repository.assistantStories.getDefault())?.storyId, recovered.snapshot.story.id);
    assert.equal((await context.repository.stories.get(ordinary.id))?.title, "Ordinary");
    assert.equal((await context.repository.stories.list()).length, 2);
  } finally {
    await context.close();
  }
});

test("assistant initialization failure leaves ordinary Story storage usable", async () => {
  const fixture = await createStoryDatabaseFixture("task-handoff-assistant-failure-");
  try {
    const stories = new NodeStoryStore(fixture.paths, "node_1", fixture.repository);
    await stories.init();
    const folders = new Map<string, { id: string; path: string; name: string }>();
    const instances: Array<{ id: string; nodeId: string; runtimeId: string; runtime: { workspacePath: string }; source: { type: "local-folder"; path: string } }> = [];
    const state = assistantState({ folders, instances });
    const service = new AssistantStoryService(state, stories, fixture.repository, {
      workspacePath: path.join(fixture.dataDir, "assistant"),
    });
    await assert.rejects(() => service.initialize(), (error: any) => error.code === "ASSISTANT_STORY_DEFAULT_INSTANCE_UNAVAILABLE");
    assert.equal(service.status().ready, false);
    const ordinary = await stories.create({ title: "Still works", actions: [] });
    assert.equal((await stories.get(ordinary.id))?.title, "Still works");

    instances.push({
      id: "instance_local",
      nodeId: "node_1",
      runtimeId: "runtime_local_host",
      runtime: { workspacePath: "/workspace" },
      source: { type: "local-folder", path: "/tmp/workspace" },
    });
    const retried = await service.initialize();
    assert.equal(retried.status, "created");
    assert.equal(service.status().ready, true);
    assert.equal(retried.snapshot.assistant.targetInstanceId, "instance_local");
  } finally {
    await fixture.close();
  }
});

test("N-1 Story routes still read the assistant while lifecycle writes are rejected", async () => {
  const context = await setup();
  const app = Fastify();
  try {
    const initialized = await context.service.initialize(context.instance.id);
    const automations = new StoryAutomationStore(context.repository);
    const commands = new StoryCommandService(
      context.state,
      context.stories,
      automations,
      { refresh: async () => undefined, clearStory: async () => undefined } as never,
      context.repository,
      undefined,
      undefined,
      undefined,
      context.service,
    );
    registerNodeStoryRoutes(app, context.state, context.stories, { commands, assistantStories: context.service });

    const listed = await app.inject({ method: "GET", url: "/api/node-agent/stories" });
    assert.equal(listed.statusCode, 200, listed.body);
    assert.equal(listed.json().data.stories.some((story: { id: string }) => story.id === initialized.snapshot.story.id), true);
    const detail = await app.inject({ method: "GET", url: `/api/node-agent/stories/${initialized.snapshot.story.id}` });
    assert.equal(detail.statusCode, 200, detail.body);
    assert.equal(detail.json().data.id, initialized.snapshot.story.id);

    const renamed = await app.inject({
      method: "PATCH",
      url: `/api/node-agent/stories/${initialized.snapshot.story.id}`,
      payload: { title: "Renamed Assistant" },
    });
    assert.equal(renamed.statusCode, 409, renamed.body);
    assert.equal((await context.repository.stories.get(initialized.snapshot.story.id))?.title, ASSISTANT_STORY_TITLE);

    const edited = await app.inject({
      method: "PATCH",
      url: `/api/node-agent/stories/${initialized.snapshot.story.id}`,
      payload: {
        description: "Editable assistant Story",
        actions: [{ title: "Review", promptTemplate: "Review the workspace." }],
      },
    });
    assert.equal(edited.statusCode, 200, edited.body);
    assert.equal(edited.json().data.title, ASSISTANT_STORY_TITLE);
    assert.equal(edited.json().data.description, "Editable assistant Story");
    assert.equal(edited.json().data.actions[0].title, "Review");

    const archived = await app.inject({ method: "POST", url: `/api/node-agent/stories/${initialized.snapshot.story.id}/archive` });
    const deleted = await app.inject({ method: "DELETE", url: `/api/node-agent/stories/${initialized.snapshot.story.id}` });
    assert.equal(archived.statusCode, 409, archived.body);
    assert.equal(deleted.statusCode, 409, deleted.body);
    assert.equal((await context.repository.stories.get(initialized.snapshot.story.id))?.archivedAt, null);
    assert.ok(await context.repository.assistantStories.getDefault());
  } finally {
    await app.close();
    await context.close();
  }
});
