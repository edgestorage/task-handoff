import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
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
