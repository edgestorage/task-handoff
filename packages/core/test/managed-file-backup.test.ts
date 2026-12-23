import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createManagedBackupSync } from "../src/storage/managed-file-backup.ts";

test("managed backups refuse Codex authentication material", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-managed-backup-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const authPath = path.join(root, "auth.json");
  fs.writeFileSync(authPath, "invalid-auth-marker", { mode: 0o600 });

  assert.throws(
    () => createManagedBackupSync(authPath),
    (error: unknown) => Boolean(error && typeof error === "object" && "code" in error && error.code === "MANAGED_BACKUP_SENSITIVE_FILE"),
  );
  assert.deepEqual(fs.readdirSync(root), ["auth.json"]);
  assert.equal(fs.readFileSync(authPath, "utf8"), "invalid-auth-marker");

  const configPath = path.join(root, "config.toml");
  fs.writeFileSync(configPath, 'model = "safe"\n', { mode: 0o600 });
  const backup = createManagedBackupSync(configPath);
  assert.match(path.basename(backup), /^config\.toml\.bak\./);
  assert.equal(fs.readFileSync(backup, "utf8"), 'model = "safe"\n');
});
