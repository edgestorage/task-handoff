import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { SessionTriggerMember } from "@task-handoff/protocol/triggers";
import { createControlPlaneDatabase } from "../src/control-plane/persistence/database/index.ts";
import { controlPlaneStorePaths } from "../src/control-plane/persistence/paths.ts";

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

async function withDatabase(run: (database: Awaited<ReturnType<typeof createControlPlaneDatabase>>) => Promise<void>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "control-plane-trigger-catalog-"));
  const database = await createControlPlaneDatabase(controlPlaneStorePaths(root));
  try {
    await run(database);
  } finally {
    await database.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("template catalog persists template members only and keeps temporary triggers in presence", async () => {
  await withDatabase(async (database) => {
    const result = await database.triggerCatalog.syncInstanceSnapshot("inst_one", {
      revision: 1,
      members: [
        member("session_one", "stg_template", {
          templateId: "tpl_one",
          lifecycle: "template",
        }),
        member("session_one", "stg_temporary_one"),
        member("session_two", "stg_temporary_two", { state: "paused" }),
      ],
    });
    assert.equal(result.applied, true);
    assert.ok(result.revision > 0);

    const members = await database.triggerCatalog.listTemplateMembers();
    assert.equal(members.length, 1);
    assert.equal(members[0].templateId, "tpl_one");
    assert.equal(members[0].sessionTriggerId, "stg_template");

    const presence = await database.triggerCatalog.listPresence();
    assert.deepEqual(presence.map((entry) => [entry.instanceId, entry.sessionId, entry.active]), [
      ["inst_one", "session_one", true],
    ]);
  });
});

test("temporary triggers with the same definition hash remain independent and are never aggregated", async () => {
  await withDatabase(async (database) => {
    await database.triggerCatalog.syncInstanceSnapshot("inst_one", {
      revision: 1,
      members: [member("session_one", "stg_one")],
    });
    await database.triggerCatalog.syncInstanceSnapshot("inst_two", {
      revision: 1,
      members: [member("session_two", "stg_two")],
    });

    assert.deepEqual(await database.triggerCatalog.listTemplateMembers(), []);
    assert.deepEqual((await database.triggerCatalog.listPresence()).map((entry) => entry.sessionId), ["session_one", "session_two"]);
  });
});

test("catalog sync is idempotent and ignores older instance revisions", async () => {
  await withDatabase(async (database) => {
    const first = await database.triggerCatalog.syncInstanceSnapshot("inst_one", {
      revision: 2,
      members: [member("session_one", "stg_one", { templateId: "tpl_one", lifecycle: "template" })],
    });
    const replay = await database.triggerCatalog.syncInstanceSnapshot("inst_one", {
      revision: 2,
      members: [member("session_one", "stg_one", { templateId: "tpl_one", lifecycle: "template" })],
    });
    assert.equal(replay.applied, false);
    assert.equal(replay.revision, first.revision);

    const advancedWithoutDataChange = await database.triggerCatalog.syncInstanceSnapshot("inst_one", {
      revision: 3,
      members: [member("session_one", "stg_one", { templateId: "tpl_one", lifecycle: "template" })],
    });
    assert.equal(advancedWithoutDataChange.applied, true);
    assert.equal(advancedWithoutDataChange.revision, first.revision);

    const updated = await database.triggerCatalog.syncInstanceSnapshot("inst_one", {
      revision: 4,
      members: [member("session_one", "stg_one", {
        templateId: "tpl_one",
        lifecycle: "template",
        definitionHash: "trg_fedcba9876543210",
      })],
    });
    assert.equal(updated.applied, true);
    assert.ok(updated.revision > first.revision);

    const stale = await database.triggerCatalog.syncInstanceSnapshot("inst_one", {
      revision: 3,
      members: [member("session_one", "stg_one", { templateId: "tpl_one", lifecycle: "template" })],
    });
    assert.equal(stale.applied, false);
    assert.equal((await database.triggerCatalog.listTemplateMembers())[0].definitionHash, "trg_fedcba9876543210");
  });
});

test("deleting an instance clears members and presence and records removals", async () => {
  await withDatabase(async (database) => {
    await database.triggerCatalog.syncInstanceSnapshot("inst_one", {
      revision: 1,
      members: [
        member("session_one", "stg_template", { templateId: "tpl_one", lifecycle: "template" }),
        member("session_two", "stg_temporary"),
      ],
    });
    const beforeDelete = await database.triggerCatalog.getRevision();
    const result = await database.triggerCatalog.deleteInstance("inst_one");
    assert.equal(result.deleted, true);
    assert.ok(result.revision > beforeDelete);
    assert.deepEqual(await database.triggerCatalog.listTemplateMembers(), []);
    assert.deepEqual(await database.triggerCatalog.listPresence(), []);

    const changes = await database.triggerCatalog.listChangesSince(beforeDelete);
    assert.ok(changes.some((change) => change.kind === "template" && change.action === "remove"));
    assert.ok(changes.some((change) => change.kind === "presence" && change.action === "remove"));
    assert.deepEqual(await database.triggerCatalog.deleteInstance("inst_one"), {
      deleted: false,
      revision: result.revision,
    });
  });
});

test("catalog snapshots reject duplicate member keys", async () => {
  await withDatabase(async (database) => {
    await assert.rejects(() => database.triggerCatalog.syncInstanceSnapshot("inst_one", {
      revision: 1,
      members: [
        member("session_one", "stg_one"),
        member("session_one", "stg_one"),
      ],
    }), (error: any) => error.code === "TRIGGER_MEMBER_DUPLICATE");
  });
});

test("template changes without members do not advance the catalog revision", async () => {
  await withDatabase(async (database) => {
    const initial = await database.triggerCatalog.getRevision();
    assert.deepEqual(await database.triggerCatalog.recordTemplateChange("tpl_unused"), {
      changed: false,
      revision: initial,
    });
    assert.equal(await database.triggerCatalog.getRevision(), initial);
    assert.deepEqual(await database.triggerCatalog.listChangesSince(initial), []);
  });
});
