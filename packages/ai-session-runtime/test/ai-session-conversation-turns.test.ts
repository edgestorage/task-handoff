import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { aiSessionConversationTurns, aiSessionTurnBodyRevision, createAiSessionRegistry } from "../src/ai-session-registry.ts";
import { aiSessionHistoryTurns } from "../src/ai-session-history-lifecycle.ts";

test("a goal continuation advances the conversation index before the first reply", (context) => {
  const dir = mkdtempSync(join(tmpdir(), "goal-continuation-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const registry = createAiSessionRegistry({ dir });
  const { id } = registry.start({
    agent: "codex", providerSessionId: "thread", status: "idle",
    turns: [
      { id: "empty", status: "completed", revision: 1 },
      { id: "previous", status: "completed", revision: 1, userPrompt: "start", lastMessage: "done" },
    ],
  });
  registry.applyRealtimeEvent(id, {
    kind: "goal", goal: { objective: "finish", status: "active", tokenBudget: null, tokensUsed: 1, timeUsedSeconds: 1 },
  });
  const before = registry.authoritySummary(id)!;
  assert.equal(before.turnCount, 1);
  const identity = { activeTurnId: "next", providerTurnId: "provider-next", source: "realtime" } as const;
  registry.applyRealtimeEvent(id, { kind: "turn-started", ...identity });
  const started = registry.authoritySummary(id)!;
  const current = registry.get(id)!;
  const turns = aiSessionConversationTurns(current);
  assert.deepEqual(turns.map((turn) => turn.id), ["previous", "next"]);
  assert.deepEqual(aiSessionConversationTurns({ ...current, activeTurnId: "provider-next" }), turns);
  assert.notEqual(started.turnsRevision, before.turnsRevision);
  assert.equal(started.turnCount, 2);
  assert.equal(turns[1].userPrompt, undefined);
  assert.deepEqual(started.latestTurnRef, { id: "next", bodyRevision: aiSessionTurnBodyRevision(turns[1]) });
  registry.applyRealtimeEvent(id, { kind: "assistant-message", ...identity, text: "reply" });
  const replied = registry.authoritySummary(id)!;
  assert.equal(replied.turnCount, 2);
  assert.notEqual(replied.latestTurnRef?.bodyRevision, started.latestTurnRef?.bodyRevision);
  const reconnected = registry.applyAdapterSnapshot({
    agent: "codex", providerSessionId: "thread", source: "adapter-snapshot", replaceActivity: true,
    status: "running", phase: "responding", activeTurnId: "provider-next", userPrompt: "start",
    turns: [{ id: "provider-next", status: "running", revision: 0, lastMessage: "reply" }],
  })!;
  assert.equal(reconnected.turns?.at(-1)?.userPrompt, undefined);
  assert.equal(reconnected.turns?.at(-1)?.goalTriggerObjective, "finish");
  const beforePause = registry.authoritySummary(id)!;
  registry.applyRealtimeEvent(id, { kind: "goal", goal: { ...current.goal!, status: "paused" } });
  assert.equal(registry.authoritySummary(id)?.turnsRevision, beforePause.turnsRevision);
  registry.applyRealtimeEvent(id, { kind: "turn-completed", ...identity, activeTurnId: identity.providerTurnId, text: "reply" });
  registry.applyRealtimeEvent(id, { kind: "goal", goal: null });
  const restored = createAiSessionRegistry({ dir }).get(id)!;
  assert.equal(restored.activeTurnId, undefined);
  assert.equal(restored.goal, undefined);
  assert.equal(aiSessionHistoryTurns(restored).at(-1)?.goalTriggerObjective, "finish");
  assert.deepEqual(aiSessionConversationTurns(restored).map((turn) => turn.goalTriggerObjective), [undefined, "finish"]);
});

test("only new empty turns inherit a goal and a late user message supersedes it", (context) => {
  const dir = mkdtempSync(join(tmpdir(), "goal-origin-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const registry = createAiSessionRegistry({ dir });
  const { id } = registry.start({ agent: "codex", providerSessionId: "thread", status: "idle" });
  const goal = { objective: "original", status: "active", tokenBudget: null, tokensUsed: 0, timeUsedSeconds: 0 } as const;
  const start = { kind: "turn-started", activeTurnId: "auto", source: "realtime" } as const;
  registry.applyRealtimeEvent(id, { kind: "goal", goal });
  registry.applyRealtimeEvent(id, start);
  registry.applyRealtimeEvent(id, { kind: "goal", goal: { ...goal, objective: "changed" } });
  registry.applyRealtimeEvent(id, start);
  registry.applyRealtimeEvent(id, { kind: "turn-completed", activeTurnId: "auto" });
  registry.applyRealtimeEvent(id, { ...start, activeTurnId: "manual" });
  registry.applyRealtimeEvent(id, { kind: "user-message", activeTurnId: "manual", userPrompt: "manual" });
  registry.applyRealtimeEvent(id, { kind: "goal", goal: { ...goal, status: "paused" } });
  registry.applyRealtimeEvent(id, { ...start, activeTurnId: "other" });
  assert.deepEqual(aiSessionConversationTurns(registry.get(id)!).map((turn) => [turn.id, turn.goalTriggerObjective]), [
    ["auto", "original"], ["manual", undefined], ["other", undefined],
  ]);
});
