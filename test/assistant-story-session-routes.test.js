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

const instanceId = "inst_one";
const registrationToken = "instance-registration-token";
const parity = require("./fixtures/assistant-story-session-policy-parity.json");

function pathsFor(root) {
  return {
    configPath: path.join(root, "config.json"), dataDir: root, appCatalogDir: path.join(root, "app-catalog"),
    appSessionsDir: path.join(root, "app-sessions"), runtimeDir: path.join(root, "runtime"), eventsDir: path.join(root, "events"),
    artifactDir: path.join(root, "artifacts"), logDir: path.join(root, "logs"), webTokenPath: path.join(root, "web-token"),
  };
}

function setEnvironment(paths) {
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
    TASK_HANDOFF_WEB_AUTH: "off",
    TASK_HANDOFF_WORKSPACE_ROOTS: paths.dataDir,
    TASK_HANDOFF_AI_SESSION_SCAN: "0",
    TASK_HANDOFF_AI_PROCESS_SCAN: "0",
    TASK_HANDOFF_CODEX_APP_SERVER: "0",
    TASK_HANDOFF_CONTROL_MODE: "controlled",
    TASK_HANDOFF_NODE_AGENT_URL: "http://node-agent.example",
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
  };
}

function nodeAgentFetch(options = {}) {
  const requests = [];
  const fetchImpl = async (url) => {
    const value = String(url);
    requests.push(value);
    if (value.endsWith("/register")) return Response.json({ data: { id: instanceId } });
    if (value.endsWith("/heartbeat")) return Response.json({ data: {} });
    if (value.endsWith("/capabilities")) {
      return Response.json({ data: {
        stories: {
          enabled: true,
          assistantStories: { defaultEntry: true, workspaceUpdate: true, visibility: true },
        },
      } });
    }
    if (value.includes("/assistant-story-policy?")) {
      const storyId = new URL(value).searchParams.get("storyId");
      if (storyId === parity.policy.storyId && options.policyUnavailable) {
        return Response.json({ error: { code: parity.policyUnavailable.code, message: "Node Agent policy lookup failed." } }, { status: parity.policyUnavailable.statusCode });
      }
      return Response.json({ data: storyId === parity.policy.storyId ? parity.policy : { assistant: false } });
    }
    return Response.json({ data: {} });
  };
  return { fetchImpl, requests };
}

async function createRuntime(options) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-assistant-session-routes-"));
  const paths = pathsFor(dataRoot);
  const restore = setEnvironment(paths);
  const originalFetch = globalThis.fetch;
  const nodeAgent = nodeAgentFetch(options);
  globalThis.fetch = nodeAgent.fetchImpl;
  const aiSessions = createAiSessionRegistry({ dir: path.join(dataRoot, "ai-sessions") });
  const app = await createWebApp({
    staticDir: path.join(dataRoot, "missing-static"),
    logger: false,
    appRuntime: new AppRuntimeManager(paths),
    aiSessionRegistry: aiSessions,
    codexAppServer: {
      id: "assistant-session-route-stub",
      agent: "codex",
      refresh() {},
      stop() {},
      async ensureReady() {},
      supportsThreadSettingsUpdate: () => true,
      supportsProviderReload: () => false,
    },
  });
  try {
    await app.ready();
  } catch (error) {
    await app.close();
    globalThis.fetch = originalFetch;
    restore();
    throw error;
  }
  return {
    app,
    aiSessions,
    nodeAgent,
    async close() {
      await app.close();
      globalThis.fetch = originalFetch;
      restore();
      fs.rmSync(dataRoot, { recursive: true, force: true });
    },
  };
}

function createCase(name) {
  return parity.createCases.find((scenario) => scenario.name === name);
}

function associationCase(name) {
  return parity.associationCases.find((scenario) => scenario.name === name);
}

test("both managed Session creation routes reject assistant workspace conflicts before creating a Session", async () => {
  const runtime = await createRuntime();
  try {
    const cwdConflict = createCase("cwd conflict is rejected");
    const response = await runtime.app.inject({ method: "POST", url: "/api/ai-sessions", payload: cwdConflict.input });
    assert.equal(response.statusCode, cwdConflict.expected.statusCode, response.body);
    assert.equal(response.json().error.code, cwdConflict.expected.code);
    assert.equal(runtime.aiSessions.all().length, 0);

    const worktreeConflict = createCase("worktree selection is rejected");
    const automation = await runtime.app.inject({
      method: "POST",
      url: "/api/internal/node-agent/story-automation/ai-sessions",
      headers: { authorization: `Bearer ${registrationToken}` },
      payload: worktreeConflict.input,
    });
    assert.equal(automation.statusCode, worktreeConflict.expected.statusCode, automation.body);
    assert.equal(automation.json().error.code, worktreeConflict.expected.code);
    assert.equal(runtime.aiSessions.all().length, 0);
  } finally {
    await runtime.close();
  }
});

test("managed Session association rejects a conflicting assistant workspace without changing the Session", async () => {
  const runtime = await createRuntime();
  try {
    const session = runtime.aiSessions.start({
      agent: "codex",
      creationSource: "ai-session",
      cwd: "/runtime/other",
      cwdFolderId: "folder_other",
      status: "idle",
      phase: "unknown",
    }, { timestamp: "2026-11-29T00:00:00.000Z" });
    const conflict = associationCase("folder conflict is rejected");
    const response = await runtime.app.inject({
      method: "PUT",
      url: `/api/ai-sessions/${encodeURIComponent(session.id)}/story`,
      payload: { storyId: parity.policy.storyId },
    });
    assert.equal(response.statusCode, conflict.expected.statusCode, response.body);
    assert.equal(response.json().error.code, conflict.expected.code);
    assert.equal(runtime.aiSessions.get(session.id).storyId, undefined);
    assert.equal(runtime.aiSessions.get(session.id).cwd, "/runtime/other");
  } finally {
    await runtime.close();
  }
});

test("managed Session creation fails closed when the assistant policy lookup is unavailable", async () => {
  const runtime = await createRuntime({ policyUnavailable: true });
  try {
    const matching = createCase("matching workspace is bound to the authoritative assistant folder");
    const response = await runtime.app.inject({ method: "POST", url: "/api/ai-sessions", payload: matching.input });
    assert.equal(response.statusCode, parity.policyUnavailable.statusCode, response.body);
    assert.equal(response.json().error.code, parity.policyUnavailable.code);
    assert.equal(runtime.aiSessions.all().length, 0);
    assert.ok(runtime.nodeAgent.requests.some((request) => request.endsWith("/capabilities")));
    assert.ok(runtime.nodeAgent.requests.some((request) => request.includes("/assistant-story-policy?")));
  } finally {
    await runtime.close();
  }
});
