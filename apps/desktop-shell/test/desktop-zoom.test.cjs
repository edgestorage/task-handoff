const assert = require("node:assert/strict");
const test = require("node:test");
const {
  changeDesktopZoom,
  DESKTOP_ZOOM_FACTOR_STEP,
  DESKTOP_ZOOM_LEVEL_STEP,
  DESKTOP_ZOOM_MAX_LEVEL,
  DESKTOP_ZOOM_MIN_LEVEL,
  getDesktopZoomState,
} = require("../src/desktop-zoom.cjs");

function fakeContents(level = 0) {
  return {
    level,
    getZoomLevel() {
      return this.level;
    },
    setZoomLevel(next) {
      this.level = next;
    },
  };
}

test("desktop zoom actions share the menu factor step and reset to actual size", () => {
  const contents = fakeContents();
  const zoomed = changeDesktopZoom(contents, "in");
  assert.equal(zoomed.factor, DESKTOP_ZOOM_FACTOR_STEP);
  assert.equal(zoomed.factorStep, DESKTOP_ZOOM_FACTOR_STEP);
  assert.equal(zoomed.level, DESKTOP_ZOOM_LEVEL_STEP);
  assert.equal(zoomed.step, DESKTOP_ZOOM_LEVEL_STEP);
  assert.equal(zoomed.canZoomIn, true);
  assert.equal(zoomed.canZoomOut, true);
  assert.equal(contents.level, DESKTOP_ZOOM_LEVEL_STEP);
  assert.equal(changeDesktopZoom(contents, "out").factor, 1);
  const reset = changeDesktopZoom(contents, "reset");
  assert.equal(reset.factor, 1);
  assert.equal(reset.level, 0);
  assert.equal(contents.level, 0);
  assert.equal(getDesktopZoomState(contents).factor, 1);
});

test("desktop zoom actions stop at the menu limits", () => {
  const maxed = fakeContents(DESKTOP_ZOOM_MAX_LEVEL);
  const maxedState = getDesktopZoomState(maxed);
  assert.equal(maxedState.factor, 1.2 ** DESKTOP_ZOOM_MAX_LEVEL);
  assert.equal(maxedState.canZoomIn, false);
  assert.equal(maxedState.canZoomOut, true);
  changeDesktopZoom(maxed, "in");
  assert.equal(maxed.level, DESKTOP_ZOOM_MAX_LEVEL);

  const minned = fakeContents(DESKTOP_ZOOM_MIN_LEVEL);
  const minnedState = getDesktopZoomState(minned);
  assert.equal(minnedState.factor, 1.2 ** DESKTOP_ZOOM_MIN_LEVEL);
  assert.equal(minnedState.canZoomIn, true);
  assert.equal(minnedState.canZoomOut, false);
  changeDesktopZoom(minned, "out");
  assert.equal(minned.level, DESKTOP_ZOOM_MIN_LEVEL);
});

test("desktop zoom accepts absolute slider levels and clamps them", () => {
  const contents = fakeContents(DESKTOP_ZOOM_LEVEL_STEP);
  const reset = changeDesktopZoom(contents, { type: "set", level: 0 });
  assert.equal(reset.factor, 1);
  assert.equal(reset.level, 0);

  const clamped = changeDesktopZoom(contents, { type: "set", level: 100 });
  assert.equal(clamped.level, DESKTOP_ZOOM_MAX_LEVEL);
  assert.equal(clamped.canZoomIn, false);
  assert.equal(contents.level, DESKTOP_ZOOM_MAX_LEVEL);
});

test("desktop zoom rejects unknown actions and missing web contents", () => {
  const contents = fakeContents();
  assert.equal(changeDesktopZoom(contents, "invalid"), undefined);
  assert.equal(changeDesktopZoom(undefined, "in"), undefined);
  assert.equal(getDesktopZoomState(undefined), undefined);
});
