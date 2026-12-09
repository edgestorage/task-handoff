const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createDoubleShiftGesture } = require("../../../shared/workbench-search-gesture.mjs");

function scenario() {
  const gesture = createDoubleShiftGesture();
  function input(type, now, overrides = {}) {
    return gesture.input({ type, key: "Shift", code: "ShiftLeft", now, ...overrides });
  }
  const tap = (time, overrides) => {
    assert.equal(input("down", time, overrides), false);
    return input("up", time + 30, overrides);
  };
  return { gesture, input, tap };
}

test("activates on a second release and accepts either physical Shift key", () => {
  const { tap } = scenario();
  assert.equal(tap(0), false);
  assert.equal(tap(130, { code: "ShiftRight" }), true);
  assert.equal(tap(250), false);
});

test("long holds, overlapping Shift keys, repeats and expired taps do not activate", () => {
  const { input, tap } = scenario();
  assert.equal(tap(0), false);
  assert.equal(tap(430), false);
  input("down", 500);
  input("down", 520, { code: "ShiftRight" });
  input("up", 540);
  assert.equal(input("up", 550, { code: "ShiftRight" }), false);
  input("down", 570);
  input("down", 590, { repeat: true });
  assert.equal(input("up", 605), false);
  input("down", 630);
  assert.equal(input("up", 1030), false);
  assert.equal(tap(1060), false);
});

test("typing, composition and focus resets break the gesture", () => {
  const { gesture, input, tap } = scenario();
  assert.equal(tap(0), false);
  input("down", 50, { key: "A", code: "KeyA" });
  assert.equal(tap(80), false);
  assert.equal(tap(130, { blocked: true }), false);
  assert.equal(tap(190), false);
  gesture.reset();
  assert.equal(tap(250), false);
});
