import assert from "node:assert/strict";
import test from "node:test";
import {
  TH_MINI_APP_DEBUG_MAX_HOST_CALLS,
  TH_MINI_APP_DEBUG_MAX_STDERR_LINE_CHARS,
  TH_MINI_APP_DEBUG_MAX_STDERR_LINES,
  ThMiniAppDebugTraceCollector,
} from "../src/debug-trace.ts";

const timestamp = "2026-11-29T00:00:00.000Z";

function hostCall(index: number) {
  return {
    type: "th-mini-app.host-call" as const,
    appId: "th_mini_app_one",
    revision: 1,
    requestId: "request_one",
    method: "workspace.read",
    capability: "workspace.read" as const,
    operation: "fs.readFile",
    outcome: "allowed" as const,
    at: timestamp,
  };
}

test("debug trace keeps only bounded metadata and stderr lines", () => {
  const collector = new ThMiniAppDebugTraceCollector();
  for (let index = 0; index < TH_MINI_APP_DEBUG_MAX_HOST_CALLS + 1; index += 1) collector.record(hostCall(index));
  collector.stderr(`\u0000${"x".repeat(TH_MINI_APP_DEBUG_MAX_STDERR_LINE_CHARS + 10)}\u0007`);
  for (let index = 1; index < TH_MINI_APP_DEBUG_MAX_STDERR_LINES + 2; index += 1) collector.stderr(`line ${index}`);

  const trace = collector.snapshot();
  assert.equal(trace.hostCalls.length, TH_MINI_APP_DEBUG_MAX_HOST_CALLS);
  assert.equal(trace.hostCallsTruncated, true);
  assert.equal(trace.stderr.length, TH_MINI_APP_DEBUG_MAX_STDERR_LINES);
  assert.equal(trace.stderrTruncated, true);
  assert.equal(trace.stderr[0]?.line.length, TH_MINI_APP_DEBUG_MAX_STDERR_LINE_CHARS);
  assert.equal(trace.stderr[0]?.line.includes("\u0000"), false);
  assert.equal(trace.stderr[0]?.line.includes("\u0007"), false);
  assert.equal(JSON.stringify(trace).includes("workspace-secret"), false);
});
