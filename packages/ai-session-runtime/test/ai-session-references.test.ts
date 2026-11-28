import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  appendAiSessionReferencePaths,
  resolveAiSessionReferences,
  structuredAiSessionReferences,
  workspaceAiSessionReferences,
} from "../src/ai-session-references.ts";

function workspace() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-reference-projection-")));
  fs.mkdirSync(path.join(root, "src", "nested"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "main.ts"), "export {};\n");
  return root;
}

test("workspace references resolve against the session cwd and deduplicate", () => {
  const cwd = workspace();
  const references = resolveAiSessionReferences({ agent: "claude", cwd }, [
    { kind: "file", name: "main.ts", path: "src/main.ts" },
    { kind: "directory", name: "nested", path: "src/nested" },
    { kind: "file", name: "duplicate", path: "src/main.ts" },
  ], { allowStructured: false });

  assert.equal(references.length, 2);
  assert.deepEqual(workspaceAiSessionReferences(references).map((reference) => reference.absolutePath), [
    path.join(cwd, "src", "main.ts"),
    path.join(cwd, "src", "nested"),
  ]);
  assert.equal(
    appendAiSessionReferencePaths("Review these", references),
    "Review these\n\n文件路径：src/main.ts\n目录路径：src/nested",
  );
});

test("workspace references reject escape, missing paths, and wrong entry types", () => {
  const cwd = workspace();
  for (const [kind, referencePath, code] of [
    ["file", "../outside.ts", "AI_SESSION_REFERENCE_INVALID"],
    ["file", "src/missing.ts", "AI_SESSION_REFERENCE_UNAVAILABLE"],
    ["directory", "src/main.ts", "AI_SESSION_REFERENCE_UNAVAILABLE"],
    ["file", "src", "AI_SESSION_REFERENCE_UNAVAILABLE"],
  ] as const) {
    assert.throws(
      () => resolveAiSessionReferences({ agent: "claude", cwd }, [{ kind, name: "bad", path: referencePath }], { allowStructured: false }),
      (error: { code?: string }) => error?.code === code,
    );
  }
});

test("structured references remain provider-gated and Codex keeps them binding-only", () => {
  const cwd = workspace();
  const skill = { kind: "skill" as const, name: "Docs", path: "/workspace/docs/SKILL.md" };
  assert.throws(
    () => resolveAiSessionReferences({ agent: "claude", cwd }, [skill], { allowStructured: false }),
    (error: { code?: string }) => error?.code === "AI_SESSION_REFERENCES_UNSUPPORTED",
  );

  const resolved = resolveAiSessionReferences({ agent: "codex", cwd }, [
    skill,
    { kind: "file", name: "main.ts", path: "src/main.ts" },
  ], { allowStructured: true });
  assert.deepEqual(structuredAiSessionReferences(resolved), [skill]);
  assert.deepEqual(workspaceAiSessionReferences(resolved).map((reference) => reference.path), ["src/main.ts"]);
});

test("workspace references reject symlinks that escape the session cwd", { skip: process.platform === "win32" }, () => {
  const cwd = workspace();
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-reference-outside-")));
  fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
  fs.symlinkSync(path.join(outside, "secret.txt"), path.join(cwd, "secret-link.txt"));

  assert.throws(
    () => resolveAiSessionReferences({ agent: "claude", cwd }, [
      { kind: "file", name: "secret-link.txt", path: "secret-link.txt" },
    ], { allowStructured: false }),
    (error: { code?: string }) => error?.code === "AI_SESSION_REFERENCE_PATH_INVALID",
  );
});
