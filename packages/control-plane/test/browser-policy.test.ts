import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { defaultBrowserAutomationPolicy } from "@task-handoff/protocol/embedded-browser-control";
import { ControlPlaneSettingsSchema, UpdateControlPlaneSettingsSchema } from "@task-handoff/protocol/control-plane";
import { BrowserPolicyStore } from "../src/control-plane/instances/browser-policy.ts";
import { createControlPlaneDatabase } from "../src/control-plane/persistence/database/index.ts";
import { controlPlaneStorePaths } from "../src/control-plane/persistence/paths.ts";

test("v0.0.73 settings retain automatic access until an administrator changes the durable browser policy", async context => {
  assert.equal(ControlPlaneSettingsSchema.parse({ diagnosticLogs: true }).embeddedBrowser, undefined);
  assert.deepEqual(UpdateControlPlaneSettingsSchema.parse({ diagnosticLogs: true }), { diagnosticLogs: true });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "browser-policy-"));
  const paths = controlPlaneStorePaths(root);
  const database = await createControlPlaneDatabase(paths, { dialect: "sqlite" });
  context.after(async () => {
    await database.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const store = new BrowserPolicyStore(database.browserPolicy);
  await store.init();
  assert.deepEqual(store.get(), defaultBrowserAutomationPolicy);
  const disabled = { ...store.get(), automationEnabled: false };
  const writing = store.update(disabled);
  await assert.rejects(store.update(disabled), { code: "BROWSER_POLICY_CONFLICT" });
  assert.equal(await writing, true);
  const restored = new BrowserPolicyStore(database.browserPolicy);
  await restored.init();
  assert.deepEqual(restored.get(), { ...disabled, revision: 1 });
  await assert.rejects(restored.update(disabled), { code: "BROWSER_POLICY_CONFLICT" });
  assert.equal(await restored.update(restored.get()), false);
});
