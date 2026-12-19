import assert from "node:assert/strict";
import test from "node:test";
import { composerInputOverflowsSingleRow, fitComposerInputHeight } from "../src/components/ai-session/composerInputLayout.ts";

class FakeComposerInput {
  constructor({ scrollHeight, clientHeight, scrollTop = 0 }) {
    this.scrollHeight = scrollHeight;
    this.clientHeight = clientHeight;
    this.scrollTop = scrollTop;
    const style = { height: "", overflowY: "" };
    Object.defineProperty(style, "height", {
      set: (value) => {
        style._height = value;
        this.clientHeight = value === "auto" ? this.scrollHeight : Number.parseFloat(value);
      },
      get: () => style._height,
    });
    this.style = style;
  }
}

test("composer auto-height preserves a scrolled editor position", () => {
  const input = new FakeComposerInput({ scrollHeight: 300, clientHeight: 100, scrollTop: 70 });
  fitComposerInputHeight(input, 120);
  assert.equal(input.clientHeight, 120);
  assert.equal(input.scrollTop, 70);
  assert.equal(input.style.overflowY, "auto");
});

test("composer auto-height follows the bottom when the editor was already pinned there", () => {
  const input = new FakeComposerInput({ scrollHeight: 300, clientHeight: 100, scrollTop: 200 });
  fitComposerInputHeight(input, 120);
  assert.equal(input.clientHeight, 120);
  assert.equal(input.scrollTop, 180);
});

test("composer auto-height starts following the bottom when content first overflows", () => {
  const input = new FakeComposerInput({ scrollHeight: 300, clientHeight: 300 });
  fitComposerInputHeight(input, 120);
  assert.equal(input.clientHeight, 120);
  assert.equal(input.scrollTop, 180);
});

test("composer auto-height clamps a previous position after content shrinks", () => {
  const input = new FakeComposerInput({ scrollHeight: 300, clientHeight: 100, scrollTop: 120 });
  input.scrollHeight = 150;
  fitComposerInputHeight(input, 120);
  assert.equal(input.clientHeight, 120);
  assert.equal(input.scrollTop, 30);
});

test("compact composer detects content that wraps past one row", () => {
  assert.equal(composerInputOverflowsSingleRow({ scrollHeight: 20, clientHeight: 20 }, 20.3), false);
  assert.equal(composerInputOverflowsSingleRow({ scrollHeight: 21, clientHeight: 20 }, 20.3), false);
  assert.equal(composerInputOverflowsSingleRow({ scrollHeight: 41, clientHeight: 20 }, 20.3), true);
  assert.equal(composerInputOverflowsSingleRow({ scrollHeight: 0, clientHeight: 0 }, 20.3), false);
});
