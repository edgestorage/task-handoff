import assert from "node:assert/strict";
import test from "node:test";
import { stickyGroupKeyAt } from "../src/apps/control-plane/story/useStickyGroupHeaders.ts";

const groups = [
  { key: "a", top: 0, bottom: 100, headerHeight: 40 },
  { key: "b", top: 102, bottom: 240, headerHeight: 40 },
  { key: "c", top: 240, bottom: 300, headerHeight: 60 },
  { key: "d", top: 302, bottom: 420, headerHeight: 40 },
];

test("sticky group lookup only returns the group crossing the viewport top", () => {
  assert.equal(stickyGroupKeyAt(groups, 0), "");
  assert.equal(stickyGroupKeyAt(groups, 1), "a");
  assert.equal(stickyGroupKeyAt(groups, 99), "a");
  assert.equal(stickyGroupKeyAt(groups, 100), "");
  assert.equal(stickyGroupKeyAt(groups, 101), "");
  assert.equal(stickyGroupKeyAt(groups, 103), "b");
  assert.equal(stickyGroupKeyAt(groups, 239), "b");
  assert.equal(stickyGroupKeyAt(groups, 241), "");
  assert.equal(stickyGroupKeyAt(groups, 303), "d");
});

test("sticky group lookup skips collapsed groups", () => {
  assert.equal(stickyGroupKeyAt(groups, 260), "");
  assert.equal(stickyGroupKeyAt([{ key: "collapsed", top: 0, bottom: 40, headerHeight: 40 }], 10), "");
});
