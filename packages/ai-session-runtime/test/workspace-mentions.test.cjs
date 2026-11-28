const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { registerWorkspaceRequire } = require("../../../test/workspace-require.js");

registerWorkspaceRequire();
require.extensions[".ts"] = (module, filename) => {
  const output = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    fileName: filename,
  });
  module._compile(output.outputText, filename);
};

const { AiSessionMentionService, WorkspaceMentionSource } = require("../src/ai-session-mentions.ts");

function mentionSession(agent, cwd) {
  return { id: `ais_${agent}`, agent, providerSessionId: `provider_${agent}`, cwd, status: "idle" };
}

function temporaryWorkspace() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-workspace-mentions-")));
}

test("workspace mentions search files and directories for every provider", async () => {
  const root = temporaryWorkspace();
  try {
    fs.mkdirSync(path.join(root, "src"));
    fs.mkdirSync(path.join(root, "docs"));
    fs.writeFileSync(path.join(root, "src", "Exact Name.ts"), "");
    fs.writeFileSync(path.join(root, "docs", "guide.md"), "");
    const mentions = new AiSessionMentionService(new WorkspaceMentionSource({ cacheTtlMs: 0 }));
    const claude = mentionSession("claude", root);

    const catalog = await mentions.catalog(claude);
    assert.equal(catalog.cwd, root);
    assert.deepEqual(catalog.candidates, []);

    const files = await mentions.searchFiles(claude, "exact");
    assert.deepEqual(files.candidates, [{ kind: "file", name: "Exact Name.ts", path: "src/Exact Name.ts" }]);
    assert.equal(files.complete, true);

    const directories = await mentions.searchFiles(claude, "docs");
    assert.ok(directories.candidates.some((candidate) => candidate.kind === "directory" && candidate.path === "docs"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("creation workspace mentions search without a synthetic session", async () => {
  const root = temporaryWorkspace();
  try {
    fs.mkdirSync(path.join(root, "src"));
    fs.writeFileSync(path.join(root, "src", "main.ts"), "");
    const mentions = new AiSessionMentionService(new WorkspaceMentionSource({ cacheTtlMs: 0 }));
    const search = await mentions.searchWorkspaceFiles(root, "main");
    assert.equal(search.cwd, root);
    assert.equal(search.query, "main");
    assert.equal("sessionId" in search, false);
    assert.deepEqual(search.candidates, [{ kind: "file", name: "main.ts", path: "src/main.ts" }]);
    assert.equal(search.complete, true);

    await assert.rejects(
      () => mentions.searchWorkspaceFiles("relative/workspace", "main"),
      (error) => error.code === "AI_SESSION_CWD_NOT_FOUND" && error.statusCode === 409,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("structured sources override search while other providers use the workspace", async () => {
  const root = temporaryWorkspace();
  try {
    fs.writeFileSync(path.join(root, "workspace.md"), "");
    const mentions = new AiSessionMentionService(new WorkspaceMentionSource({ cacheTtlMs: 0 }));
    mentions.register("codex", {
      async catalog(session) {
        return { sessionId: session.id, providerSessionId: session.providerSessionId, cwd: root, candidates: [{ kind: "skill", name: "Docs", path: path.join(root, "SKILL.md") }], diagnostics: [] };
      },
      async searchFiles(session, query) {
        return { sessionId: session.id, cwd: root, query, requestId: "structured", candidates: [{ kind: "file", name: "Native.md", path: "Native.md" }], complete: true };
      },
    });

    const codexCatalog = await mentions.catalog(mentionSession("codex", root));
    assert.deepEqual(codexCatalog.candidates.map((candidate) => candidate.kind), ["skill"]);
    const codexFiles = await mentions.searchFiles(mentionSession("codex", root), "native");
    assert.equal(codexFiles.requestId, "structured");
    assert.equal(codexFiles.candidates[0].path, "Native.md");

    const openCodeCatalog = await mentions.catalog(mentionSession("opencode", root));
    assert.deepEqual(openCodeCatalog.candidates, []);
    const openCodeFiles = await mentions.searchFiles(mentionSession("opencode", root), "workspace");
    assert.equal(openCodeFiles.candidates[0].path, "workspace.md");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("git workspace indexes exclude ignored, deleted, and symbolic-link entries", async (t) => {
  if (spawnSync("git", ["--version"], { stdio: "ignore" }).status !== 0) {
    t.skip("git is not available");
    return;
  }
  const root = temporaryWorkspace();
  const external = path.join(root, "..", `task-handoff-mention-target-${process.pid}.md`);
  try {
    execFileSync("git", ["init", "-q"], { cwd: root });
    fs.writeFileSync(path.join(root, ".gitignore"), "ignored.md\n");
    fs.writeFileSync(path.join(root, "kept.md"), "");
    fs.writeFileSync(path.join(root, "deleted.md"), "");
    execFileSync("git", ["add", ".gitignore", "kept.md", "deleted.md"], { cwd: root });
    fs.rmSync(path.join(root, "deleted.md"));
    fs.writeFileSync(path.join(root, "untracked.md"), "");
    fs.writeFileSync(path.join(root, "ignored.md"), "");

    fs.writeFileSync(external, "");
    let hasSymlink = false;
    try {
      fs.symlinkSync(external, path.join(root, "linked.md"));
      execFileSync("git", ["add", "linked.md"], { cwd: root });
      hasSymlink = true;
    } catch {
      fs.rmSync(external, { force: true });
    }

    const source = new WorkspaceMentionSource({ cacheTtlMs: 0 });
    const session = mentionSession("claude", root);
    assert.deepEqual((await source.searchFiles(session, "deleted")).candidates, []);
    assert.deepEqual((await source.searchFiles(session, "ignored")).candidates, []);
    assert.equal((await source.searchFiles(session, "untracked")).candidates[0].path, "untracked.md");
    if (hasSymlink) assert.deepEqual((await source.searchFiles(session, "linked")).candidates, []);
    assert.equal((await source.searchFiles(session, "kept")).candidates[0].path, "kept.md");
  } finally {
    fs.rmSync(external, { force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});
