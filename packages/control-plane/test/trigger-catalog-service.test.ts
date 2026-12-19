import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { ControlledInstance } from "@task-handoff/protocol/control-plane";
import type { SessionTriggerMember } from "@task-handoff/protocol/triggers";
import { createControlPlaneDatabase } from "../src/control-plane/persistence/database/index.ts";
import { controlPlaneStorePaths } from "../src/control-plane/persistence/paths.ts";
import { ControlPlaneTriggerService } from "../src/control-plane/triggers/service.ts";

const definitionHash = "trg_0123456789abcdef";

function member(
  sessionId: string,
  sessionTriggerId: string,
  overrides: Partial<SessionTriggerMember> = {},
): SessionTriggerMember {
  return {
    sessionId,
    sessionTriggerId,
    definitionHash,
    state: "active",
    lifecycle: "temporary",
    target: { type: "ai-session", aiSessionId: sessionId },
    ...overrides,
  };
}

function instanceWithTriggers(instanceId: string, revision: number, activeSessionTriggerSessionIds: string[]) {
  return {
    id: instanceId,
    nodeId: "node_one",
    name: "Instance",
    triggers: {
      revision,
      enabledCount: activeSessionTriggerSessionIds.length,
      runningCount: 0,
      errorCount: 0,
      configs: [],
      recentRuns: [],
      activeSessionTriggerSessionIds,
    },
  } as unknown as ControlledInstance;
}

async function withTriggerService(
  options: Partial<ConstructorParameters<typeof ControlPlaneTriggerService>[0]>,
  run: (
    database: Awaited<ReturnType<typeof createControlPlaneDatabase>>,
    service: ControlPlaneTriggerService,
  ) => Promise<void>,
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "control-plane-trigger-catalog-service-"));
  const database = await createControlPlaneDatabase(controlPlaneStorePaths(root));
  const service = new ControlPlaneTriggerService({
    triggers: database.triggerTemplates,
    database,
    listInstances: async () => [],
    listAiSessions: async () => ({ instances: [] }),
    requireInstance: async (instanceId) => instanceWithTriggers(instanceId, 0, []),
    instanceRequest: async () => { throw new Error("unused"); },
    ...options,
  });
  try {
    await run(database, service);
  } finally {
    await database.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("control-plane catalog reads aggregate by templateId and expose temporary triggers only as presence", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "control-plane-trigger-catalog-service-"));
  const database = await createControlPlaneDatabase(controlPlaneStorePaths(root));
  const service = new ControlPlaneTriggerService({
    triggers: database.triggerTemplates,
    database,
    listInstances: async () => [],
    listAiSessions: async () => ({ instances: [] }),
    requireInstance: async (instanceId) => ({ id: instanceId, name: "Instance", triggers: { configs: [] } }) as any,
    instanceRequest: async () => { throw new Error("unused"); },
  });
  try {
    const template = await service.createTrigger({
      name: "Template",
      source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
      action: { promptTemplate: "Continue" },
    });
    assert.deepEqual((await service.listTriggerTemplateCatalog()).templates, []);
    await service.syncInstanceTriggerCatalog("inst_one", {
      revision: 1,
      members: [
        member("session_one", "stg_template", {
          templateId: template.templateId,
          lifecycle: "template",
        }),
        member("session_two", "stg_temporary"),
      ],
    });

    const snapshot = await service.listTriggerTemplateCatalog();
    assert.equal(snapshot.templates.length, 1);
    assert.equal(snapshot.templates[0].templateId, template.templateId);
    assert.deepEqual(snapshot.templates[0].members.map((entry) => entry.sessionTriggerId), ["stg_template"]);

    await service.syncInstanceTriggerPresence("inst_one", ["session_one", "session_two"], 1);
    const presence = await service.listSessionTriggerPresence();
    assert.deepEqual(presence.presences.map((entry) => entry.sessionId), ["session_one", "session_two"]);

    await service.syncInstanceTriggerCatalog("inst_one", {
      revision: 2,
      members: [
        member("session_one", "stg_template", {
          templateId: template.templateId,
          lifecycle: "template",
        }),
        member("session_two", "stg_temporary"),
        member("session_three", "stg_temporary_three"),
      ],
    });
    assert.deepEqual((await service.listSessionTriggerPresence()).presences.map((entry) => entry.sessionId), ["session_one", "session_two"]);

    await service.syncInstanceTriggerPresence("inst_one", ["session_one", "session_two", "session_three"], 2);

    const catalogDelta = await service.listTriggerTemplateCatalog(snapshot.revision);
    assert.deepEqual(catalogDelta.templates, []);
    assert.deepEqual(catalogDelta.removedTemplateIds, []);

    const presenceDelta = await service.listSessionTriggerPresence(presence.revision);
    assert.deepEqual(presenceDelta.upserts.map((entry) => entry.sessionId), ["session_three"]);
    assert.deepEqual(presenceDelta.removed, []);
  } finally {
    await database.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("control-plane catalog delta reports template member removals without creating temporary entries", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "control-plane-trigger-catalog-remove-"));
  const database = await createControlPlaneDatabase(controlPlaneStorePaths(root));
  const service = new ControlPlaneTriggerService({
    triggers: database.triggerTemplates,
    database,
    listInstances: async () => [],
    listAiSessions: async () => ({ instances: [] }),
    requireInstance: async (instanceId) => ({ id: instanceId, name: "Instance", triggers: { configs: [] } }) as any,
    instanceRequest: async () => { throw new Error("unused"); },
  });
  try {
    const template = await service.createTrigger({
      name: "Template",
      source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
      action: { promptTemplate: "Continue" },
    });
    await service.syncInstanceTriggerCatalog("inst_one", {
      revision: 1,
      members: [member("session_one", "stg_template", {
        templateId: template.templateId,
        lifecycle: "template",
      })],
    });
    const snapshot = await service.listTriggerTemplateCatalog();

    await service.syncInstanceTriggerCatalog("inst_one", {
      revision: 2,
      members: [member("session_one", "stg_temporary")],
    });
    const delta = await service.listTriggerTemplateCatalog(snapshot.revision);
    assert.deepEqual(delta.templates, []);
    assert.deepEqual(delta.removedTemplateIds, [template.templateId]);
    assert.deepEqual((await service.listTriggerTemplateCatalog()).templates, []);
  } finally {
    await database.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("session trigger presence reads only the persisted projection", async () => {
  await withTriggerService({
    listInstances: async () => { throw new Error("presence reads must not refresh instances"); },
    requireInstance: async () => { throw new Error("presence reads must not fetch an instance"); },
  }, async (_database, service) => {
    await service.syncInstanceTriggerPresence("inst_one", ["session_b", "session_a"], 7);
    const snapshot = await service.listSessionTriggerPresence();
    assert.deepEqual(
      snapshot.presences.map((entry) => [entry.instanceId, entry.sessionId, entry.active, entry.revision]),
      [
        ["inst_one", "session_a", true, 7],
        ["inst_one", "session_b", true, 7],
      ],
    );
  });
});

test("directory presence ignores duplicate and stale revisions while advancing row revisions", async () => {
  await withTriggerService({}, async (_database, service) => {
    await service.reconcileInstanceTriggerPresence([instanceWithTriggers("inst_one", 5, ["session_b", "session_a"])]);
    const first = await service.listSessionTriggerPresence();
    assert.deepEqual(first.presences.map((entry) => [entry.sessionId, entry.revision]), [["session_a", 5], ["session_b", 5]]);

    await service.reconcileInstanceTriggerPresence([instanceWithTriggers("inst_one", 5, ["session_a"])]);
    assert.deepEqual((await service.listSessionTriggerPresence()).presences.map((entry) => entry.sessionId), ["session_a", "session_b"]);

    await service.reconcileInstanceTriggerPresence([instanceWithTriggers("inst_one", 6, ["session_b", "session_a"])]);
    const advanced = await service.listSessionTriggerPresence();
    assert.equal(advanced.revision, first.revision);
    assert.deepEqual(advanced.presences.map((entry) => [entry.sessionId, entry.revision]), [["session_a", 6], ["session_b", 6]]);

    await service.reconcileInstanceTriggerPresence([instanceWithTriggers("inst_one", 4, [])]);
    assert.deepEqual((await service.listSessionTriggerPresence()).presences.map((entry) => entry.sessionId), ["session_a", "session_b"]);

    await service.reconcileInstanceTriggerPresence([instanceWithTriggers("inst_one", 7, [])]);
    assert.deepEqual((await service.listSessionTriggerPresence()).presences, []);
  });
});

test("a partial session event does not block the first full directory snapshot at the same revision", async () => {
  await withTriggerService({}, async (_database, service) => {
    await service.applyTriggerEvent({
      type: "trigger.session.changed",
      scope: { instanceId: "inst_one" },
      payload: {
        instanceId: "inst_one",
        sessionId: "session_b",
        sessionTriggerId: "stg_b",
        revision: 5,
        change: "created",
        sessionActive: true,
      },
    });
    assert.deepEqual((await service.listSessionTriggerPresence()).presences.map((entry) => entry.sessionId), ["session_b"]);

    await service.reconcileInstanceTriggerPresence([instanceWithTriggers("inst_one", 5, ["session_a", "session_b"])]);
    assert.deepEqual(
      (await service.listSessionTriggerPresence()).presences.map((entry) => [entry.sessionId, entry.revision]),
      [["session_a", 5], ["session_b", 5]],
    );

    await service.reconcileInstanceTriggerPresence([instanceWithTriggers("inst_one", 5, ["session_a"])]);
    assert.deepEqual((await service.listSessionTriggerPresence()).presences.map((entry) => entry.sessionId), ["session_a", "session_b"]);
  });
});

test("v0.0.77 directory snapshots remain usable after revisioned events until a revisioned directory arrives", async () => {
  await withTriggerService({}, async (_database, service) => {
    await service.reconcileInstanceTriggerPresence([instanceWithTriggers("inst_one", 0, ["session_a"])]);
    assert.deepEqual((await service.listSessionTriggerPresence()).presences.map((entry) => entry.sessionId), ["session_a"]);

    await service.applyTriggerEvent({
      type: "trigger.session.changed",
      scope: { instanceId: "inst_one" },
      payload: {
        instanceId: "inst_one",
        sessionId: "session_a",
        sessionTriggerId: "stg_a",
        revision: 3,
        change: "removed",
        sessionActive: false,
      },
    });
    assert.deepEqual((await service.listSessionTriggerPresence()).presences, []);

    await service.reconcileInstanceTriggerPresence([instanceWithTriggers("inst_one", 0, ["session_b"])]);
    assert.deepEqual(
      (await service.listSessionTriggerPresence()).presences.map((entry) => [entry.sessionId, entry.revision]),
      [["session_b", 0]],
    );

    await service.reconcileInstanceTriggerPresence([instanceWithTriggers("inst_one", 4, ["session_b"])]);
    assert.deepEqual(
      (await service.listSessionTriggerPresence()).presences.map((entry) => [entry.sessionId, entry.revision]),
      [["session_b", 4]],
    );

    await service.reconcileInstanceTriggerPresence([instanceWithTriggers("inst_one", 0, ["session_c"])]);
    assert.deepEqual((await service.listSessionTriggerPresence()).presences.map((entry) => entry.sessionId), ["session_b"]);
  });
});

test("multiple session events at the same revision update different sessions", async () => {
  await withTriggerService({}, async (_database, service) => {
    await service.reconcileInstanceTriggerPresence([instanceWithTriggers("inst_one", 2, [])]);
    const event = (sessionId: string, revision: number, sessionActive: boolean) => ({
      type: "trigger.session.changed",
      scope: { instanceId: "inst_one" },
      payload: {
        instanceId: "inst_one",
        sessionId,
        sessionTriggerId: `stg_${sessionId}`,
        revision,
        change: "created",
        sessionActive,
      },
    });
    await service.applyTriggerEvent(event("session_a", 3, true));
    await service.applyTriggerEvent(event("session_b", 3, true));
    assert.deepEqual((await service.listSessionTriggerPresence()).presences.map((entry) => entry.sessionId), ["session_a", "session_b"]);

    await service.applyTriggerEvent(event("session_a", 4, false));
    await service.applyTriggerEvent(event("session_c", 3, true));
    assert.deepEqual((await service.listSessionTriggerPresence()).presences.map((entry) => entry.sessionId), ["session_b"]);
  });
});

test("session events without aggregate presence recover from the instance directory", async () => {
  const directoryInstance = instanceWithTriggers("inst_one", 5, ["session_directory"]);
  let refreshCalls = 0;
  await withTriggerService({
    refreshInstance: async (instanceId) => {
      refreshCalls += 1;
      return { ...directoryInstance, id: instanceId } as ControlledInstance;
    },
  }, async (_database, service) => {
    const applied = await service.applyTriggerEvent({
      type: "trigger.session.changed",
      scope: { instanceId: "inst_one" },
      payload: {
        instanceId: "inst_one",
        sessionId: "session_a",
        sessionTriggerId: "stg_a",
        revision: 6,
        change: "updated",
      },
    });
    assert.equal(applied, true);
    assert.equal(refreshCalls, 1);
    assert.deepEqual(
      (await service.listSessionTriggerPresence()).presences.map((entry) => [entry.sessionId, entry.revision]),
      [["session_directory", 5]],
    );

    await service.applyTriggerEvent({
      type: "trigger.session.changed",
      scope: { instanceId: "inst_one" },
      payload: {
        instanceId: "inst_one",
        sessionId: "session_stale",
        sessionTriggerId: "stg_stale",
        revision: 4,
        change: "created",
        sessionActive: true,
      },
    });
    assert.deepEqual((await service.listSessionTriggerPresence()).presences.map((entry) => entry.sessionId), ["session_directory"]);

    await service.applyTriggerEvent({
      type: "trigger.session.changed",
      scope: { instanceId: "inst_one" },
      payload: {
        instanceId: "inst_one",
        sessionId: "session_next",
        sessionTriggerId: "stg_next",
        revision: 6,
        change: "created",
        sessionActive: true,
      },
    });
    assert.deepEqual(
      (await service.listSessionTriggerPresence()).presences.map((entry) => [entry.sessionId, entry.revision]),
      [["session_directory", 6], ["session_next", 6]],
    );
  });
});

test("instance trigger index events calibrate presence and ignore control-plane template events", async () => {
  await withTriggerService({}, async (_database, service) => {
    await service.reconcileInstanceTriggerPresence([instanceWithTriggers("inst_one", 1, [])]);
    assert.equal(await service.applyTriggerEvent({
      type: "trigger.updated",
      payload: { templateId: "tpl_one", configHash: definitionHash },
    }), false);

    const snapshot = (revision: number, activeSessionTriggerSessionIds: string[]) => ({
      type: "trigger.updated",
      scope: { instanceId: "inst_one" },
      payload: { revision, activeSessionTriggerSessionIds },
    });
    assert.equal(await service.applyTriggerEvent(snapshot(4, ["session_b", "session_a"])), true);
    assert.deepEqual(
      (await service.listSessionTriggerPresence()).presences.map((entry) => [entry.sessionId, entry.revision]),
      [["session_a", 4], ["session_b", 4]],
    );

    await service.applyTriggerEvent(snapshot(3, ["session_stale"]));
    assert.deepEqual((await service.listSessionTriggerPresence()).presences.map((entry) => entry.sessionId), ["session_a", "session_b"]);

    await service.applyTriggerEvent(snapshot(4, ["session_b"]));
    assert.deepEqual((await service.listSessionTriggerPresence()).presences.map((entry) => entry.sessionId), ["session_b"]);
  });
});

test("instance deletion clears the persisted presence and revision watermark", async () => {
  await withTriggerService({}, async (_database, service) => {
    await service.syncInstanceTriggerPresence("inst_one", ["session_a"], 5);
    assert.equal(await service.applyTriggerEvent({
      type: "instance.deleted",
      payload: { instanceId: "inst_one" },
    }), true);
    assert.deepEqual((await service.listSessionTriggerPresence()).presences, []);
  });
});

test("zero-member template edits and deletion do not advance the catalog revision", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "control-plane-trigger-catalog-empty-"));
  const database = await createControlPlaneDatabase(controlPlaneStorePaths(root));
  const service = new ControlPlaneTriggerService({
    triggers: database.triggerTemplates,
    database,
    listInstances: async () => [],
    listAiSessions: async () => ({ instances: [] }),
    listMutationInstances: async () => ({ items: [], partialFailures: [] }),
    requireInstance: async (instanceId) => ({ id: instanceId, name: "Instance", triggers: { configs: [] } }) as any,
    instanceRequest: async () => { throw new Error("unused"); },
  });
  try {
    const template = await service.createTrigger({
      name: "Template",
      source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
      action: { promptTemplate: "Continue" },
    });
    const initial = await service.listTriggerTemplateCatalog();

    await service.updateTrigger(template.templateId, {
      name: "Updated template",
      source: { type: "schedule", scheduleKind: "interval", intervalMs: 120_000 },
      action: { promptTemplate: "Updated" },
    });
    assert.equal((await service.listTriggerTemplateCatalog()).revision, initial.revision);

    await service.deleteTrigger(template.templateId);
    const afterDelete = await service.listTriggerTemplateCatalog();
    assert.equal(afterDelete.revision, initial.revision);
    assert.deepEqual(afterDelete.templates, []);
  } finally {
    await database.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("template edits and deletion retain the catalog definition for existing members", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "control-plane-trigger-catalog-snapshot-"));
  const database = await createControlPlaneDatabase(controlPlaneStorePaths(root));
  const service = new ControlPlaneTriggerService({
    triggers: database.triggerTemplates,
    database,
    listInstances: async () => [],
    listAiSessions: async () => ({ instances: [] }),
    listMutationInstances: async () => ({ items: [], partialFailures: [] }),
    requireInstance: async (instanceId) => ({ id: instanceId, name: "Instance", triggers: { configs: [] } }) as any,
    instanceRequest: async () => { throw new Error("unused"); },
  });
  try {
    const template = await service.createTrigger({
      name: "Template",
      source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
      action: { promptTemplate: "Continue" },
    });
    await service.syncInstanceTriggerCatalog("inst_one", {
      revision: 1,
      members: [member("session_one", "stg_template", {
        templateId: template.templateId,
        lifecycle: "template",
      })],
    });
    const snapshot = await service.listTriggerTemplateCatalog();

    await service.updateTrigger(template.templateId, {
      name: "Updated template",
      source: { type: "schedule", scheduleKind: "interval", intervalMs: 120_000 },
      action: { promptTemplate: "Updated" },
    });
    const delta = await service.listTriggerTemplateCatalog(snapshot.revision);
    assert.equal(delta.templates.length, 1);
    assert.equal(delta.templates[0].template?.name, "Updated template");
    assert.equal(delta.templates[0].members.length, 1);

    await service.deleteTrigger(template.templateId);
    const afterDelete = await service.listTriggerTemplateCatalog();
    assert.equal(afterDelete.templates.length, 1);
    assert.equal(afterDelete.templates[0].templateId, template.templateId);
    assert.equal(afterDelete.templates[0].template?.name, "Updated template");
    assert.equal(afterDelete.templates[0].members[0].sessionTriggerId, "stg_template");
  } finally {
    await database.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
