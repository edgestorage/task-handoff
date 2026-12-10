import assert from "node:assert/strict";
import test from "node:test";
import { animateHeightReclaim, HEIGHT_RECLAIM_DURATION_MS } from "../src/lib/height-reclaim-animation.ts";

function recordingElement() {
  const calls = [];
  return {
    calls,
    animate(keyframes, options) {
      calls.push({ keyframes, options });
      return { cancel() {} };
    },
  };
}

test("height reclaim animates from the rendered minimum height to the reclaimed height", () => {
  const element = recordingElement();
  const animation = animateHeightReclaim(element, 230, 129);

  assert.ok(animation);
  assert.deepEqual(element.calls, [{
    keyframes: [{ minHeight: "230px" }, { minHeight: "129px" }],
    options: {
      duration: HEIGHT_RECLAIM_DURATION_MS,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      fill: "both",
    },
  }]);
});

test("height reclaim stays instant when growing, reduced-motion, or unsupported", () => {
  const growing = recordingElement();
  assert.equal(animateHeightReclaim(growing, 129, 230), undefined);
  assert.equal(growing.calls.length, 0);

  const reducedMotion = recordingElement();
  assert.equal(animateHeightReclaim(reducedMotion, 230, 129, { reducedMotion: true }), undefined);
  assert.equal(reducedMotion.calls.length, 0);

  const unsupported = {};
  assert.equal(animateHeightReclaim(unsupported, 230, 129), undefined);
});
