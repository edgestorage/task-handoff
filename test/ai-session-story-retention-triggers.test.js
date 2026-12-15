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

const registrationToken = "instance-registration-token";
const authorization = { authorization: `Bearer ${registrationToken}` };

function pathsFor(root) {
  return {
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
}

function setEnvironment(paths) {
  const patch = {
    TASK_HANDOFF_CONFIG: paths.configPath,
    TASK_HANDOFF_DATA_DIR: paths.dataDir,
    TASK_HANDOFF_APP_CATALOG_DIR: paths.appCatalogDir,
    TASK_HANDOFF_APP_SESSION_DIR: paths.appSessionsDir,
    TASK_HANDOFF_TRIGGERS_DIR: paths.triggersDir,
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
    TASK_HANDOFF_INSTANCE_ID: "inst_story_retention_triggers",
    TASK_HANDOFF_REGISTRATION_TOKEN: registrationToken,
    TASK_HANDOFF_CONTROL_MODE: "controlled",
    TASK_HANDOFF_PRIVATE_CONFIG_LOADED: "1",
    TASK_HANDOFF_PRIVATE_CONFIG_PATH: undefined,
    TASK_HANDOFF_PRIVATE_MODEL_CATALOG_JSON: undefined,
    TASK_HANDOFF_NODE_AGENT_URL: undefined,
    TASK_HANDOFF_NODE_ID: undefined,
    TASK_HANDOFF_INSTANCE_NAME: undefined,
    TASK_HANDOFF_RUNTIME_ID: undefined,
    TASK_HANDOFF_WORKSPACE: undefined,
  };
  const previous = Object.fromEntries(Object.keys(patch).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(patch)) value === undefined ? delete process.env[key] : process.env[key] = value;
  return () => {
    for (const [key, value] of Object.entries(previous)) value === undefined ? delete process.env[key] : process.env[key] = value;
  };
}

function idleSession(aiSessions, { providerSessionId, storyId, lineage, updatedAt }) {
  return aiSessions.start({
    agent: "codex",
    creationSource: "ai-session",
    providerSessionId,
    storyId,
    lineage,
    status: "idle",
  }, { timestamp: updatedAt });
}

async function addActiveTrigger(app, sessionId) {
  const response = await app.inject({
    method: "POST",
    url: `/api/ai-sessions/${encodeURIComponent(sessionId)}/triggers`,
    payload: {
      name: "Keep this session",
      source: { type: "schedule", scheduleKind: "interval", intervalMs: 3_600_000 },
      action: { promptTemplate: "Continue" },
      target: { type: "ai-session", aiSessionId: sessionId },
    },
  });
  assert.equal(response.statusCode, 200, JSON.stringify(response.json()));
}

async function createRuntime() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-story-retention-triggers-"));
  const paths = pathsFor(root);
  const restore = setEnvironment(paths);
  const aiSessions = createAiSessionRegistry({ dir: path.join(root, "ai-sessions") });
  const app = await createWebApp({
    staticDir: path.join(root, "missing-static"),
    logger: false,
    appRuntime: new AppRuntimeManager(paths),
    aiSessionRegistry: aiSessions,
  });
  return { aiSessions, app, restore };
}

test("Story idle retention excludes root trees with active SessionTriggers", async () => {
  const { aiSessions, app, restore } = await createRuntime();
  try {
    const storyId = "story-trigger-retention";
    const roots = Array.from({ length: 6 }, (_, index) => idleSession(aiSessions, {
      providerSessionId: `thread-root-${index}`,
      storyId,
      updatedAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
    }));
    const child = idleSession(aiSessions, {
      providerSessionId: "thread-child-1",
      storyId,
      lineage: { kind: "subagent", parentProviderSessionId: roots[1].providerSessionId },
      updatedAt: "2026-01-01T00:01:30.000Z",
    });
    await addActiveTrigger(app, roots[0].id);
    await addActiveTrigger(app, child.id);

    const retention = await app.inject({
      method: "GET",
      url: "/api/internal/node-agent/ai-sessions/idle-retention",
      headers: authorization,
    });
    assert.equal(retention.statusCode, 200, JSON.stringify(retention.json()));
    assert.deepEqual(
      retention.json().data.map((candidate) => candidate.sessionId),
      roots.slice(2).map((session) => session.id),
    );

    for (const session of [roots[0], roots[1]]) {
      const close = await app.inject({
        method: "POST",
        url: `/api/internal/node-agent/ai-sessions/${encodeURIComponent(session.id)}/close`,
        headers: authorization,
        payload: { clientRequestId: `retention-${session.id}` },
      });
      assert.equal(close.statusCode, 204);
      assert.ok(aiSessions.get(session.id));
      assert.ok(aiSessions.get(child.id));
    }
  } finally {
    await app.close();
    restore();
  }
});

test("idle retention and private close skip pinned Story roots", async () => {
  const { aiSessions, app, restore } = await createRuntime();
  try {
    const root = idleSession(aiSessions, {
      providerSessionId: "thread-pinned-root",
      storyId: "story-pinned-retention",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const direct = idleSession(aiSessions, {
      providerSessionId: "thread-pinned-direct",
      updatedAt: "2026-01-01T00:01:00.000Z",
    });

    const pinned = await app.inject({
      method: "PUT",
      url: `/api/ai-sessions/${encodeURIComponent(root.id)}/pinned`,
      payload: { pinned: true },
    });
    assert.equal(pinned.statusCode, 200, JSON.stringify(pinned.json()));
    assert.equal(pinned.json().data.disposition, "updated");

    const storyRetention = await app.inject({
      method: "GET",
      url: "/api/internal/node-agent/ai-sessions/idle-retention",
      headers: authorization,
    });
    assert.equal(storyRetention.statusCode, 200, JSON.stringify(storyRetention.json()));
    assert.deepEqual(storyRetention.json().data, []);

    const instanceRetention = await app.inject({
      method: "GET",
      url: "/api/internal/node-agent/ai-sessions/instance-idle-retention",
      headers: authorization,
    });
    assert.equal(instanceRetention.statusCode, 200, JSON.stringify(instanceRetention.json()));
    assert.deepEqual(instanceRetention.json().data.map((candidate) => candidate.sessionId), [direct.id]);

    const close = await app.inject({
      method: "POST",
      url: `/api/internal/node-agent/ai-sessions/${encodeURIComponent(root.id)}/close`,
      headers: authorization,
      payload: { clientRequestId: "pinned-root-close" },
    });
    assert.equal(close.statusCode, 204);
    assert.ok(aiSessions.get(root.id));

    const directPin = await app.inject({
      method: "PUT",
      url: `/api/ai-sessions/${encodeURIComponent(direct.id)}/pinned`,
      payload: { pinned: true },
    });
    assert.equal(directPin.statusCode, 409);
    assert.equal(directPin.json().error.code, "AI_SESSION_PIN_UNAVAILABLE");
  } finally {
    await app.close();
    restore();
  }
});
