import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

function source(path) {
  return fs.readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
}

test("queue and goal height transitions preserve their existing DOM sibling structure", () => {
  const transition = source("components/ai-session/AiSessionHeightTransition.vue");
  const dock = source("apps/control-plane/ai-board/AiSessionFloatingDock.vue");
  const panel = source("apps/control-plane/instance-detail/AiSessionPanel.vue");
  const result = source("components/ai-session/AiSessionResult.vue");

  assert.match(transition, /<Transition[\s\S]*?:css="false"[\s\S]*?<slot \/>/);
  assert.match(transition, /getBoundingClientRect\(\)\.height/);
  assert.match(transition, /prefers-reduced-motion/);
  assert.match(transition, /target\.style\.height = "0px"/);
  assert.match(transition, /function enter[\s\S]*?target\.style\.height = "auto"[\s\S]*?getBoundingClientRect\(\)\.height/);
  const beforeEnterBody = transition.slice(
    transition.indexOf("function beforeEnter"),
    transition.indexOf("function enter"),
  );
  assert.doesNotMatch(beforeEnterBody, /getBoundingClientRect/);
  assert.match(dock, /<AiSessionHeightTransition>[\s\S]*?<AiSessionQueue[\s\S]*?<\/AiSessionHeightTransition>[\s\S]*?<AiSessionHeightTransition>[\s\S]*?<AiSessionGoalBadge/);
  assert.match(panel, /<AiSessionHeightTransition>[\s\S]*?<AiSessionQueue[\s\S]*?<\/AiSessionHeightTransition>[\s\S]*?<AiSessionHeightTransition>[\s\S]*?<AiSessionGoalBadge/);
  assert.match(result, /<AiSessionHeightTransition>[\s\S]*?<AiSessionQueue[\s\S]*?<\/AiSessionHeightTransition>/);
});

test("queue item count changes animate dynamic row height", () => {
  const queue = source("components/ai-session/AiSessionQueue.vue");

  assert.match(queue, /<TransitionGroup name="ai-session-queue-item"[\s\S]*?class="ai-session-detail-queue-item-shell"/);
  assert.match(queue, /\.ai-session-detail-queue-item-shell \{[\s\S]*?grid-template-rows: 1fr;[\s\S]*?transition:\s*grid-template-rows/);
  assert.match(queue, /\.ai-session-queue-item-enter-from,[\s\S]*?\.ai-session-queue-item-leave-to \{[\s\S]*?grid-template-rows: 0fr;/);
  assert.match(queue, /prefers-reduced-motion[\s\S]*?\.ai-session-detail-queue-item-shell/);
});

test("latest turn height reclaim animates instead of snapping", () => {
  const result = source("components/ai-session/AiSessionResult.vue");

  assert.match(result, /animateHeightReclaim/);
  assert.match(result, /if \(enabled && nextHeight < previousHeight\)/);
  assert.match(result, /getComputedStyle\(turnElement\.value\)\.minHeight/);
  assert.match(result, /prefersReducedMotion\(\)/);
  assert.match(result, /cancelHeightReclaim\(\)/);
});

test("height reclaim keeps the virtualizer scroll suppression active until the animation ends", () => {
  const result = source("components/ai-session/AiSessionResult.vue");
  const timeline = source("components/ai-session/AiSessionTimelineView.vue");

  assert.match(result, /layoutAnimationStart: \[\]/);
  assert.match(result, /layoutAnimationEnd: \[\]/);
  assert.match(result, /beginHeightReclaimLayout\(\)/);
  assert.match(result, /endHeightReclaimLayout\(\)/);
  assert.match(result, /releaseHeightReclaimAnchor\(\) \{\n[\s\S]*?endHeightReclaimLayout\(\)/);

  assert.match(timeline, /@layout-animation-start="beginLayoutAnimation"/);
  assert.match(timeline, /@layout-animation-end="endLayoutAnimation"/);
  assert.match(timeline, /layoutAnimationCount/);
  assert.match(timeline, /shouldAdjustScrollPositionOnItemSizeChange = active \? \(\) => false : undefined/);
  assert.match(timeline, /anchorTo: scrollAdjustmentSuppressed\.value \? "start" : VIRTUALIZER_ANCHOR/);
});
