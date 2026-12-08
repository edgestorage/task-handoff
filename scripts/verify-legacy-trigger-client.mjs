#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import WebSocket from "ws";

const repoRoot = path.resolve(import.meta.dirname, "..");
const { values: options } = parseArgs({
  options: {
    "base-url": { type: "string" },
    profile: { type: "string", default: "staging109" },
    tag: { type: "string", default: "v0.0.68" },
    instance: { type: "string" },
    session: { type: "string" },
    "keep-temp": { type: "boolean", default: false },
    "no-run": { type: "boolean", default: false },
  },
  allowPositionals: false,
});

const credentials = readCredentials();
const baseUrl = normalizeBaseUrl(options["base-url"] || process.env.TASK_HANDOFF_BASE_URL || credentials.origin);
const token = process.env.TASK_HANDOFF_TOKEN || credentials.token;
const tag = options.tag;
const runChecks = !options["no-run"];
const stamp = Date.now().toString(36);
const templateName = `legacy-compat-${stamp}`;
const temporaryName = `legacy-temp-${stamp}`;
const checks = [];
let legacyTempDir;
let socket;
let templateHash;
let temporarySessionTriggerId;
let resolvedInstanceId;
let resolvedSessionId;
const eventLog = [];
const eventWaiters = [];

try {
  const legacy = await loadLegacyClient();
  log(`legacy source: ${tag}`);
  log(`control plane: ${baseUrl}`);

  const health = await rawRequest("/api/health");
  check("health", Boolean(health?.data?.ok), `protocol=${health?.data?.protocolVersion}`);

  const { instanceId, sessionId } = await resolveTarget(legacy.api);
  resolvedInstanceId = instanceId;
  resolvedSessionId = sessionId;
  log(`target: ${instanceId} / ${sessionId}`);

  const baseline = await legacy.api.list();
  assertLegacySnapshot(baseline, "baseline");
  check("legacy list baseline", true, `${baseline.triggers.length} templates`);

  await connectEvents();

  const created = await legacy.api.create({
    name: templateName,
    description: "v0.0.68 trigger-client compatibility harness",
    source: { type: "schedule", scheduleKind: "daily", timeOfDay: "03:00", timezone: "UTC" },
    action: { promptTemplate: "Legacy v0.0.68 compatibility probe" },
    policy: { maxConcurrentRuns: 1, whenBusy: "skip" },
  });
  templateHash = created.configHash;
  check("legacy create", created.name === templateName && Boolean(templateHash), templateHash);

  const listedAfterCreate = await legacy.api.list();
  assertLegacySnapshot(listedAfterCreate, "after create");
  const createdEntry = findTemplate(listedAfterCreate, templateHash);
  assert.ok(createdEntry, "created template must appear in the legacy /api/triggers projection");
  assert.deepEqual(createdEntry.config.source, { type: "schedule", scheduleKind: "daily", timeOfDay: "03:00", timezone: "UTC" });
  check("legacy list reads template directory", true, "unknown fields ignored");

  await waitForEvent((event) => event.type === "trigger.created" && event.payload?.configHash === templateHash, "trigger.created");
  check("legacy topic receives trigger.created", true);

  const updateInput = {
    name: `${templateName}-updated`,
    description: "v0.0.68 compatibility harness after update",
    source: { type: "schedule", scheduleKind: "daily", timeOfDay: "03:05", timezone: "UTC" },
    action: { promptTemplate: "Legacy v0.0.68 compatibility probe updated" },
    policy: { maxConcurrentRuns: 1, whenBusy: "skip" },
  };
  const updated = await legacy.api.update(templateHash, updateInput);
  const previousHash = templateHash;
  assert.equal(updated.previousConfigHash, previousHash);
  templateHash = updated.trigger?.configHash || updated.configHash;
  assert.ok(templateHash && templateHash !== previousHash, "template update must return a new content hash");
  check("legacy update wrapper", true, `${previousHash} -> ${templateHash}`);

  const listedAfterUpdate = await legacy.api.list();
  assertLegacySnapshot(listedAfterUpdate, "after update");
  assert.ok(findTemplate(listedAfterUpdate, templateHash), "updated template must be visible through the legacy projection");
  assert.equal(findTemplate(listedAfterUpdate, previousHash), undefined, "old content hash must not remain in the directory");
  await waitForEvent((event) => event.type === "trigger.updated" && event.topic === "triggers", "trigger.updated");
  check("legacy topic receives trigger.updated", true, "old clients refresh on topic only");

  const bound = await legacy.api.bindSession(instanceId, sessionId, templateHash);
  assert.equal(bound.config.configHash, templateHash);
  assert.equal(bound.deployment.target.aiSessionId, sessionId);
  assert.ok(bound.deployment.deploymentId, "bind must return a deployment identity");
  check("legacy bind", true, bound.deployment.deploymentId);

  const boundEvent = await waitForEvent(
    (event) => event.type === "trigger.deployment.bound" && event.payload?.sessionId === sessionId,
    "trigger.deployment.bound",
  );
  const boundPayload = legacy.protocol.ControlPlaneAiSessionTriggerBoundEventSchema.parse(boundEvent.payload);
  assert.equal(boundPayload.instanceId, instanceId);
  assert.equal(boundPayload.mutation?.config.configHash, templateHash);
  check("legacy bind event payload", true, "old payload schema accepted without strict fields");

  await waitForLegacyDeployment(legacy.api, templateHash, sessionId, 1);
  const listedAfterBind = await legacy.api.list();
  assertLegacySnapshot(listedAfterBind, "after bind");
  const boundEntry = findTemplate(listedAfterBind, templateHash);
  assert.equal(boundEntry?.deploymentCount, 1);
  assert.equal(boundEntry.deployments[0]?.deployment.target.aiSessionId, sessionId);
  check("legacy bind is visible in list", true);

  if (runChecks) {
    await legacy.api.run(instanceId, templateHash, bound.deployment.deploymentId);
    const runEvent = await waitForEvent(
      (event) => event.type.startsWith("trigger.run.") && event.topic === "triggers",
      "trigger.run.changed",
    );
    assert.equal(runEvent.topic, "triggers");
    check("legacy run wrapper", true, runEvent.type);
    await waitForLegacyRun(legacy.api, templateHash, "manual");
    check("legacy run appears in recent runs", true, "eventType=manual");
  }

  const unbound = await legacy.api.unbindSession(instanceId, sessionId, templateHash);
  check("legacy unbind", unbound !== undefined, "response accepted");
  const unboundEvent = await waitForEvent(
    (event) => event.type === "trigger.deployment.unbound" && event.payload?.sessionId === sessionId,
    "trigger.deployment.unbound",
  );
  legacy.protocol.ControlPlaneAiSessionTriggerUnboundEventSchema.parse(unboundEvent.payload);
  await waitForLegacyDeployment(legacy.api, templateHash, sessionId, 0);
  const listedAfterUnbind = await legacy.api.list();
  assertLegacySnapshot(listedAfterUnbind, "after unbind");
  const unboundEntry = findTemplate(listedAfterUnbind, templateHash);
  assert.equal(unboundEntry?.deploymentCount, 0, "unbind must not delete the template");
  check("legacy unbind keeps template", true);

  const applied = await legacy.api.apply(templateHash, {
    instanceIds: [instanceId],
    target: { type: "ai-session", aiSessionId: sessionId },
    enabled: true,
  });
  assert.equal(applied.configHash, templateHash);
  assert.ok(Array.isArray(applied.results));
  await waitForLegacyDeployment(legacy.api, templateHash, sessionId, 1);
  check("legacy apply wrapper", true, `${applied.results.length} result(s)`);
  await legacy.api.unbindSession(instanceId, sessionId, templateHash);
  await waitForLegacyDeployment(legacy.api, templateHash, sessionId, 0);

  await createTemporarySessionTrigger(instanceId, sessionId);
  const listedWithTemporary = await legacy.api.list();
  assertLegacySnapshot(listedWithTemporary, "with temporary trigger");
  assert.equal(findTemplateByName(listedWithTemporary, temporaryName), undefined, "temporary task must not leak into /api/triggers");
  const templates = await rawRequest("/api/trigger-templates");
  assert.equal(
    (templates?.data?.templates || []).some((template) => template.name === temporaryName),
    false,
    "temporary task must not leak into /api/trigger-templates",
  );
  check("temporary task is isolated", true, temporarySessionTriggerId);

  await legacy.api.remove(templateHash);
  templateHash = undefined;
  await waitForLegacyTemplateAbsent(legacy.api, [templateName, `${templateName}-updated`]);
  const listedAfterDelete = await legacy.api.list();
  assertLegacySnapshot(listedAfterDelete, "after delete");
  assert.equal(findTemplateByName(listedAfterDelete, templateName), undefined, "deleted template must disappear from legacy directory");
  assert.equal(findTemplateByName(listedAfterDelete, `${templateName}-updated`), undefined, "deleted template copy must be removed from the instance projection");
  check("legacy remove wrapper", true);

  printSummary();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await cleanup();
  if (!options["keep-temp"] && legacyTempDir) fs.rmSync(legacyTempDir, { recursive: true, force: true });
  socket?.close();
}

function readCredentials() {
  const profile = options.profile;
  const configDir = path.join(os.homedir(), ".config", "task-handoff", "cli");
  const profiles = JSON.parse(fs.readFileSync(path.join(configDir, "profiles.json"), "utf8"));
  const stored = JSON.parse(fs.readFileSync(path.join(configDir, "credentials.json"), "utf8"));
  const selected = (profiles.profiles || []).find((entry) => entry.label === profile);
  const credential = stored.credentials?.[profile];
  if (!selected) throw new Error(`Unknown CLI profile: ${profile}`);
  if (!credential?.sessionToken) throw new Error(`CLI profile ${profile} has no session token.`);
  return { origin: selected.origin, token: credential.sessionToken };
}

function normalizeBaseUrl(value) {
  if (!value) throw new Error("A control plane base URL is required (--base-url, TASK_HANDOFF_BASE_URL, or profile).");
  return value.replace(/\/+$/, "");
}

async function loadLegacyClient() {
  legacyTempDir = fs.mkdtempSync(path.join(os.tmpdir(), `task-handoff-${tag.replace(/[^a-z0-9]/gi, "-")}-`));
  const archivePath = path.join(legacyTempDir, "legacy.tar");
  const paths = [
    "packages/protocol/package.json",
    "packages/protocol/src/triggers.ts",
    "packages/protocol/src/internal/text-schemas.ts",
    "packages/control-plane-client/package.json",
    "packages/control-plane-client/src/triggers.ts",
    "packages/control-plane-client/src/json-request.ts",
  ];
  execFileSync("git", ["archive", "--format=tar", "--output", archivePath, tag, ...paths], { cwd: repoRoot });
  execFileSync("tar", ["-xf", archivePath, "-C", legacyTempDir]);

  const modulesDir = path.join(legacyTempDir, "node_modules");
  fs.mkdirSync(path.join(modulesDir, "@task-handoff"), { recursive: true });
  fs.symlinkSync(path.join(legacyTempDir, "packages/protocol"), path.join(modulesDir, "@task-handoff/protocol"), "dir");
  fs.symlinkSync(path.join(legacyTempDir, "packages/control-plane-client"), path.join(modulesDir, "@task-handoff/control-plane-client"), "dir");
  const require = createRequire(path.join(repoRoot, "package.json"));
  fs.symlinkSync(path.dirname(require.resolve("zod/package.json")), path.join(modulesDir, "zod"), "dir");

  const clientModule = await import(pathToFileURL(path.join(legacyTempDir, "packages/control-plane-client/src/triggers.ts")).href);
  const protocolModule = await import(pathToFileURL(path.join(legacyTempDir, "packages/protocol/src/triggers.ts")).href);
  const transport = {
    async request(requestPath, schema, init = {}) {
      const response = await fetch(`${baseUrl}${requestPath}`, {
        ...init,
        headers: {
          ...(init.headers || {}),
          authorization: `Bearer ${token}`,
          accept: "application/json",
        },
      });
      const text = await response.text();
      let body;
      try {
        body = text ? JSON.parse(text) : undefined;
      } catch {
        throw new Error(`${init.method || "GET"} ${requestPath} returned non-JSON (${response.status}): ${text.slice(0, 300)}`);
      }
      if (!response.ok) {
        throw new Error(`${init.method || "GET"} ${requestPath} failed (${response.status}): ${JSON.stringify(body).slice(0, 1000)}`);
      }
      return schema.parse(body);
    },
  };
  return { api: clientModule.createControlPlaneTriggersApi(transport), protocol: protocolModule };
}

async function resolveTarget(api) {
  let instanceId = options.instance || process.env.TASK_HANDOFF_INSTANCE_ID;
  let sessionId = options.session || process.env.TASK_HANDOFF_SESSION_ID;
  if (instanceId && sessionId) return { instanceId, sessionId };
  const instances = (await rawRequest("/api/controlled-instances"))?.data || [];
  const sessions = (await rawRequest("/api/ai-sessions"))?.data?.instances || [];
  for (const entry of sessions) {
    if (instanceId && entry.instanceId !== instanceId) continue;
    const session = entry.aiSessions?.sessions?.[0];
    if (!session) continue;
    instanceId ||= entry.instanceId;
    sessionId ||= session.id;
    break;
  }
  if (!instanceId || !sessionId) throw new Error("No AI session is available; pass --instance and --session.");
  return { instanceId, sessionId };
}

function assertLegacySnapshot(snapshot, label) {
  assert.ok(snapshot && typeof snapshot.updatedAt === "string", `${label}: legacy snapshot updatedAt`);
  assert.ok(Array.isArray(snapshot.triggers), `${label}: legacy triggers array`);
  for (const template of snapshot.triggers) {
    assert.equal(template.configHash, template.config.configHash, `${label}: projection hash matches config`);
    assert.ok(Array.isArray(template.deployments), `${label}: deployments array`);
    assert.ok(Array.isArray(template.recentRuns), `${label}: recentRuns array`);
  }
}

function findTemplate(snapshot, configHash) {
  return snapshot.triggers.find((template) => template.configHash === configHash);
}

function findTemplateByName(snapshot, name) {
  return snapshot.triggers.find((template) => template.config.name === name);
}

async function waitForLegacyRun(api, configHash, eventType) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const snapshot = await api.list();
    const entry = findTemplate(snapshot, configHash);
    if (entry?.recentRuns?.some((run) => run.eventType === eventType)) return;
    await sleep(500);
  }
  throw new Error(`Timed out waiting for legacy ${eventType} run`);
}

async function waitForLegacyDeployment(api, configHash, sessionId, expected) {
  // The node-agent publishes its instance observation on a 30-second cadence;
  // the control-plane legacy projection only changes on the next fleet refresh.
  const deadline = Date.now() + 75_000;
  while (Date.now() < deadline) {
    const snapshot = await api.list();
    const entry = findTemplate(snapshot, configHash);
    const count = entry?.deployments?.filter((item) => item.deployment.target.aiSessionId === sessionId).length || 0;
    if (count === expected) return;
    await sleep(1_000);
  }
  throw new Error(`Timed out waiting for legacy deployment count ${expected}`);
}

async function waitForLegacyTemplateAbsent(api, names) {
  const deadline = Date.now() + 75_000;
  while (Date.now() < deadline) {
    const snapshot = await api.list();
    if (names.every((name) => findTemplateByName(snapshot, name) === undefined)) return;
    await sleep(1_000);
  }
  throw new Error(`Timed out waiting for deleted templates to leave the legacy projection: ${names.join(", ")}`);
}

async function createTemporarySessionTrigger(instanceId, sessionId) {
  const response = await rawRequest(
    `/api/controlled-instances/${encodeURIComponent(instanceId)}/ai-sessions/${encodeURIComponent(sessionId)}/triggers`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: temporaryName,
        source: { type: "schedule", scheduleKind: "interval", intervalMs: 86_400_000 },
        action: { promptTemplate: "Legacy temporary-task isolation probe" },
        target: { type: "ai-session", aiSessionId: sessionId },
        maxRuns: 1,
        clientRequestId: `legacy-temp-${stamp}`,
      }),
    },
  );
  temporarySessionTriggerId = response?.data?.trigger?.sessionTriggerId;
  assert.ok(temporarySessionTriggerId?.startsWith("stg_"), "temporary trigger must have a SessionTrigger identity");
  const snapshot = await rawRequest(
    `/api/controlled-instances/${encodeURIComponent(instanceId)}/ai-sessions/${encodeURIComponent(sessionId)}/triggers`,
  );
  assert.ok(
    (snapshot?.data?.triggers || []).some((trigger) => trigger.sessionTriggerId === temporarySessionTriggerId),
    "temporary trigger must be visible in its target session",
  );
}

async function rawRequest(requestPath, init = {}) {
  const response = await fetch(`${baseUrl}${requestPath}`, {
    ...init,
    headers: {
      ...(init.headers || {}),
      authorization: `Bearer ${token}`,
      accept: "application/json",
    },
  });
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    throw new Error(`${init.method || "GET"} ${requestPath} returned non-JSON (${response.status})`);
  }
  if (!response.ok) throw new Error(`${init.method || "GET"} ${requestPath} failed (${response.status}): ${text.slice(0, 1000)}`);
  return body;
}

async function connectEvents() {
  const wsUrl = baseUrl.replace(/^http/, "ws") + "/api/events";
  socket = new WebSocket(wsUrl, { headers: { authorization: `Bearer ${token}` } });
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  socket.on("message", (data) => {
    try {
      const envelope = JSON.parse(data.toString());
      if (envelope && typeof envelope.type === "string") {
        eventLog.push(envelope);
        dispatchEvent(envelope);
      }
    } catch {
      // Keepalive or non-JSON frames do not carry trigger events.
    }
  });
  socket.send(JSON.stringify({ type: "subscribe", topics: ["*"] }));
  await sleep(500);
  check("websocket connected", true, wsUrl);
}

function waitForEvent(predicate, label, timeoutMs = 10_000) {
  const existing = eventLog.find(predicate);
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const index = eventWaiters.indexOf(waiter);
      if (index >= 0) eventWaiters.splice(index, 1);
      reject(new Error(`Timed out waiting for ${label}; saw ${eventLog.map((event) => event.type).join(", ")}`));
    }, timeoutMs);
    const waiter = {
      predicate,
      resolve(event) {
        clearTimeout(timer);
        resolve(event);
      },
    };
    eventWaiters.push(waiter);
  });
}

function dispatchEvent(event) {
  for (let index = eventWaiters.length - 1; index >= 0; index -= 1) {
    const waiter = eventWaiters[index];
    if (!waiter.predicate(event)) continue;
    eventWaiters.splice(index, 1);
    waiter.resolve(event);
  }
}

async function cleanup() {
  if (temporarySessionTriggerId) {
    try {
      const instanceId = resolvedInstanceId;
      const sessionId = resolvedSessionId;
      if (instanceId && sessionId) {
        await rawRequest(
          `/api/controlled-instances/${encodeURIComponent(instanceId)}/ai-sessions/${encodeURIComponent(sessionId)}/triggers/${encodeURIComponent(temporarySessionTriggerId)}`,
          { method: "DELETE" },
        );
      }
    } catch (error) {
      log(`cleanup temporary trigger failed: ${error.message}`);
    }
    temporarySessionTriggerId = undefined;
  }
  if (templateHash) {
    const instanceId = resolvedInstanceId;
    const sessionId = resolvedSessionId;
    if (instanceId && sessionId) {
      try {
        await rawRequest(
          `/api/controlled-instances/${encodeURIComponent(instanceId)}/ai-sessions/${encodeURIComponent(sessionId)}/triggers/${encodeURIComponent(templateHash)}`,
          { method: "DELETE" },
        );
      } catch {}
    }
    try {
      await rawRequest(`/api/triggers/${encodeURIComponent(templateHash)}`, { method: "DELETE" });
    } catch (error) {
      log(`cleanup template failed: ${error.message}`);
    }
    templateHash = undefined;
  }
}

function check(name, passed, detail = "") {
  checks.push({ name, passed, detail });
  if (!passed) throw new Error(`Check failed: ${name}`);
  log(`ok ${name}${detail ? ` (${detail})` : ""}`);
}

function printSummary() {
  console.log(JSON.stringify({ ok: true, tag, baseUrl, checks }, null, 2));
}

function log(message) {
  console.error(`[legacy-trigger] ${message}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
