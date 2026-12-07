import assert from "node:assert/strict";
import test from "node:test";

import {
  aiSessionGoalElapsedSeconds,
  updateAiSessionGoalClockAnchor,
} from "../src/ai-session-state.ts";

const goal = {
  objective: "Ship the goal timer",
  status: "active" as const,
  timeUsedSeconds: 10,
};

test("active goal time advances locally from the latest snapshot", () => {
  const anchor = updateAiSessionGoalClockAnchor(undefined, goal, 1_000);

  assert.equal(aiSessionGoalElapsedSeconds(goal, anchor, 1_000), 10);
  assert.equal(aiSessionGoalElapsedSeconds(goal, anchor, 6_999), 15);
  assert.equal(aiSessionGoalElapsedSeconds(goal, anchor, 7_000), 16);
});

test("unchanged periodic snapshots do not rewind the local timer", () => {
  const anchor = updateAiSessionGoalClockAnchor(undefined, goal, 1_000);
  const refreshed = updateAiSessionGoalClockAnchor(anchor, { ...goal }, 5_000);

  assert.equal(refreshed, anchor);
  assert.equal(aiSessionGoalElapsedSeconds(goal, refreshed, 8_000), 17);
});

test("authoritative usage advances and goal replacement re-anchor the clock", () => {
  const anchor = updateAiSessionGoalClockAnchor(undefined, goal, 1_000);
  const advanced = updateAiSessionGoalClockAnchor(anchor, { ...goal, timeUsedSeconds: 12 }, 5_000);
  assert.deepEqual(advanced, { seconds: 12, observedAt: 5_000, objective: goal.objective, status: goal.status });
  assert.equal(aiSessionGoalElapsedSeconds({ ...goal, timeUsedSeconds: 12 }, advanced, 8_000), 15);

  const replaced = updateAiSessionGoalClockAnchor(advanced, { ...goal, objective: "New goal", timeUsedSeconds: 0 }, 9_000);
  assert.deepEqual(replaced, { seconds: 0, observedAt: 9_000, objective: "New goal", status: goal.status });
  assert.equal(aiSessionGoalElapsedSeconds({ ...goal, objective: "New goal", timeUsedSeconds: 0 }, replaced, 10_500), 1);
});

test("inactive goals keep the authoritative snapshot time", () => {
  const paused = { ...goal, status: "paused" as const, timeUsedSeconds: 42 };
  const anchor = updateAiSessionGoalClockAnchor(undefined, paused, 1_000);

  assert.equal(aiSessionGoalElapsedSeconds(paused, anchor, 60_000), 42);
});

test("resuming a goal starts a fresh local interval from the snapshot", () => {
  const paused = { ...goal, status: "paused" as const, timeUsedSeconds: 42 };
  const pausedAnchor = updateAiSessionGoalClockAnchor(undefined, paused, 1_000);
  const resumed = updateAiSessionGoalClockAnchor(pausedAnchor, { ...goal, timeUsedSeconds: 42 }, 10_000);

  assert.equal(aiSessionGoalElapsedSeconds({ ...goal, timeUsedSeconds: 42 }, resumed, 13_500), 45);
});
