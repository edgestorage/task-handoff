import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AiSessionHistoryStore } from "@task-handoff/ai-session-runtime";
import { searchInstanceAiSessionHistory } from "../src/web/ai-session-history-search.ts";

test("instance history search returns retained snippets and excludes hidden sessions", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-instance-search-"));
  const history = new AiSessionHistoryStore({ dataDir: root });
  const item = {
    id: "archived_search", agent: "codex", creationSource: "ai-session", providerSessionId: "provider_archived",
    title: "Archived release", userPrompt: "Old", lastMessage: "Old answer", cwd: "/workspace",
    lastActiveAt: "2026-12-08T00:00:00.000Z", archivedAt: "2026-12-08T00:00:00.000Z",
  };
  history.upsert(item, [{ id: "turn_archived", userPrompt: "Needle in archived turn", status: "completed", updatedAt: "2026-12-08T00:00:00.000Z" }]);
  const active = [
    { id: "active_search", agent: "codex", title: "Active release", updatedAt: "2026-12-09T00:00:00.000Z", turns: [
      { id: "turn_active", lastMessage: "Needle in active reply", status: "completed", startedAt: "2026-12-09T00:01:00.000Z" },
      { id: "turn_without_time", lastMessage: "Needle without turn time", status: "completed" },
    ] },
    { id: "side_chat", agent: "codex", lineage: { kind: "side-chat" }, title: "Hidden", updatedAt: "2026-12-09T00:00:00.000Z", turns: [{ id: "turn_side", userPrompt: "Needle hidden", status: "completed" }] },
  ] as never[];
  const result = await searchInstanceAiSessionHistory("needle", active, history, new Set(["active_search"]), () => true);
  assert.deepEqual(new Set(result.hits.map((hit) => hit.turnId)), new Set(["turn_archived", "turn_active", "turn_without_time"]));
  assert.equal(result.hits.find((hit) => hit.turnId === "turn_without_time")?.updatedAt, "2026-12-09T00:00:00.000Z");
  assert.ok(result.hits.every((hit) => !hit.snippet.includes("hidden")));
  assert.equal(result.limited, false);
});
