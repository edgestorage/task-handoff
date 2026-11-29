import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { prepareAssistantWorkspace, resolveAssistantWorkspacePath } from "../src/assistant-workspace.ts";

test("the default assistant workspace sits beside the Node Agent data directory", () => {
  const dataDir = path.join(os.homedir(), ".config", "task-handoff", "node-agent");
  assert.equal(
    resolveAssistantWorkspacePath(dataDir, ""),
    path.join(os.homedir(), ".config", "task-handoff", "th-assistant"),
  );
  assert.equal(
    resolveAssistantWorkspacePath("/tmp/task-handoff/custom-node-agent", "/tmp/task-handoff/override"),
    "/tmp/task-handoff/override",
  );
});

test("preparing the assistant workspace creates one private dedicated directory", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-assistant-workspace-"));
  try {
    const workspace = resolveAssistantWorkspacePath(path.join(root, "node-agent"));
    assert.equal(workspace, path.join(root, "th-assistant"));
    assert.equal(prepareAssistantWorkspace(workspace), workspace);
    assert.equal(fs.statSync(workspace).isDirectory(), true);
    if (process.platform !== "win32") assert.equal(fs.statSync(workspace).mode & 0o777, 0o700);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
