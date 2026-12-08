import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createControlPlaneDatabase } from "../src/control-plane/persistence/database/index.ts";
import { importLegacyTriggerTemplatesJson } from "../src/control-plane/persistence/database/legacy-trigger-template-import.ts";
import { controlPlaneStorePaths } from "../src/control-plane/persistence/paths.ts";

function legacyTemplate() {
  const id = "trg_b64cc1d5932f1c59c6acb142";
  return {
    id,
    configHash: id,
    name: "Optimize",
    source: { type: "ai-session", statuses: ["idle", "failed"] },
    action: { promptTemplate: "Continue improving the code." },
    policy: { cooldownMs: 0, maxConcurrentRuns: 1, whenBusy: "skip" },
    createdAt: "2026-07-31T16:55:31.875Z",
    updatedAt: "2026-07-31T16:55:31.875Z",
  };
}

test("control-plane trigger templates use database identity instead of a JSON collection", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "control-plane-trigger-template-repository-"));
  const database = await createControlPlaneDatabase(controlPlaneStorePaths(root));
  try {
    const created = await database.triggerTemplates.put(legacyTemplate());
    assert.equal(created.id, legacyTemplate().id);
    assert.equal(created.templateId, legacyTemplate().id);

    const listed = await database.triggerTemplates.list();
    assert.deepEqual(listed.map((record) => ({ id: record.id, templateId: record.templateId })), [{
      id: legacyTemplate().id,
      templateId: legacyTemplate().id,
    }]);
    assert.deepEqual(await database.triggerTemplates.get(legacyTemplate().id), created);
    assert.equal(await database.triggerTemplates.delete(legacyTemplate().id), true);
    assert.deepEqual(await database.triggerTemplates.list(), []);
  } finally {
    await database.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test("legacy trigger template JSON imports once and is archived without resurrection", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "control-plane-trigger-template-import-"));
  const paths = controlPlaneStorePaths(root);
  fs.mkdirSync(paths.triggersDir, { recursive: true });
  const sourcePath = path.join(paths.triggersDir, `${legacyTemplate().id}.json`);
  fs.writeFileSync(sourcePath, `${JSON.stringify(legacyTemplate(), null, 2)}\n`);
  const database = await createControlPlaneDatabase(paths);
  try {
    assert.deepEqual(await importLegacyTriggerTemplatesJson(database, paths), { imported: 1, skipped: 0, archived: true });
    assert.equal(fs.existsSync(paths.triggersDir), false);
    assert.equal((await database.triggerTemplates.list())[0]?.templateId, legacyTemplate().id);

    await database.triggerTemplates.delete(legacyTemplate().id);
    fs.mkdirSync(paths.triggersDir, { recursive: true });
    fs.writeFileSync(sourcePath, `${JSON.stringify(legacyTemplate(), null, 2)}\n`);
    assert.deepEqual(await importLegacyTriggerTemplatesJson(database, paths), { imported: 0, skipped: 1, archived: true });
    assert.deepEqual(await database.triggerTemplates.list(), []);
    assert.equal(fs.existsSync(paths.triggersDir), false);
  } finally {
    await database.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
