const assert = require("node:assert/strict");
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

const { AiSessionMentionCatalogSchema } = require("@task-handoff/protocol/ai-sessions");
const { ClaudeControlSockSessionBridge } = require("../src/claude-control-sock.ts");
const { OpenCodeSessionBridge } = require("../src/opencode.ts");
const {
  claudeSkillRoots,
  parseSkillFrontmatter,
  skillCandidatesFromRoots,
} = require("../src/ai-session-skills.ts");

function temporaryRoot() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-structured-mentions-")));
}

function writeSkill(root, relative, name, description, body = "Follow the skill.") {
  const file = path.join(root, relative, "SKILL.md");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`);
  return fs.realpathSync(file);
}

function session(agent, cwd, extra = {}) {
  return {
    id: `ais_${agent}_structured`,
    agent,
    providerSessionId: `provider_${agent}_structured`,
    cwd,
    status: "idle",
    phase: "unknown",
    ...extra,
  };
}

function skillReference(name, skillPath) {
  return { kind: "skill", name, path: skillPath };
}

test("Claude skill roots preserve project-first priority and isolate malformed catalogs", async () => {
  const root = temporaryRoot();
  const home = path.join(root, "home");
  const project = path.join(root, "project");
  try {
    const projectSkill = writeSkill(project, ".claude/skills/docs", "docs", ">-\n  Project docs\n  win", "Project body");
    writeSkill(project, ".agents/skills/guide", "guide", "Project guide");
    writeSkill(project, ".claude/skills/duplicate", "shared", "Project duplicate");
    writeSkill(home, ".agents/skills/shared", "shared", "User duplicate");
    writeSkill(home, ".agents/skills/audit", "audit", "User audit");
    writeSkill(project, ".claude/skills/bad-name", "bad name", "Ignored");
    fs.mkdirSync(path.join(project, ".claude/skills/missing"), { recursive: true });
    fs.writeFileSync(path.join(project, ".claude/skills/missing/SKILL.md"), "No frontmatter\n");

    const roots = claudeSkillRoots(project, { HOME: home });
    const catalog = await skillCandidatesFromRoots(roots);
    assert.deepEqual(catalog.candidates.map((candidate) => candidate.name), ["audit", "docs", "guide", "shared"]);
    assert.equal(catalog.candidates.find((candidate) => candidate.name === "shared").path,
      fs.realpathSync(path.join(project, ".claude/skills/duplicate/SKILL.md")));
    assert.equal(catalog.candidates.find((candidate) => candidate.name === "docs").path, projectSkill);
    assert.equal(catalog.candidates.find((candidate) => candidate.name === "docs").description, "Project docs win");
    assert.deepEqual(catalog.diagnostics, []);
    assert.deepEqual(parseSkillFrontmatter("---\nname: \"quoted\"\ndescription: 'short'\n---\n"), {
      name: "quoted",
      description: "short",
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Windows-hosted skill catalogs keep their absolute path through validation", async () => {
  const root = temporaryRoot();
  const skillPath = "C:\\Users\\me\\.agents\\skills\\docs\\SKILL.md";
  const current = session("claude", root, {
    providerMeta: { short: "a1b2c3d4", controlSock: path.join(root, "control.sock") },
  });
  const calls = [];
  const catalog = AiSessionMentionCatalogSchema.parse({
    sessionId: current.id,
    providerSessionId: current.providerSessionId,
    cwd: "C:\\Users\\me\\project",
    candidates: [{ kind: "skill", name: "docs", description: "Read docs", path: skillPath }],
    diagnostics: [],
  });
  try {
    const bridge = new ClaudeControlSockSessionBridge(
      { applyRealtimeEvent: () => current },
      {
        list: async () => ({ ok: true, jobs: [] }),
        reply: async (short, text, options) => {
          calls.push({ short, text, options });
          return { ok: true };
        },
        kill: async () => ({ ok: true }),
        subscribe: () => () => {},
      },
      { skillMentions: { catalog: async () => catalog } },
    );

    await bridge.startMessage(current, { message: "Review the change", references: [skillReference("docs", skillPath)] });
    assert.equal(calls[0].text, "/docs\n\nReview the change\n");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Claude projects skills as slash invocations and rejects non-skill structured references", async () => {
  const root = temporaryRoot();
  const skillPath = writeSkill(root, "skills/docs", "docs", "Read docs");
  const current = session("claude", root, {
    providerMeta: { short: "a1b2c3d4", controlSock: path.join(root, "control.sock") },
  });
  const calls = [];
  const catalog = {
    sessionId: current.id,
    providerSessionId: current.providerSessionId,
    cwd: root,
    candidates: [{ kind: "skill", name: "docs", path: skillPath }],
    diagnostics: [],
  };
  try {
    const bridge = new ClaudeControlSockSessionBridge(
      { applyRealtimeEvent: () => current },
      {
        list: async () => ({ ok: true, jobs: [] }),
        reply: async (short, text, options) => {
          calls.push({ short, text, options });
          return { ok: true };
        },
        kill: async () => ({ ok: true }),
        subscribe: () => () => {},
      },
      { skillMentions: { catalog: async () => catalog } },
    );

    await bridge.startMessage(current, { message: "Review the change", references: [skillReference("docs", skillPath)] });
    assert.equal(calls[0].text, "/docs\n\nReview the change\n");

    for (const reference of [
      { kind: "plugin", name: "docs", path: "plugin://docs" },
      { kind: "app", name: "docs", path: "app://docs" },
    ]) {
      await assert.rejects(
        bridge.startMessage(current, { message: "No", references: [reference] }),
        (error) => error?.code === "AI_SESSION_REFERENCES_UNSUPPORTED",
      );
    }

    catalog.candidates = [];
    await assert.rejects(
      bridge.startMessage(current, { message: "Missing", references: [skillReference("docs", skillPath)] }),
      (error) => error?.code === "AI_SESSION_REFERENCE_UNAVAILABLE",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("OpenCode uses commands only for one skill without system instructions", async () => {
  const root = temporaryRoot();
  const docsPath = writeSkill(root, "skills/docs", "docs", "Read docs", "Use the docs workflow.");
  const auditPath = writeSkill(root, "skills/audit", "audit", "Audit", "Audit every change.");
  try {
    const current = session("opencode", root);
    const commandCalls = [];
    const promptCalls = [];
    const bridge = new OpenCodeSessionBridge({ applyRealtimeEvent: () => current }, {
      connection: async () => ({ endpoint: "http://127.0.0.1:1", headers: {} }),
      workspaceRoots: () => [root],
    });
    bridge.ensureReady = async () => undefined;
    bridge.scheduleReconcile = () => undefined;
    bridge.client = {
      skills: async () => [
        { name: "docs", description: "Read docs", location: docsPath },
        { name: "audit", description: "Audit", location: auditPath },
        { name: "bad name", location: path.join(root, "bad/SKILL.md") },
      ],
      command: async (...args) => commandCalls.push(args),
      promptAsync: async (...args) => promptCalls.push(args),
    };

    const catalog = await bridge.mentionCatalog(current);
    assert.deepEqual(catalog.candidates.map((candidate) => candidate.name), ["audit", "docs"]);
    assert.deepEqual(catalog.diagnostics, []);

    await bridge.startMessage(current, {
      message: "Review this",
      messageId: "msg_announced_skill",
      references: [skillReference("docs", docsPath)],
    });
    assert.equal(commandCalls.length, 0);
    const announced = promptCalls.shift();
    assert.match(announced[5], /Before every tool call/);
    assert.match(announced[3][0].text, /Use the docs workflow\.[\s\S]*Review this$/);
    bridge.setBriefToolUpdates(false);
    await bridge.startMessage(current, {
      message: "Review this",
      messageId: "msg_single_skill",
      references: [skillReference("docs", docsPath)],
    });
    assert.equal(commandCalls.length, 1);
    assert.equal(commandCalls[0][3], "docs");
    assert.equal(commandCalls[0][4], "Review this");
    assert.equal(promptCalls.length, 0);

    await bridge.startMessage(current, {
      message: "Review both",
      messageId: "msg_multiple_skills",
      references: [skillReference("docs", docsPath), skillReference("audit", auditPath)],
    });
    assert.equal(commandCalls.length, 1);
    assert.equal(promptCalls.length, 1);
    const text = promptCalls[0][3].find((part) => part.type === "text").text;
    assert.match(text, /<skill_content name="audit">[\s\S]*Audit every change\./);
    assert.match(text, /<skill_content name="docs">[\s\S]*Use the docs workflow\./);
    assert.match(text, /Review both$/);

    await assert.rejects(
      bridge.startMessage(current, {
        message: "Unsupported",
        messageId: "msg_plugin",
        references: [{ kind: "plugin", name: "plugin", path: "plugin://plugin" }],
      }),
      (error) => error?.code === "AI_SESSION_REFERENCES_UNSUPPORTED",
    );
    await assert.rejects(
      bridge.startMessage(current, {
        message: "Missing",
        messageId: "msg_missing_skill",
        references: [skillReference("missing", path.join(root, "missing/SKILL.md"))],
      }),
      (error) => error?.code === "AI_SESSION_REFERENCE_UNAVAILABLE",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
