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
const { SessionTriggerSnapshotSchema, TriggerTemplateSnapshotSchema } = require("../packages/protocol/src/triggers.ts");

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

function setEnvironment(paths, workspace) {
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
    TASK_HANDOFF_INSTANCE_ID: "inst_trigger_routes",
    TASK_HANDOFF_PRIVATE_CONFIG_LOADED: "1",
    TASK_HANDOFF_PRIVATE_CONFIG_PATH: undefined,
    TASK_HANDOFF_PRIVATE_MODEL_CATALOG_JSON: undefined,
    TASK_HANDOFF_REGISTRATION_TOKEN: undefined,
    TASK_HANDOFF_NODE_AGENT_URL: undefined,
    TASK_HANDOFF_NODE_ID: undefined,
    TASK_HANDOFF_INSTANCE_NAME: undefined,
    TASK_HANDOFF_RUNTIME_ID: undefined,
    TASK_HANDOFF_WORKSPACE: workspace,
    TASK_HANDOFF_CONTROL_MODE: undefined,
  };
  const previous = Object.fromEntries(Object.keys(patch).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(patch)) value === undefined ? delete process.env[key] : process.env[key] = value;
  return () => {
    for (const [key, value] of Object.entries(previous)) value === undefined ? delete process.env[key] : process.env[key] = value;
  };
}

async function waitFor(predicate, message, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() >= deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test("session trigger routes keep template edits independent from applied triggers and expose v1 compatibility", async (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-trigger-routes-"));
  const paths = pathsFor(root);
  const restore = setEnvironment(paths);
  const aiSessions = createAiSessionRegistry({ dir: path.join(root, "ai-sessions") });
  const app = await createWebApp({
    staticDir: path.join(root, "missing-static"),
    logger: false,
    appRuntime: new AppRuntimeManager(paths),
    aiSessionRegistry: aiSessions,
  });
  context.after(async () => {
    await app.close();
    restore();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await app.ready();

  const createTemplate = await app.inject({
    method: "POST",
    url: "/api/trigger-templates",
    payload: {
      name: "Route template",
      source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
      action: { promptTemplate: "Route {{trigger.name}}" },
    },
  });
  assert.equal(createTemplate.statusCode, 200);
  const template = TriggerTemplateSnapshotSchema.parse({ revision: 0, templates: [createTemplate.json().data.template] }).templates[0];

  const apply = await app.inject({
    method: "POST",
    url: "/api/ai-sessions/session-route/triggers/apply",
    payload: {
      templateId: template.templateId,
      target: { type: "ai-session", aiSessionId: "session-route" },
      maxRuns: 2,
    },
  });
  assert.equal(apply.statusCode, 200);
  const applied = apply.json().data.trigger;
  assert.equal(applied.templateRef.templateId, template.templateId);

  const temporaryPayload = {
    name: "Temporary route task",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 30_000 },
    action: { promptTemplate: "Temporary {{trigger.name}}" },
    target: { type: "ai-session", aiSessionId: "session-route" },
    maxRuns: 1,
    clientRequestId: "temporary-route-request",
  };
  const temporary = await app.inject({
    method: "POST",
    url: "/api/ai-sessions/session-route/triggers",
    payload: temporaryPayload,
  });
  assert.equal(temporary.statusCode, 200);
  assert.equal(temporary.json().data.created, true);
  const temporaryRetry = await app.inject({
    method: "POST",
    url: "/api/ai-sessions/session-route/triggers",
    payload: { ...temporaryPayload, name: "Temporary route retry" },
  });
  assert.equal(temporaryRetry.statusCode, 200);
  assert.equal(temporaryRetry.json().data.created, false);
  assert.equal(temporaryRetry.json().data.trigger.sessionTriggerId, temporary.json().data.trigger.sessionTriggerId);

  const session = await app.inject({ method: "GET", url: "/api/ai-sessions/session-route/triggers" });
  assert.equal(session.statusCode, 200);
  assert.equal(SessionTriggerSnapshotSchema.parse(session.json().data).triggers.length, 2);

  const update = await app.inject({
    method: "PUT",
    url: `/api/trigger-templates/${encodeURIComponent(template.templateId)}`,
    payload: {
      name: "Route template v2",
      source: { type: "schedule", scheduleKind: "interval", intervalMs: 120_000 },
      action: { promptTemplate: "Route v2 {{trigger.name}}" },
    },
  });
  assert.equal(update.statusCode, 200);
  const updatedTemplate = update.json().data.template;
  assert.equal(updatedTemplate.templateId, template.templateId);
  assert.notEqual(updatedTemplate.definitionHash, template.definitionHash);

  const unchanged = await app.inject({ method: "GET", url: "/api/ai-sessions/session-route/triggers" });
  assert.equal(
    unchanged.json().data.triggers.find((trigger) => trigger.sessionTriggerId === applied.sessionTriggerId).definitionHash,
    applied.definitionHash,
  );

  const legacyBeforePropagation = await app.inject({ method: "GET", url: "/api/triggers" });
  assert.equal(legacyBeforePropagation.statusCode, 200);
  assert.equal(Number.isInteger(legacyBeforePropagation.json().data.revision), true);
  assert.equal(legacyBeforePropagation.json().data.configs.length, 1);
  assert.equal(legacyBeforePropagation.json().data.configs[0].configHash, updatedTemplate.definitionHash);
  assert.equal(legacyBeforePropagation.json().data.deployments.length, 1);
  assert.equal(legacyBeforePropagation.json().data.deployments[0].configHash, updatedTemplate.definitionHash);

  const legacyAliasEnable = await app.inject({
    method: "POST",
    url: `/api/triggers/${encodeURIComponent(template.definitionHash)}/enable`,
  });
  assert.equal(legacyAliasEnable.statusCode, 200);
  assert.equal(legacyAliasEnable.json().data.config.configHash, updatedTemplate.definitionHash);

  const candidates = await app.inject({ method: "GET", url: `/api/trigger-templates/${encodeURIComponent(template.templateId)}/session-triggers` });
  assert.equal(candidates.json().data.candidates.length, 1);
  assert.equal(candidates.json().data.candidates[0].forked, false);

  const propagate = await app.inject({
    method: "POST",
    url: `/api/trigger-templates/${encodeURIComponent(template.templateId)}/propagate`,
    payload: {
      source: updatedTemplate.source,
      action: updatedTemplate.action,
      policy: updatedTemplate.policy,
      definitionHash: updatedTemplate.definitionHash,
      items: [{ sessionId: "session-route", sessionTriggerId: applied.sessionTriggerId }],
    },
  });
  assert.equal(propagate.statusCode, 200);
  assert.equal(propagate.json().data.results[0].updated, true);
  const afterPropagation = await app.inject({ method: "GET", url: "/api/ai-sessions/session-route/triggers" });
  assert.equal(afterPropagation.json().data.triggers[0].sessionTriggerId, applied.sessionTriggerId);
  assert.equal(afterPropagation.json().data.triggers[0].templateRef.appliedHash, updatedTemplate.definitionHash);

  const legacy = await app.inject({ method: "GET", url: "/api/triggers" });
  assert.equal(legacy.statusCode, 200);
  assert.ok(legacy.json().data.revision >= legacyBeforePropagation.json().data.revision);
  assert.equal(legacy.json().data.configs[0].configHash, updatedTemplate.definitionHash);
  assert.equal(legacy.json().data.deployments[0].deploymentId, applied.sessionTriggerId);

  const deleteTemplate = await app.inject({
    method: "DELETE",
    url: `/api/trigger-templates/${encodeURIComponent(template.templateId)}`,
  });
  assert.equal(deleteTemplate.statusCode, 200);
  const legacyAfterTemplateDeletion = await app.inject({ method: "GET", url: "/api/triggers" });
  assert.equal(legacyAfterTemplateDeletion.statusCode, 200);
  assert.equal(legacyAfterTemplateDeletion.json().data.configs[0].configHash, updatedTemplate.definitionHash);
  assert.equal(legacyAfterTemplateDeletion.json().data.deployments[0].deploymentId, applied.sessionTriggerId);

  const unbind = await app.inject({ method: "DELETE", url: `/api/triggers/${encodeURIComponent(updatedTemplate.definitionHash)}/deployments/${encodeURIComponent(applied.sessionTriggerId)}` });
  assert.equal(unbind.statusCode, 200);
  const afterUnbind = await app.inject({ method: "GET", url: "/api/ai-sessions/session-route/triggers" });
  assert.equal(
    afterUnbind.json().data.triggers.some((trigger) => trigger.sessionTriggerId === applied.sessionTriggerId),
    false,
  );
  assert.equal(
    afterUnbind.json().data.triggers.some((trigger) => trigger.sessionTriggerId === temporary.json().data.trigger.sessionTriggerId),
    true,
  );
});

test("session trigger snapshots and deltas project the live script runtime", async (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-script-runtime-routes-"));
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace, { recursive: true });
  const scriptPath = path.join(workspace, "run.sh");
  fs.writeFileSync(scriptPath, "#!/bin/sh\nprintf 'route boot\\n'\nwhile [ ! -f finish ]; do sleep 0.02; done\nprintf 'route final\\n'\nexit 2\n");
  fs.chmodSync(scriptPath, 0o755);
  const paths = pathsFor(root);
  const restore = setEnvironment(paths, workspace);
  const aiSessions = createAiSessionRegistry({ dir: path.join(root, "ai-sessions") });
  const app = await createWebApp({
    staticDir: path.join(root, "missing-static"),
    logger: false,
    appRuntime: new AppRuntimeManager(paths),
    aiSessionRegistry: aiSessions,
  });
  context.after(async () => {
    await app.close();
    restore();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await app.ready();

  const created = await app.inject({
    method: "POST",
    url: "/api/ai-sessions/session-script/triggers",
    payload: {
      name: "Live script runtime",
      source: { type: "script", path: "run.sh", args: [], runWithInstance: true },
      action: { promptTemplate: "Result: {{event.summary}}" },
      target: { type: "ai-session", aiSessionId: "session-script" },
      clientRequestId: "script-runtime-route-request",
    },
  });
  assert.equal(created.statusCode, 200);
  const triggerId = created.json().data.trigger.sessionTriggerId;

  const snapshot = async () => {
    const response = await app.inject({ method: "GET", url: "/api/ai-sessions/session-script/triggers" });
    assert.equal(response.statusCode, 200);
    return SessionTriggerSnapshotSchema.parse(response.json().data).triggers.find((trigger) => trigger.sessionTriggerId === triggerId);
  };
  let running;
  await waitFor(async () => {
    running = await snapshot();
    return running?.scriptRuntime?.status === "running" && running.scriptRuntime.lastOutputLine === "route boot";
  }, "script runtime route did not report running output");
  assert.equal(running?.scriptRuntime?.status, "running");
  assert.equal(running?.scriptRuntime?.lastOutputLine, "route boot");

  const delta = await app.inject({ method: "GET", url: "/api/ai-sessions/session-script/triggers?sinceRevision=0" });
  assert.equal(delta.statusCode, 200);
  const deltaTrigger = delta.json().data.upserts.find((trigger) => trigger.sessionTriggerId === triggerId);
  assert.equal(deltaTrigger?.scriptRuntime?.status, "running");
  assert.equal(deltaTrigger?.scriptRuntime?.lastOutputLine, "route boot");

  fs.writeFileSync(path.join(workspace, "finish"), "");
  let stopped;
  await waitFor(async () => {
    stopped = await snapshot();
    return stopped?.scriptRuntime?.status === "stopped" && stopped.scriptRuntime.lastOutputLine === "route final";
  }, "script runtime route did not report stopped output");
  assert.equal(stopped?.scriptRuntime?.status, "stopped");
  assert.equal(stopped?.scriptRuntime?.lastOutputLine, "route final");

  const settledDelta = await app.inject({ method: "GET", url: "/api/ai-sessions/session-script/triggers?sinceRevision=0" });
  const settledTrigger = settledDelta.json().data.upserts.find((trigger) => trigger.sessionTriggerId === triggerId);
  assert.equal(settledTrigger?.scriptRuntime?.status, "stopped");
  assert.equal(settledTrigger?.scriptRuntime?.lastOutputLine, "route final");
});
