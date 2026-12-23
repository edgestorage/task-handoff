import assert from "node:assert/strict";
import test from "node:test";
import { codexMenuLimits } from "../src/components/ai-session/codexMenuSubscription.ts";

test("the model menu shows remaining Codex quota, not other product limits", () => {
  assert.deepEqual(codexMenuLimits([
    { id: "other:primary", usedPercent: 30, windowDurationMinutes: 60 },
    { id: "codex:primary", usedPercent: 12, windowDurationMinutes: 300 },
    { id: "codex:secondary", usedPercent: 100, windowDurationMinutes: 10080 },
  ]), [{ minutes: 300, remaining: 88 }, { minutes: 10080, remaining: 0 }]);
});

test("missing usage stays hidden and unnamed windows preserve their actual durations", () => {
  assert.deepEqual(codexMenuLimits(), []);
  assert.deepEqual(codexMenuLimits([{ id: "other:primary", usedPercent: 30 }]), []);
  assert.deepEqual(codexMenuLimits([{ windowDurationMinutes: 30 }]), []);
  assert.deepEqual(codexMenuLimits([
    { usedPercent: 0, windowDurationMinutes: 45 },
    { usedPercent: 102, windowDurationMinutes: 120 },
  ]), [{ minutes: 45, remaining: 100 }, { minutes: 120, remaining: 0 }]);
});
