const assert = require("node:assert/strict");
const test = require("node:test");
const {
  changeDesktopZoom,
  DESKTOP_ZOOM_MAX_LEVEL,
  DESKTOP_ZOOM_MAX_PERCENT,
  DESKTOP_ZOOM_MIN_LEVEL,
  DESKTOP_ZOOM_MIN_PERCENT,
  DESKTOP_ZOOM_STEP,
  getDesktopZoomState,
} = require("../src/desktop-zoom.cjs");

function fakeContents(factor = 1) {
  return {
    factor,
    getZoomFactor() {
      return this.factor;
    },
    setZoomFactor(next) {
      this.factor = next;
    },
  };
}

test("desktop zoom actions move in five percent steps", () => {
  const contents = fakeContents();
  const zoomed = changeDesktopZoom(contents, "in");
  assert.equal(zoomed.factor, 1.05);
  assert.equal(zoomed.factorStep, 0.05);
  assert.equal(zoomed.level, 5);
  assert.equal(zoomed.step, DESKTOP_ZOOM_STEP);
  assert.equal(zoomed.canZoomIn, true);
  assert.equal(zoomed.canZoomOut, true);
  assert.equal(contents.factor, 1.05);
  assert.equal(changeDesktopZoom(contents, "out").factor, 1);
  const reset = changeDesktopZoom(contents, "reset");
  assert.equal(reset.factor, 1);
  assert.equal(reset.level, 0);
  assert.equal(contents.factor, 1);
  assert.equal(getDesktopZoomState(contents).factor, 1);
});

test("desktop zoom snaps absolute levels to five percent detents", () => {
  const contents = fakeContents();
  assert.equal(changeDesktopZoom(contents, { type: "set", level: 17 }).level, 15);
  assert.equal(contents.factor, 1.15);
  assert.equal(changeDesktopZoom(contents, { type: "set", level: -12 }).level, -10);
  assert.equal(contents.factor, 0.9);
});

test("desktop zoom normalizes existing off-grid zoom factors", () => {
  const contents = fakeContents(1.2239);
  const changes = [];
  const onNormalized = (target, next) => changes.push([target.getZoomFactor(), next.factor]);
  const state = getDesktopZoomState(contents, onNormalized);
  assert.equal(state.level, 20);
  assert.equal(state.factor, 1.2);
  assert.equal(contents.factor, 1.2);
  getDesktopZoomState(contents, onNormalized);
  assert.deepEqual(changes, [[1.2, 1.2]]);
});

test("desktop zoom actions stop at the configured percent limits", () => {
  const maxed = fakeContents(DESKTOP_ZOOM_MAX_PERCENT / 100);
  const maxedState = getDesktopZoomState(maxed);
  assert.equal(maxedState.level, DESKTOP_ZOOM_MAX_LEVEL);
  assert.equal(maxedState.factor, DESKTOP_ZOOM_MAX_PERCENT / 100);
  assert.equal(maxedState.canZoomIn, false);
  assert.equal(maxedState.canZoomOut, true);
  changeDesktopZoom(maxed, "in");
  assert.equal(maxed.factor, DESKTOP_ZOOM_MAX_PERCENT / 100);

  const minned = fakeContents(DESKTOP_ZOOM_MIN_PERCENT / 100);
  const minnedState = getDesktopZoomState(minned);
  assert.equal(minnedState.level, DESKTOP_ZOOM_MIN_LEVEL);
  assert.equal(minnedState.factor, DESKTOP_ZOOM_MIN_PERCENT / 100);
  assert.equal(minnedState.canZoomIn, true);
  assert.equal(minnedState.canZoomOut, false);
  changeDesktopZoom(minned, "out");
  assert.equal(minned.factor, DESKTOP_ZOOM_MIN_PERCENT / 100);

  const clamped = changeDesktopZoom(fakeContents(), { type: "set", level: 1000 });
  assert.equal(clamped.level, DESKTOP_ZOOM_MAX_LEVEL);
  assert.equal(clamped.factor, DESKTOP_ZOOM_MAX_PERCENT / 100);
});

test("desktop zoom rejects unknown actions and missing web contents", () => {
  const contents = fakeContents();
  assert.equal(changeDesktopZoom(contents, "invalid"), undefined);
  assert.equal(changeDesktopZoom(undefined, "in"), undefined);
  assert.equal(getDesktopZoomState(undefined), undefined);
});
