import assert from "node:assert/strict";
import test from "node:test";

import { sanitizeStoredControlledInstance } from "../src/control-plane.ts";
import { triggerTemplateSourceAvailable, type TriggerCapabilities } from "../src/triggers.ts";

const now = "2026-08-27T00:00:00.000Z";

function deployment(sessionId: string, enabled: boolean) {
  return {
    configHash: "trg_presence_fixture_0001",
    deploymentId: `deployment_${sessionId}`,
    instanceId: "inst_presence",
    origin: "control-plane",
    enabled,
    target: { type: "ai-session", aiSessionId: sessionId },
    createdAt: now,
    updatedAt: now,
  };
}

function storedInstance(deployments: unknown[], activeSessionTriggerSessionIds?: unknown, revision?: unknown) {
  return sanitizeStoredControlledInstance({
    id: "inst_presence",
    triggers: {
      ...(revision === undefined ? {} : { revision }),
      enabledCount: 1,
      runningCount: 0,
      errorCount: 0,
      configs: [{
        configHash: "trg_presence_fixture_0001",
        config: {
          configHash: "trg_presence_fixture_0001",
          name: "Presence",
          source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
          action: { promptTemplate: "Continue" },
          policy: { maxConcurrentRuns: 1, whenBusy: "skip" },
          createdAt: now,
          updatedAt: now,
        },
        deployments,
        runtime: [],
      }],
      recentRuns: [],
      ...(activeSessionTriggerSessionIds === undefined ? {} : { activeSessionTriggerSessionIds }),
    },
  }) as { triggers?: { activeSessionTriggerSessionIds?: string[]; revision?: number } };
}

test("stored instance trigger presence derives from enabled deployments for legacy snapshots", () => {
  const sanitized = storedInstance([
    deployment("session-a", true),
    deployment("session-b", false),
    deployment("session-a", true),
  ]);
  assert.deepEqual(sanitized.triggers?.activeSessionTriggerSessionIds, ["session-a"]);
});

test("stored instance trigger presence preserves and normalizes the explicit projection", () => {
  const sanitized = storedInstance(
    [deployment("session-b", true)],
    ["session-b", "session-a", "session-a", "", 42],
  );
  assert.deepEqual(sanitized.triggers?.activeSessionTriggerSessionIds, ["session-a", "session-b"]);
});

test("stored instance trigger presence preserves revision and defaults legacy snapshots to zero", () => {
  const current = storedInstance([], ["session-a"], 7);
  assert.equal(current.triggers?.revision, 7);

  const legacy = storedInstance([]);
  assert.equal(legacy.triggers?.revision, 0);

  const invalid = storedInstance([], ["session-a"], -1);
  assert.equal(invalid.triggers?.revision, 0);
});

test("template source availability follows the shared capability contract", () => {
  const capabilities: TriggerCapabilities = {
    templates: true,
    sessionTriggers: true,
    maxRuns: false,
    expiry: false,
    sourceSession: true,
    messageEvents: false,
    script: false,
    scriptRuntime: false,
    templatePropagation: false,
    crossInstance: false,
    revisionedEvents: false,
    memberCatalog: false,
    sessionPresence: false,
  };
  assert.equal(triggerTemplateSourceAvailable(capabilities, {
    type: "schedule",
    scheduleKind: "interval",
    intervalMs: 60_000,
  }), true);
  assert.equal(triggerTemplateSourceAvailable(capabilities, {
    type: "ai-session",
    statuses: ["idle"],
  }), true);
  assert.equal(triggerTemplateSourceAvailable(capabilities, {
    type: "ai-session",
    events: ["message"],
  }), false);
  assert.equal(triggerTemplateSourceAvailable(capabilities, {
    type: "script",
    path: "scripts/check.sh",
    args: [],
  }), false);
  assert.equal(triggerTemplateSourceAvailable({ ...capabilities, sessionTriggers: false }, {
    type: "schedule",
    scheduleKind: "interval",
    intervalMs: 60_000,
  }), false);
});
