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

test("template catalog persists template members without deriving presence", async () => {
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

    assert.deepEqual(await database.triggerCatalog.listPresence(), []);
  });
});

test("temporary triggers never enter the template catalog or presence from member snapshots", async () => {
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
    assert.deepEqual(await database.triggerCatalog.listPresence(), []);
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
    await database.triggerCatalog.syncInstancePresence("inst_one", { kind: "directory", activeSessionIds: ["session_one"] }, 1);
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

test("directory presence sync adds, updates, and removes active sessions without changing members", async () => {
  await withDatabase(async (database) => {
    await database.triggerCatalog.syncInstanceSnapshot("inst_one", {
      revision: 1,
      members: [member("session_template", "stg_template", { templateId: "tpl_one", lifecycle: "template" })],
    });
    const beforePresence = await database.triggerCatalog.getRevision();
    const first = await database.triggerCatalog.syncInstancePresence("inst_one", {
      kind: "directory",
      activeSessionIds: ["session_b", "session_a", "session_a"],
    }, 2);
    assert.equal(first.applied, true);
    assert.ok(first.revision > beforePresence);

    assert.deepEqual(
      (await database.triggerCatalog.listPresence()).map((entry) => [entry.sessionId, entry.active, entry.instanceRevision]),
      [["session_a", true, 2], ["session_b", true, 2]],
    );
    assert.deepEqual((await database.triggerCatalog.listTemplateMembers()).map((entry) => entry.sessionTriggerId), ["stg_template"]);
    assert.deepEqual(
      (await database.triggerCatalog.listChangesSince(beforePresence)).map((change) => [change.kind, change.action, change.sessionId]),
      [["presence", "upsert", "session_a"], ["presence", "upsert", "session_b"]],
    );

    const replay = await database.triggerCatalog.syncInstancePresence("inst_one", {
      kind: "directory",
      activeSessionIds: ["session_a", "session_b"],
    }, 2);
    assert.equal(replay.applied, true);
    assert.equal(replay.revision, first.revision);

    const advancedWithoutChange = await database.triggerCatalog.syncInstancePresence("inst_one", {
      kind: "directory",
      activeSessionIds: ["session_a", "session_b"],
    }, 3);
    assert.equal(advancedWithoutChange.applied, true);
    assert.equal(advancedWithoutChange.revision, first.revision);
    assert.deepEqual((await database.triggerCatalog.listPresence()).map((entry) => entry.instanceRevision), [3, 3]);

    const added = await database.triggerCatalog.syncInstancePresence("inst_one", {
      kind: "session",
      sessionId: "session_c",
      active: true,
    }, 4);
    assert.equal(added.applied, true);
    assert.ok(added.revision > first.revision);
    assert.deepEqual(
      (await database.triggerCatalog.listPresence()).map((entry) => [entry.sessionId, entry.instanceRevision]),
      [["session_a", 4], ["session_b", 4], ["session_c", 4]],
    );
    assert.deepEqual(
      (await database.triggerCatalog.listChangesSince(first.revision)).map((change) => [change.kind, change.action, change.sessionId]),
      [["presence", "upsert", "session_c"]],
    );

    const removed = await database.triggerCatalog.syncInstancePresence("inst_one", {
      kind: "session",
      sessionId: "session_b",
      active: false,
    }, 5);
    assert.equal(removed.applied, true);
    assert.ok(removed.revision > added.revision);
    assert.deepEqual(
      (await database.triggerCatalog.listPresence()).map((entry) => [entry.sessionId, entry.instanceRevision]),
      [["session_a", 5], ["session_c", 5]],
    );

    const unchangedSession = await database.triggerCatalog.syncInstancePresence("inst_one", {
      kind: "session",
      sessionId: "session_missing",
      active: false,
    }, 6);
    assert.equal(unchangedSession.applied, true);
    assert.equal(unchangedSession.revision, removed.revision);
    assert.deepEqual(
      (await database.triggerCatalog.listPresence()).map((entry) => [entry.sessionId, entry.instanceRevision]),
      [["session_a", 6], ["session_c", 6]],
    );
  });
});

test("clearing directory presence removes rows and records removals", async () => {
  await withDatabase(async (database) => {
    await database.triggerCatalog.syncInstanceSnapshot("inst_one", {
      revision: 1,
      members: [member("session_a", "stg_template", { templateId: "tpl_one", lifecycle: "template" })],
    });
    const first = await database.triggerCatalog.syncInstancePresence("inst_one", {
      kind: "directory",
      activeSessionIds: ["session_a"],
    }, 5);
    const cleared = await database.triggerCatalog.syncInstancePresence("inst_one", {
      kind: "directory",
      activeSessionIds: [],
    }, 6);
    assert.equal(cleared.applied, true);
    assert.ok(cleared.revision > first.revision);
    assert.deepEqual(await database.triggerCatalog.listPresence(), []);
    assert.deepEqual(
      (await database.triggerCatalog.listChangesSince(first.revision)).map((change) => [change.kind, change.action, change.sessionId]),
      [["presence", "remove", "session_a"]],
    );

    const deleted = await database.triggerCatalog.deleteInstance("inst_one");
    assert.equal(deleted.deleted, true);
    assert.ok(deleted.revision > cleared.revision);
    assert.deepEqual(await database.triggerCatalog.deleteInstance("inst_one"), {
      deleted: false,
      revision: deleted.revision,
    });
  });
});

test("template member snapshots never overwrite presence", async () => {
  await withDatabase(async (database) => {
    await database.triggerCatalog.syncInstancePresence("inst_one", {
      kind: "directory",
      activeSessionIds: ["session_directory"],
    }, 5);
    await database.triggerCatalog.syncInstanceSnapshot("inst_one", {
      revision: 4,
      members: [member("session_catalog", "stg_template", { templateId: "tpl_one", lifecycle: "template" })],
    });
    assert.deepEqual((await database.triggerCatalog.listPresence()).map((entry) => entry.sessionId), ["session_directory"]);
    assert.deepEqual((await database.triggerCatalog.listTemplateMembers()).map((entry) => entry.sessionTriggerId), ["stg_template"]);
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
