import assert from "node:assert/strict";
import test from "node:test";
import { aiSessionHistorySearchIncomplete, matchAiSessionPreview } from "../src/ai-session-search.ts";

test("session preview prefers the recent reply and falls back to the summary", () => {
  assert.match(matchAiSessionPreview({ lastMessage: "Deploy is blocked by a token", summary: "Deploy summary" }, "TOKEN")!, /Deploy is blocked by a token/u);
  assert.equal(matchAiSessionPreview({ lastMessage: "No match", summary: "Release checklist" }, "release"), "Release checklist");
  assert.equal(matchAiSessionPreview({ lastMessage: "No match", summary: "Release checklist" }, "missing"), undefined);
});

test("session preview keeps Unicode boundaries and reports partial coverage", () => {
  const preview = matchAiSessionPreview({ lastMessage: `${"a".repeat(80)}😀 target ${"b".repeat(120)}`, summary: undefined }, "target");
  assert.ok(preview?.includes("😀 target"));
  assert.ok(!preview?.includes("�"));
  assert.equal(aiSessionHistorySearchIncomplete({ hits: [], coverage: { searched: 1, offline: 0, unsupported: 0, timedOut: 0, failed: 0, limited: false } }), false);
  assert.equal(aiSessionHistorySearchIncomplete({ hits: [], coverage: { searched: 1, offline: 1, unsupported: 0, timedOut: 0, failed: 0, limited: false } }), true);
});
