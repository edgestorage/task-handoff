import assert from "node:assert/strict";
import test from "node:test";

import { activityCandidate, compareActivityCandidates, type ActivitySession } from "../src/node-notifications.ts";

const at = (minute: number) => `2026-09-09T00:${String(minute).padStart(2, "0")}:00.000Z`;

const session = (id: string, options: Partial<ActivitySession> = {}): ActivitySession => ({
  id,
  status: "running",
  updatedAt: at(0),
  ...options,
});

test("running activity candidates sort by the latest user message instead of the latest update", () => {
  const staleUser = session("stale-user", {
    lastMessage: "recent assistant output",
    updatedAt: at(9),
    lastUserMessageAt: at(1),
  });
  const recentUser = session("recent-user", {
    lastMessage: "older assistant output",
    updatedAt: at(2),
    lastUserMessageAt: at(8),
  });
  const candidates = [staleUser, recentUser]
    .map((entry) => activityCandidate("instance", entry))
    .sort(compareActivityCandidates);
  assert.deepEqual(candidates.map(({ session: item }) => item.id), ["recent-user", "stale-user"]);
});

test("activity user message time falls back to turn and session prompt timestamps", () => {
  const fromTurns = session("from-turns", {
    turns: [
      { id: "first", userPrompt: "first request", startedAt: at(1), updatedAt: at(9) },
      { id: "second", userPrompt: "second request", startedAt: at(6), updatedAt: at(7) },
      { id: "empty", userPrompt: "   ", startedAt: at(8) },
    ],
  });
  const fromPrompt = session("from-prompt", { userPrompt: "prompt", startedAt: at(5) });
  const candidates = [fromPrompt, fromTurns]
    .map((entry) => activityCandidate("instance", entry))
    .sort(compareActivityCandidates);
  assert.deepEqual(candidates.map(({ session: item }) => item.id), ["from-turns", "from-prompt"]);
  assert.equal(candidates[0]?.userMessageAt, Date.parse(at(6)));
  assert.equal(candidates[1]?.userMessageAt, Date.parse(at(5)));
});

test("activity candidates without user message time keep recency ordering as fallback", () => {
  const older = session("older", { updatedAt: at(1), lastMessage: "older" });
  const newer = session("newer", { updatedAt: at(3), lastMessage: "newer" });
  const candidates = [older, newer]
    .map((entry) => activityCandidate("instance", entry))
    .sort(compareActivityCandidates);
  assert.deepEqual(candidates.map(({ session: item }) => item.id), ["newer", "older"]);
});
