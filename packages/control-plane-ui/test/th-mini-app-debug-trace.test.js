import assert from "node:assert/strict";
import test from "node:test";
import {
  applyThMiniAppDebugTrace,
  TH_MINI_APP_DEBUG_TRACE_LIMIT,
} from "../src/apps/control-plane/instance-detail/thMiniAppDebugTrace.ts";

const startedAt = "2026-11-29T12:00:00.000Z";
const endedAt = "2026-11-29T12:00:00.125Z";

function start(requestId) {
  return {
    phase: "start",
    requestId,
    method: "workspace.read",
    at: startedAt,
    inputBytes: 42,
  };
}

function end(requestId, overrides = {}) {
  return {
    phase: "end",
    requestId,
    method: "workspace.read",
    at: endedAt,
    durationMs: 125,
    ok: true,
    inputBytes: 42,
    resultBytes: 96,
    hostCalls: [{
      at: startedAt,
      operation: "fs.readFile",
      capability: "workspace.read",
      outcome: "allowed",
    }],
    stderr: [{ at: endedAt, line: "backend diagnostic" }],
    hostCallsTruncated: false,
    stderrTruncated: false,
    ...overrides,
  };
}

test("backend trace projection keeps a running entry and applies its completion", () => {
  const running = applyThMiniAppDebugTrace([], start("req_1"));
  assert.deepEqual(running, [{
    requestId: "req_1",
    method: "workspace.read",
    startedAt,
    status: "running",
    inputBytes: 42,
    hostCalls: [],
    stderr: [],
    hostCallsTruncated: false,
    stderrTruncated: false,
  }]);

  const completed = applyThMiniAppDebugTrace(running, end("req_1", {
    ok: false,
    errorCode: "workspace_read_failed",
    errorStack: "Error: denied\n    at backend",
  }));
  assert.equal(completed.length, 1);
  assert.equal(completed[0].startedAt, startedAt);
  assert.equal(completed[0].status, "failed");
  assert.equal(completed[0].durationMs, 125);
  assert.equal(completed[0].resultBytes, 96);
  assert.equal(completed[0].errorCode, "workspace_read_failed");
  assert.match(completed[0].errorStack, /denied/);
  assert.deepEqual(completed[0].hostCalls, end("req_1").hostCalls);
  assert.deepEqual(completed[0].stderr, end("req_1").stderr);
});

test("backend trace projection remains bounded and accepts a missing start", () => {
  const completedWithoutStart = applyThMiniAppDebugTrace([], end("req_late"));
  assert.equal(completedWithoutStart[0].startedAt, endedAt);
  assert.equal(completedWithoutStart[0].status, "succeeded");

  let traces = [];
  for (let index = 0; index <= TH_MINI_APP_DEBUG_TRACE_LIMIT; index += 1) {
    traces = applyThMiniAppDebugTrace(traces, start(`req_${index}`));
  }
  assert.equal(traces.length, TH_MINI_APP_DEBUG_TRACE_LIMIT);
  assert.equal(traces[0].requestId, `req_${TH_MINI_APP_DEBUG_TRACE_LIMIT}`);
  assert.equal(traces.some((trace) => trace.requestId === "req_0"), false);
});
