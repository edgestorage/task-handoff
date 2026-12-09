import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AiSessionHistoryStore } from "../src/ai-session-history-store.ts";

const item = {
  id: "history_search", agent: "codex", creationSource: "ai-session", providerSessionId: "provider_search",
  title: "Search", userPrompt: "Older prompt", lastMessage: "Older answer", cwd: "/workspace",
  lastActiveAt: "2026-12-09T00:00:00.000Z", archivedAt: "2026-12-09T00:00:00.000Z",
};

test("history search reads retained turns without repairing or rewriting them", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-history-search-"));
  const store = new AiSessionHistoryStore({ dataDir: root });
  store.upsert(item, [{ id: "turn_search", userPrompt: "Find the needle", status: "completed", updatedAt: "2026-12-09T00:00:00.000Z" }]);
  const detail = store.detail(item.id)!;
  const detailPath = fs.readdirSync(path.join(root, "ai-session-history", "details"))
    .map((file) => path.join(root, "ai-session-history", "details", file))[0]!;
  const before = fs.readFileSync(detailPath);
  assert.equal((await store.searchIndex(1024 * 1024))[0]?.id, item.id);
  const turns = await store.searchTurns(item, 1024 * 1024);
  assert.equal(turns[0]?.userPrompt, detail.turns[0]?.userPrompt);
  assert.deepEqual(fs.readFileSync(detailPath), before);
});

test("history search rejects an oversized detail instead of reading it", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-history-search-limit-"));
  const store = new AiSessionHistoryStore({ dataDir: root });
  store.upsert(item, [{ id: "turn_search", userPrompt: "Find the needle", status: "completed" }]);
  await assert.rejects(() => store.searchTurns(item, 10), /exceeds budget/u);
});
