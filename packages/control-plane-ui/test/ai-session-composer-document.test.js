import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { closeHistory, history, undo } from "@tiptap/pm/history";
import { composerDraft, composerFragment, composerPosition } from "../src/components/ai-session/composerDocument.ts";
import { referencesForBindings } from "../src/components/ai-session/mentions.ts";

const schema = new Schema({ nodes: {
  doc: { content: "paragraph" },
  paragraph: { content: "inline*" },
  text: { group: "inline" },
  hardBreak: { group: "inline", inline: true },
  aiSessionMention: { group: "inline", inline: true, atom: true, attrs: { id: {}, token: {}, reference: {} } },
} });

const reference = { kind: "file", name: "README.md", path: "docs/README.md" };
const binding = { id: "selected", token: "@README.md", start: 4, end: 14, reference };
const value = "See @README.md\nThen @README.md";
const doc = schema.node("doc", null, [schema.node("paragraph", null, composerFragment(schema, value, [binding]))]);

test("the composer projects authoritative positions from mention nodes", () => {
  const state = EditorState.create({ doc, plugins: [history()] });
  assert.deepEqual(composerDraft(doc, composerPosition(doc, 14)), { value, bindings: [binding], cursor: 14 });
  assert.equal(composerPosition(doc, 5), undefined);
  const shifted = state.apply(state.tr.insertText("\u{1F600}", 1));
  const shiftedBinding = { ...binding, start: 6, end: 16 };
  assert.deepEqual(composerDraft(shifted.doc).bindings, [shiftedBinding]);
  const deleted = shifted.apply(closeHistory(shifted.tr.delete(composerPosition(shifted.doc, 6), composerPosition(shifted.doc, 16))));
  const remaining = composerDraft(deleted.doc);
  assert.equal(remaining.value, "\u{1F600}See \nThen @README.md");
  assert.deepEqual(referencesForBindings(remaining.value, remaining.bindings), []);
  assert.equal(undo(deleted, (transaction) => {
    assert.deepEqual(composerDraft(deleted.apply(transaction).doc).bindings, [shiftedBinding]);
  }), true);
});

test("plain paste never creates mention nodes and keeps line breaks", () => {
  const pasted = composerFragment(schema, "@README.md\r\n@README.md");
  const state = EditorState.create({ doc });
  const shifted = state.apply(state.tr.replaceWith(1, 1, pasted));
  const next = composerDraft(shifted.doc);
  assert.equal(next.value, "@README.md\n@README.md" + value);
  assert.deepEqual(next.bindings, [{ ...binding, start: 25, end: 35 }]);
});
