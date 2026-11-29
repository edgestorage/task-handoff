import assert from "node:assert/strict";
import test from "node:test";
import type { ControlledInstanceHeartbeat } from "@task-handoff/protocol/control-plane";
import { gateHeartbeatAiSessions } from "../src/events.ts";

const heartbeat = {
  protocolVersion: "2026-10-02",
  health: "ok",
  aiSessions: {
    runningCount: 0,
    waitingCount: 0,
    staleCount: 0,
    sessions: [],
    updatedAt: "2026-11-29T07:20:13.000Z",
  },
  aiSessionsStreamId: "ais_instance_process",
  aiSessionsRevision: 4,
} as ControlledInstanceHeartbeat;

test("stale heartbeat AI Session snapshots are ignored in favor of the event projection", () => {
  const gated = gateHeartbeatAiSessions(heartbeat, { streamId: "ais_instance_process", revision: 5 });

  assert.equal("aiSessions" in gated, false);
  assert.equal("aiSessionsStreamId" in gated, false);
  assert.equal("aiSessionsRevision" in gated, false);
  assert.equal(gated.health, "ok");
});

test("heartbeat AI Session snapshots are accepted when they reach the event projection revision", () => {
  const gated = gateHeartbeatAiSessions(heartbeat, { streamId: "ais_instance_process", revision: 4 });

  assert.deepEqual(gated.aiSessions, heartbeat.aiSessions);
  assert.equal("aiSessionsStreamId" in gated, false);
  assert.equal("aiSessionsRevision" in gated, false);
});

test("a heartbeat from a new AI Session stream is accepted as reconciliation", () => {
  const gated = gateHeartbeatAiSessions(heartbeat, { streamId: "ais_previous_process", revision: 99 });

  assert.deepEqual(gated.aiSessions, heartbeat.aiSessions);
});
