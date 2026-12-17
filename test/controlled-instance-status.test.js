const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { registerWorkspaceRequire } = require("./workspace-require.js");

registerWorkspaceRequire();
require.extensions[".ts"] = (module, filename) => {
  const output = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true, allowSyntheticDefaultImports: true },
    fileName: filename,
  });
  module._compile(output.outputText, filename);
};

const { controlledInstanceCapabilities, runtimeDiagnostics } = require("../packages/controlled-instance/src/web/status.ts");
const {
  ControlledInstanceCapabilitiesSchema,
  normalizeControlledInstanceCapabilities,
  supportsAiSessionAttachmentOnlyMessages,
  supportsAiSessionCreationMentions,
  supportsAiSessionPersistenceSettings,
  supportsAiSessionFileSizeLimitSettings,
  supportsAiSessionQueuePause,
  supportsControlledInstanceNodeAgentConnectionUpdate,
  supportsControlledInstanceModelRelay,
  supportsControlledInstanceShell,
  supportsControlledInstanceRuntimeFileDrives,
  supportsControlledInstanceOpenCodeEnvironment,
  supportsRepositoryPathSearch,
  supportsRepositoryWorktreeMoveToMain,
  supportsAiSessionTimelineCapability,
  supportsAiSessionWorkspaceCheckout,
  supportsAiSessionWorkspaceSelection,
} = require("../packages/protocol/src/control-plane.ts");
const { INSTANCE_SHELL_PROTOCOL_VERSION } = require("../packages/protocol/src/instance-shell.ts");
const { builtinManagedAppDefinitions } = require("../packages/app-runtime/src/catalog.ts");
const { managedAppLauncherPath } = require("../packages/app-runtime/src/managed-node-apps.ts");

function storagePaths(root) {
  const paths = {
    configPath: path.join(root, "config.json"),
    dataDir: root,
    appCatalogDir: path.join(root, "app-catalog"),
    appSessionsDir: path.join(root, "app-sessions"),
    triggersDir: path.join(root, "triggers"),
    runtimeDir: path.join(root, "runtime"),
    eventsDir: path.join(root, "events"),
    artifactDir: path.join(root, "artifacts"),
    logDir: path.join(root, "logs"),
    webTokenPath: path.join(root, "web-token"),
  };
  for (const [key, value] of Object.entries(paths)) {
    fs.mkdirSync(key.endsWith("Path") ? path.dirname(value) : value, { recursive: true });
  }
  return paths;
}

test("runtime diagnostics require only commands declared by the image profile", () => {
  const previous = {
    profile: process.env.TASK_HANDOFF_IMAGE_PROFILE,
    capabilities: process.env.TASK_HANDOFF_IMAGE_CAPABILITIES,
    codex: process.env.TASK_HANDOFF_CODEX_COMMAND,
  };
  process.env.TASK_HANDOFF_IMAGE_PROFILE = "codex";
  process.env.TASK_HANDOFF_IMAGE_CAPABILITIES = "terminal,codex";
  process.env.TASK_HANDOFF_CODEX_COMMAND = process.execPath;
  try {
    const diagnostics = runtimeDiagnostics(storagePaths(fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-status-"))), undefined);
    assert.deepEqual(diagnostics.image, { profile: "codex", capabilities: ["terminal", "codex"] });
    assert.equal(diagnostics.commands.find((command) => command.name === "codex").required, true);
    assert.equal(diagnostics.commands.find((command) => command.name === "claude").required, false);
    assert.equal(diagnostics.commands.find((command) => command.name === "chromium").required, false);
  } finally {
    for (const [key, value] of Object.entries({
      TASK_HANDOFF_IMAGE_PROFILE: previous.profile,
      TASK_HANDOFF_IMAGE_CAPABILITIES: previous.capabilities,
      TASK_HANDOFF_CODEX_COMMAND: previous.codex,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("runtime diagnostics ignore global managed commands and reflect private installation", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "managed-command-diagnostics-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const previous = process.env.TASK_HANDOFF_CLAUDE_COMMAND;
  process.env.TASK_HANDOFF_CLAUDE_COMMAND = process.execPath;
  t.after(() => {
    if (previous === undefined) delete process.env.TASK_HANDOFF_CLAUDE_COMMAND;
    else process.env.TASK_HANDOFF_CLAUDE_COMMAND = previous;
  });
  const paths = storagePaths(root);
  const read = () => runtimeDiagnostics(paths).commands.find((command) => command.name === "claude");
  assert.equal(read().available, false);
  assert.equal(fs.existsSync(path.join(root, "managed-apps")), false, "diagnostic reads must not materialize launchers");
  const definition = builtinManagedAppDefinitions().find((entry) => entry.launcher.id === "claude");
  const command = managedAppLauncherPath(path.join(root, "managed-apps"), definition);
  fs.mkdirSync(path.dirname(command), { recursive: true });
  fs.writeFileSync(command, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  assert.equal(read().available, true);
  assert.equal(read().path, command);
  fs.rmSync(command);
  assert.equal(read().available, false);
});

test("instance capabilities are projected from available inventory items", () => {
  const capabilities = controlledInstanceCapabilities({
    appInventory: () => ({
      observedAt: new Date().toISOString(),
      issues: [],
      items: [
        { id: "terminal-tty", kind: "tty", availability: "available" },
        { id: "codex", kind: "tty", availability: "available" },
        { id: "opencode", kind: "tty", availability: "missing-dependency" },
        { id: "chromium", kind: "gui", availability: "missing-dependency" },
      ],
    }),
  }, {
    sessionReadAgents: ["codex"],
    turnReadAgents: ["codex"],
    liveItemAgents: ["codex"],
    toolActivityAgents: ["codex"],
  }, [
    { agent: "codex", actions: { create: true, send: true }, timeline: { sessionRead: true, turnRead: true, liveItems: true }, mentions: { files: true, directories: true, skills: true, plugins: true, apps: true, references: { files: true, directories: true } } },
    { agent: "opencode", actions: { create: true, send: true }, timeline: { sessionRead: true, turnRead: true, liveItems: true } },
  ]);
  assert.equal(capabilities.features.tty, true);
  assert.equal(capabilities.features.gui, false);
  assert.equal(capabilities.features.browser, false);
  assert.equal(capabilities.features.screenshots, false);
  assert.equal(capabilities.features.aiSessionPersistenceSettings, true);
  assert.equal(supportsAiSessionWorkspaceCheckout(capabilities), true);
  assert.equal(capabilities.features.aiSessionCreationMentions, true);
  assert.equal(supportsAiSessionCreationMentions(capabilities), true);
  assert.equal(capabilities.features.codexManagedSettings, true);
  assert.equal(capabilities.features.nodeAgentConnectionUpdate, true);
  assert.deepEqual(capabilities.features.modelRelay, {
    protocols: ["openai-responses", "openai-chat-completions", "anthropic-messages", "google-generative-ai"],
    streaming: true,
  });
  assert.equal(supportsControlledInstanceModelRelay(capabilities), true);
  assert.deepEqual(capabilities.features.managedModelEnvironment, { openCodeConfig: true });
  assert.equal(supportsControlledInstanceOpenCodeEnvironment(capabilities), true);
  assert.equal(capabilities.features.repositoryPathSearch, true);
  assert.equal(capabilities.features.repositoryWorktreeMoveToMain, true);
  assert.equal(capabilities.features.runtimeFileDrives, true);
  assert.equal(supportsControlledInstanceRuntimeFileDrives(capabilities), true);
  assert.equal(supportsControlledInstanceNodeAgentConnectionUpdate(capabilities), true);
  assert.equal(supportsRepositoryPathSearch(capabilities), true);
  assert.equal(supportsRepositoryWorktreeMoveToMain(capabilities), true);
  assert.equal(supportsAiSessionPersistenceSettings(capabilities), true);
  assert.equal(capabilities.features.aiSessionQueuePause, true);
  assert.equal(supportsAiSessionQueuePause(capabilities), true);
  assert.equal(capabilities.features.aiSessionAttachmentOnlyMessages, true);
  assert.equal(supportsAiSessionAttachmentOnlyMessages(capabilities), true);
  assert.deepEqual(capabilities.features.instanceShell, {
    protocolVersion: INSTANCE_SHELL_PROTOCOL_VERSION,
    interactive: true,
    exec: true,
    execTty: true,
  });
  assert.equal(supportsControlledInstanceShell(capabilities), true);
  // Compatibility for v0.0.35: capabilities without the additive flag stay unsupported.
  assert.equal(supportsAiSessionQueuePause({ features: { aiSessionWorkspaceSelection: true } }), false);
  assert.equal(supportsAiSessionFileSizeLimitSettings(capabilities), true);
  assert.deepEqual(capabilities.features.aiSessionTimeline, {
    sessionReadAgents: ["codex"],
    turnReadAgents: ["codex"],
    liveItemAgents: ["codex"],
    toolActivityAgents: ["codex"],
  });
  assert.deepEqual(capabilities.features.aiSessionProviders.map((provider) => provider.agent), ["codex"]);
  assert.deepEqual(capabilities.features.aiSessionProviders[0].mentions, {
    files: true,
    directories: true,
    skills: true,
    plugins: true,
    apps: true,
    terminal: false,
    aiSessions: false,
    browserTabs: false,
    references: {
      files: true,
      directories: true,
      terminal: false,
      aiSessions: false,
      browserTabs: false,
    },
  });
  assert.deepEqual(capabilities.features.aiSessionConversationAttachments.uploadAgents, ["codex"]);
  assert.equal(ControlledInstanceCapabilitiesSchema.safeParse(capabilities).success, true);
  assert.equal("protocolVersion" in capabilities, false);
});

test("instance capability timeline is limited to providers available in inventory", () => {
  const capabilities = controlledInstanceCapabilities({
    appInventory: () => ({
      observedAt: new Date().toISOString(),
      issues: [],
      items: [
        { id: "codex", kind: "tty", availability: "available" },
        { id: "opencode", kind: "tty", availability: "missing-dependency" },
      ],
    }),
  }, {
    sessionReadAgents: ["codex", "opencode"],
    turnReadAgents: ["codex", "opencode"],
    liveItemAgents: ["codex", "opencode"],
    toolActivityAgents: ["codex", "opencode"],
  }, [
    { agent: "codex", actions: { create: true, send: true }, timeline: { sessionRead: true, turnRead: true, liveItems: true } },
    { agent: "opencode", actions: { create: true, send: true }, timeline: { sessionRead: true, turnRead: true, liveItems: true } },
  ]);

  assert.deepEqual(capabilities.features.aiSessionProviders.map((provider) => provider.agent), ["codex"]);
  assert.deepEqual(capabilities.features.aiSessionTimeline, {
    sessionReadAgents: ["codex"],
    turnReadAgents: ["codex"],
    liveItemAgents: ["codex"],
    toolActivityAgents: ["codex"],
  });
});

test("controlled instance capability normalization isolates malformed feature domains", () => {
  const malformed = {
    futureDocumentField: "preserved",
    features: {
      aiSessionWorkspaceSelection: true,
      aiSessionWorkspaceCheckout: true,
      aiSessionTimeline: true,
      futureFeature: { enabled: true },
    },
  };
  assert.equal(ControlledInstanceCapabilitiesSchema.safeParse(malformed).success, false);

  const normalized = normalizeControlledInstanceCapabilities(malformed);
  // Compatibility for v0.0.32: the absent additive capability disables only path search.
  assert.equal(supportsRepositoryPathSearch(normalized), false);
  // Compatibility for v0.0.33: the absent additive capability disables only worktree moves.
  assert.equal(supportsRepositoryWorktreeMoveToMain(normalized), false);
  assert.equal(supportsAiSessionWorkspaceSelection(normalized), true);
  assert.equal(supportsAiSessionWorkspaceCheckout(normalized), true);
  assert.equal(supportsAiSessionCreationMentions(normalized), false);
  assert.equal(supportsAiSessionPersistenceSettings(normalized), false);
  assert.equal(supportsAiSessionTimelineCapability(normalized, "codex", "session-read"), false);
  assert.equal(supportsControlledInstanceNodeAgentConnectionUpdate(normalized), false);
  assert.deepEqual(normalized.features.aiSessionTimeline, {
    sessionReadAgents: [],
    turnReadAgents: [],
    liveItemAgents: [],
    toolActivityAgents: [],
  });
  assert.deepEqual(normalized.features.futureFeature, { enabled: true });
  assert.equal(normalized.futureDocumentField, "preserved");
});

test("capability booleans accept only primitive booleans and keep independent domains usable", () => {
  const defaults = normalizeControlledInstanceCapabilities({ features: {} });
  const booleanFeatures = Object.keys(defaults.features).filter((key) => typeof defaults.features[key] === "boolean");
  for (const feature of booleanFeatures) {
    for (const value of [true, false, undefined, null, 0, 1, "true", "false", [], {}, new Boolean(true)]) {
      const input = { features: { [feature]: value, aiSessionTimeline: { sessionReadAgents: ["codex"] } } };
      const normalized = normalizeControlledInstanceCapabilities(input);
      assert.equal(normalized.features[feature], value === true, `${feature}: ${String(value)}`);
      assert.deepEqual(normalized.features.aiSessionTimeline.sessionReadAgents, ["codex"]);
      assert.equal(input.features[feature], value);
    }
  }
});
