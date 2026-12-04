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

const { AppRuntimeManager } = require("../packages/app-runtime/src/runtime.ts");
const { createAiSessionRegistry } = require("../packages/ai-session-runtime/src/ai-session-registry.ts");
const { createWebApp } = require("../packages/controlled-instance/src/web/server.ts");
const {
  AI_SESSION_RESOURCE_MENTION_DESCRIPTION_MAX_LENGTH,
  AiSessionMentionCatalogSchema,
  AiSessionResourceMentionCatalogSchema,
} = require("../packages/protocol/src/ai-sessions.ts");

const instanceId = "inst_resource_route";
const registrationToken = "instance-registration-token";

function pathsFor(root) {
  return {
    configPath: path.join(root, "config.json"), dataDir: root, appCatalogDir: path.join(root, "app-catalog"),
    appSessionsDir: path.join(root, "app-sessions"), runtimeDir: path.join(root, "runtime"), eventsDir: path.join(root, "events"),
    artifactDir: path.join(root, "artifacts"), logDir: path.join(root, "logs"), webTokenPath: path.join(root, "web-token"),
  };
}

function setEnvironment(paths) {
  const gitSocketDirectory = fs.mkdtempSync(path.join(process.platform === "darwin" ? "/private/tmp" : os.tmpdir(), "th-git-"));
  const patch = {
    TASK_HANDOFF_CONFIG: paths.configPath,
    TASK_HANDOFF_DATA_DIR: paths.dataDir,
    TASK_HANDOFF_APP_CATALOG_DIR: paths.appCatalogDir,
    TASK_HANDOFF_APP_SESSION_DIR: paths.appSessionsDir,
    TASK_HANDOFF_RUNTIME_DIR: paths.runtimeDir,
    TASK_HANDOFF_EVENTS_DIR: paths.eventsDir,
    TASK_HANDOFF_ARTIFACT_DIR: paths.artifactDir,
    TASK_HANDOFF_LOG_DIR: paths.logDir,
    TASK_HANDOFF_WEB_TOKEN_FILE: paths.webTokenPath,
    TASK_HANDOFF_GIT_CREDENTIAL_SOCKET: path.join(gitSocketDirectory, "broker.sock"),
    TASK_HANDOFF_WEB_AUTH: "off",
    TASK_HANDOFF_WORKSPACE_ROOTS: paths.dataDir,
    TASK_HANDOFF_AI_SESSION_SCAN: "0",
    TASK_HANDOFF_AI_PROCESS_SCAN: "0",
    TASK_HANDOFF_CODEX_APP_SERVER: "0",
    TASK_HANDOFF_INSTANCE_ID: instanceId,
    TASK_HANDOFF_REGISTRATION_TOKEN: registrationToken,
    TASK_HANDOFF_PRIVATE_MODEL_CATALOG_JSON: undefined,
    TASK_HANDOFF_INSTANCE_PRIVATE_CONFIG_PATH: undefined,
    TASK_HANDOFF_RUNTIME_KIND: undefined,
  };
  const previous = Object.fromEntries(Object.keys(patch).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(patch)) value === undefined ? delete process.env[key] : process.env[key] = value;
  return () => {
    for (const [key, value] of Object.entries(previous)) value === undefined ? delete process.env[key] : process.env[key] = value;
    fs.rmSync(gitSocketDirectory, { recursive: true, force: true });
  };
}

function terminal(id, overrides = {}) {
  return {
    id,
    appId: "terminal-tty",
    title: `Terminal ${id}`,
    kind: "tty",
    status: "running",
    createdAt: "2026-12-03T00:00:00.000Z",
    updatedAt: "2026-12-03T00:00:00.000Z",
    workspace: { cwd: `/workspace/${id}` },
    ...overrides,
  };
}

async function createRuntime() {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-resource-mentions-route-"));
  const paths = pathsFor(dataRoot);
  const restore = setEnvironment(paths);
  const aiSessions = createAiSessionRegistry({ dir: path.join(dataRoot, "ai-sessions") });
  const runtime = new AppRuntimeManager(paths);
  let sessions = [];
  runtime.listSessions = () => sessions;
  const app = await createWebApp({
    staticDir: path.join(dataRoot, "missing-static"),
    logger: false,
    appRuntime: runtime,
    aiSessionRegistry: aiSessions,
    codexAppServer: {
      id: "resource-route-stub",
      agent: "codex",
      refresh() {},
      stop() {},
      async ensureReady() {},
      supportsThreadSettingsUpdate: () => true,
      supportsProviderReload: () => false,
      async mentionCatalog(session) {
        return {
          sessionId: session.id,
          providerSessionId: session.providerSessionId || "thread_resource_route",
          cwd: session.cwd,
          candidates: [],
          diagnostics: [],
        };
      },
    },
  });
  const session = aiSessions.start({
    agent: "codex",
    creationSource: "ai-session",
    providerSessionId: "thread_resource_route",
    cwd: dataRoot,
    status: "running",
  }, { timestamp: "2026-12-03T00:00:00.000Z" });
  return {
    app,
    aiSessions,
    session,
    setSessions(next) { sessions = next; },
    async close() {
      await app.close();
      restore();
    },
  };
}

async function resourceCatalog(app, sessionId, query = "") {
  const suffix = query ? `?query=${encodeURIComponent(query)}` : "";
  const response = await app.inject({ method: "GET", url: `/api/ai-sessions/${sessionId}/mentions/resources${suffix}` });
  assert.equal(response.statusCode, 200, response.body);
  return AiSessionResourceMentionCatalogSchema.parse(response.json().data);
}

test("resource catalog exposes only running current-instance TTY sessions with bounded metadata", async () => {
  const runtime = await createRuntime();
  try {
    runtime.setSessions([
      terminal("app_old", { title: "Old shell", appId: "bash", workspace: { cwd: "/workspace/old" }, updatedAt: "2026-12-03T01:00:00.000Z" }),
      terminal("app_new", { title: "Build shell", workspace: { cwd: "/workspace/build" }, updatedAt: "2026-12-03T03:00:00.000Z" }),
      terminal("app_tie_b", { title: "Tie B", workspace: { cwd: "/workspace/tie-b" }, updatedAt: "2026-12-03T02:00:00.000Z" }),
      terminal("app_tie_a", { title: "Tie A", workspace: { cwd: "/workspace/tie-a" }, updatedAt: "2026-12-03T02:00:00.000Z" }),
      terminal("app_stopped", { status: "stopped" }),
      terminal("app_exited", { status: "exited" }),
      terminal("app_gui", { kind: "gui" }),
      terminal("app_web", { kind: "web" }),
      terminal("app_no_app", { appId: "" }),
      terminal("app_no_cwd", { workspace: {} }),
      terminal("app whitespace"),
      null,
      "not-a-session",
    ]);

    const catalog = await resourceCatalog(runtime.app, runtime.session.id);
    assert.equal(catalog.sessionId, runtime.session.id);
    assert.equal(catalog.query, "");
    assert.deepEqual(catalog.candidates.map((candidate) => candidate.path), [
      `terminal://${instanceId}/app_new`,
      `terminal://${instanceId}/app_tie_a`,
      `terminal://${instanceId}/app_tie_b`,
      `terminal://${instanceId}/app_old`,
    ]);
    assert.deepEqual(catalog.candidates[0], {
      kind: "terminal",
      name: "Build shell",
      description: "terminal-tty",
      path: `terminal://${instanceId}/app_new`,
      status: "running",
      cwd: "/workspace/build",
    });
    assert.equal(Object.hasOwn(catalog.candidates[0], "summary"), false);
  } finally {
    await runtime.close();
  }
});

test("resource catalog filters by title, app ID, cwd, and normalized status without changing the legacy catalog", async () => {
  const runtime = await createRuntime();
  try {
    runtime.setSessions([
      terminal("app_build", { title: "Build shell", workspace: { cwd: "/workspace/build" } }),
      terminal("app_bash", { title: "Old shell", appId: "bash", workspace: { cwd: "/workspace/old" } }),
    ]);

    assert.deepEqual((await resourceCatalog(runtime.app, runtime.session.id, "  BUILD  ")).candidates.map((candidate) => candidate.name), ["Build shell"]);
    assert.deepEqual((await resourceCatalog(runtime.app, runtime.session.id, "BASH")).candidates.map((candidate) => candidate.name), ["Old shell"]);
    assert.deepEqual((await resourceCatalog(runtime.app, runtime.session.id, "/workspace/build")).candidates.map((candidate) => candidate.name), ["Build shell"]);
    assert.equal((await resourceCatalog(runtime.app, runtime.session.id, "RUNNING")).candidates.length, 2);
    assert.deepEqual((await resourceCatalog(runtime.app, runtime.session.id, "missing")).candidates, []);

    const legacy = await runtime.app.inject({ method: "GET", url: `/api/ai-sessions/${runtime.session.id}/mentions` });
    assert.equal(legacy.statusCode, 200, legacy.body);
    assert.deepEqual(AiSessionMentionCatalogSchema.parse(legacy.json().data), {
      sessionId: runtime.session.id,
      providerSessionId: "thread_resource_route",
      cwd: runtime.session.cwd,
      candidates: [],
      diagnostics: [],
    });

    const oversized = await runtime.app.inject({
      method: "GET",
      url: `/api/ai-sessions/${runtime.session.id}/mentions/resources?query=${"x".repeat(241)}`,
    });
    assert.equal(oversized.statusCode, 400, oversized.body);

    const missing = await runtime.app.inject({ method: "GET", url: "/api/ai-sessions/ais_missing/mentions/resources" });
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.json().error.code, "AI_SESSION_NOT_FOUND");
  } finally {
    await runtime.close();
  }
});

test("resource catalog truncates labels, caps candidates at 100, and ignores oversized metadata", async () => {
  const runtime = await createRuntime();
  try {
    const sessions = [terminal("app_truncate", {
      title: "界".repeat(300),
      appId: "a".repeat(1200),
      updatedAt: "2026-12-03T05:00:00.000Z",
    })];
    for (let index = 0; index < 105; index += 1) {
      sessions.push(terminal(`app_${String(index).padStart(3, "0")}`, {
        updatedAt: new Date(Date.UTC(2026, 11, 3, 0, 0, index)).toISOString(),
      }));
    }
    sessions.push(terminal("app_cwd_too_long", {
      workspace: { cwd: `/${"x".repeat(4096)}` },
      updatedAt: "2026-12-03T06:00:00.000Z",
    }));
    runtime.setSessions(sessions);

    const catalog = await resourceCatalog(runtime.app, runtime.session.id);
    assert.equal(catalog.candidates.length, 100);
    assert.equal(catalog.candidates[0].path, `terminal://${instanceId}/app_truncate`);
    assert.equal(Array.from(catalog.candidates[0].name).length, 240);
    assert.equal(Array.from(catalog.candidates[0].description).length, AI_SESSION_RESOURCE_MENTION_DESCRIPTION_MAX_LENGTH);
    assert.equal(catalog.candidates.at(-1).path, `terminal://${instanceId}/app_006`);
  } finally {
    await runtime.close();
  }
});

test("resource catalog includes accessible AI Sessions from the current instance and excludes the edited session", async () => {
  const runtime = await createRuntime();
  try {
    const planner = runtime.aiSessions.start({
      agent: "codex",
      creationSource: "ai-session",
      providerSessionId: "thread_planner",
      title: "Planner",
      cwd: "/workspace/planner",
      status: "waiting",
      phase: "approval",
      summary: "Waiting for review",
    }, { timestamp: "2026-12-03T04:00:00.000Z" });
    const idle = runtime.aiSessions.start({
      agent: "claude",
      creationSource: "ai-session",
      providerSessionId: "thread_idle",
      userPrompt: "Summarize the release notes",
      cwd: "/workspace/idle",
      status: "idle",
    }, { timestamp: "2026-12-03T02:00:00.000Z" });
    runtime.aiSessions.start({
      agent: "codex",
      creationSource: "ai-session",
      providerSessionId: "thread_no_cwd",
      title: "No workspace",
      status: "running",
    }, { timestamp: "2026-12-03T05:00:00.000Z" });
    runtime.setSessions([
      terminal("app_build", {
        title: "Build shell",
        updatedAt: "2026-12-03T03:00:00.000Z",
      }),
    ]);

    const catalog = await resourceCatalog(runtime.app, runtime.session.id);
    assert.deepEqual(catalog.candidates.map((candidate) => candidate.path), [
      `session://${instanceId}/${planner.id}`,
      `terminal://${instanceId}/app_build`,
      `session://${instanceId}/${idle.id}`,
    ]);
    assert.equal(catalog.candidates.some((candidate) => candidate.path === `session://${instanceId}/${runtime.session.id}`), false);

    assert.deepEqual(catalog.candidates[0], {
      kind: "ai-session",
      name: "Planner",
      description: "codex · approval",
      path: `session://${instanceId}/${planner.id}`,
      status: "waiting",
      cwd: "/workspace/planner",
      summary: "Waiting for review",
    });
    assert.deepEqual(
      catalog.candidates[2],
      {
        kind: "ai-session",
        name: "Summarize the release notes",
        description: "claude",
        path: `session://${instanceId}/${idle.id}`,
        status: "idle",
        cwd: "/workspace/idle",
      },
    );

    assert.deepEqual(
      (await resourceCatalog(runtime.app, runtime.session.id, "APPROVAL")).candidates.map((candidate) => candidate.name),
      ["Planner"],
    );
    assert.deepEqual(
      (await resourceCatalog(runtime.app, runtime.session.id, "REVIEW")).candidates.map((candidate) => candidate.name),
      ["Planner"],
    );
    assert.deepEqual(
      (await resourceCatalog(runtime.app, runtime.session.id, "/workspace/idle")).candidates.map((candidate) => candidate.name),
      ["Summarize the release notes"],
    );
    assert.deepEqual(
      (await resourceCatalog(runtime.app, runtime.session.id, "idle")).candidates.map((candidate) => candidate.name),
      ["Summarize the release notes"],
    );
  } finally {
    await runtime.close();
  }
});
