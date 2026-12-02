import assert from "node:assert/strict";
import test from "node:test";
import {
  mentionCandidateIndex,
  mentionCandidateKey,
  mentionMessageForBindings,
  mentionTokenAt,
  reconcileMentionBindings,
  referencesForBindings,
  replaceMentionToken,
  sortMentionCandidates,
} from "../src/components/ai-session/mentions.ts";

const docs = { kind: "skill", name: "Docs", path: "/workspace/docs/SKILL.md" };
const plugin = { kind: "plugin", name: "Docs", path: "plugin://docs" };

test("mentionTokenAt recognizes a token at the cursor and rejects embedded triggers", () => {
  assert.deepEqual(mentionTokenAt("ask @doc later", 8, "@"), { start: 4, end: 8, query: "doc" });
  assert.deepEqual(mentionTokenAt("ask @docs", 7, "@"), { start: 4, end: 9, query: "do" });
  assert.equal(mentionTokenAt("mail@example.com", 8, "@"), undefined);
  assert.equal(mentionTokenAt("@docs", 0, "@"), undefined);
});

test("candidate replacement binds supported references and falls back to plain paths", () => {
  const structured = replaceMentionToken({ value: "ask @do", cursor: 7, trigger: "@", candidate: docs, bindings: [] });
  assert.equal(structured.value, "ask @Docs ");
  assert.equal(structured.bindings.length, 1);
  assert.deepEqual(referencesForBindings(structured.value, structured.bindings), [docs]);

  const file = replaceMentionToken({
    value: "ask @Docs open @sr now",
    cursor: 18,
    trigger: "@",
    candidate: { kind: "file", name: "server.ts", path: "src/server.ts" },
    bindings: structured.bindings,
    bindReference: true,
  });
  assert.equal(file.value, "ask @Docs open @server.ts now");
  assert.deepEqual(referencesForBindings(file.value, file.bindings), [
    docs,
    { kind: "file", name: "server.ts", path: "src/server.ts" },
  ]);

  const legacyFile = replaceMentionToken({
    value: "open @sr now",
    cursor: 8,
    trigger: "@",
    candidate: { kind: "file", name: "server.ts", path: "src/server.ts" },
    bindings: [],
    bindReference: false,
  });
  assert.equal(legacyFile.value, "open src/server.ts now");
  assert.deepEqual(legacyFile.bindings, []);
});

test("stale offsets are discarded without rebinding an identical plain-text token", () => {
  const binding = { id: "one", token: "@Docs", start: 4, end: 9, reference: docs };
  assert.deepEqual(reconcileMentionBindings("prefix ask @Docs", [binding]), []);
  assert.deepEqual(reconcileMentionBindings("ask @Docs", [binding]), [binding]);
  assert.deepEqual(reconcileMentionBindings("ask Docs", [binding]), []);
});

test("same display names retain distinct canonical references", () => {
  const bindings = [
    { id: "one", token: "@Docs", start: 0, end: 5, reference: docs },
    { id: "two", token: "@Docs", start: 6, end: 11, reference: plugin },
  ];
  assert.deepEqual(referencesForBindings("@Docs @Docs", bindings), [docs, plugin]);
});

test("sending accounts for trimmed text and preserves only selected occurrences", () => {
  const result = mentionMessageForBindings("\n \u{1F600} @Docs @Docs @Docs  ", [
    { id: "one", token: "@Docs", start: 5, end: 10, reference: docs },
    { id: "two", token: "@Docs", start: 17, end: 22, reference: docs },
  ]);
  assert.deepEqual(result, {
    message: "\u{1F600} @Docs @Docs @Docs",
    mentions: [{ start: 3, end: 8, reference: docs }, { start: 15, end: 20, reference: docs }],
    references: [docs],
  });
});

test("candidate ordering follows the popup category order", () => {
  const candidates = [
    { kind: "app", name: "App", path: "app://app" },
    { kind: "file", name: "index.ts", path: "src/index.ts" },
    { kind: "skill", name: "Skill", path: "/workspace/skill/SKILL.md" },
    { kind: "plugin", name: "Plugin", path: "plugin://plugin" },
  ];
  assert.deepEqual(sortMentionCandidates(candidates, "").map((item) => item.kind), ["plugin", "skill", "file", "app"]);
});

test("active mention selection follows candidate identity when filtering reorders the list", () => {
  const candidates = sortMentionCandidates([
    { kind: "app", name: "App", path: "app://app" },
    { kind: "file", name: "index.ts", path: "src/index.ts" },
    { kind: "skill", name: "Docs", path: "/workspace/docs/SKILL.md" },
    { kind: "plugin", name: "Docs", path: "plugin://docs" },
  ], "");
  const selected = candidates[1];
  const activeKey = mentionCandidateKey(selected);
  assert.equal(mentionCandidateIndex(candidates, activeKey), 1);

  const filtered = sortMentionCandidates(candidates, "docs");
  assert.equal(filtered[mentionCandidateIndex(filtered, activeKey)], selected);
  assert.equal(mentionCandidateIndex(filtered, "missing\u0000candidate"), 0);
});
