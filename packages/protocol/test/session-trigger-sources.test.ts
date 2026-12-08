import assert from "node:assert/strict";
import test from "node:test";
import { ScriptTriggerSourceSchema } from "../src/triggers.ts";

test("script trigger timeout has no fixed 24 hour cap", () => {
  const timeoutMs = 90 * 24 * 60 * 60 * 1_000;
  const source = ScriptTriggerSourceSchema.parse({ type: "script", path: "monitor.sh", timeoutMs });
  assert.equal(source.timeoutMs, timeoutMs);
  assert.equal(ScriptTriggerSourceSchema.safeParse({ type: "script", path: "monitor.sh", timeoutMs: 999 }).success, false);
});
