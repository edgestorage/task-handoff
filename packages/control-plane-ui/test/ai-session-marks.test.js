import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8");
const marks = read("../src/components/ai-session/AiSessionMarks.vue");
const pin = read("../src/components/ai-session/AiSessionPinMark.vue");
const trigger = read("../src/components/ai-session/AiSessionTriggerMark.vue");
const storyView = read("../src/apps/control-plane/story/StoryView.vue");
const boardCard = read("../src/apps/control-plane/ai-board/AiSessionCard.vue");
const panel = read("../src/apps/control-plane/instance-detail/AiSessionPanel.vue");
const panelStyles = read("../src/apps/control-plane/instance-detail/AiSessionPanel.css");

test("session markers share one centered container in pin, trigger, color, unread order", () => {
  assert.match(marks, /\.ai-session-marks\s*\{[^}]*display:\s*inline-flex;[^}]*align-items:\s*center;[^}]*height:\s*16px;/s);
  assert.doesNotMatch(marks, /align-items:\s*baseline/);
  const pinIndex = marks.indexOf("<AiSessionPinMark");
  const triggerIndex = marks.indexOf("<AiSessionTriggerMark");
  const colorIndex = marks.indexOf("ai-session-color-marks");
  const unreadIndex = marks.indexOf("ai-session-unread-mark");
  assert.ok(pinIndex >= 0 && pinIndex < triggerIndex);
  assert.ok(triggerIndex < colorIndex && colorIndex < unreadIndex);
  assert.match(pin, /align-items:\s*center;[\s\S]*justify-content:\s*center;[\s\S]*width:\s*16px;[\s\S]*height:\s*16px;/);
  assert.match(trigger, /align-items:\s*center;[\s\S]*justify-content:\s*center;[\s\S]*width:\s*16px;[\s\S]*height:\s*16px;/);
});

test("Story, board, and instance session rows place all four markers at the trigger position", () => {
  assert.match(
    storyView,
    /<AiSessionMarks\s+:pinned="entry\.session\.pinned === true"\s+:triggered="hasActiveSessionTrigger\(entry\.instance, entry\.session\.id\)"\s+:tags="entry\.session\.colorTags"\s+:unread="entry\.session\.unread"\s*\/>/,
  );
  assert.match(
    boardCard,
    /<AiSessionMarks\s+:pinned="card\.session\.pinned === true"\s+:triggered="hasActiveSessionTrigger\(card\.instance, card\.session\.id\)"\s+:tags="card\.session\.colorTags"\s+:unread="card\.session\.unread"\s*\/>/,
  );
  assert.match(
    panel,
    /<AiSessionMarks\s+:pinned="session\.pinned === true"\s+:triggered="hasActiveSessionTrigger\(props\.instance, session\.id\)"\s+:tags="session\.colorTags"\s+:unread="session\.unread"\s*\/>/,
  );
  for (const file of [storyView, boardCard, panel]) {
    assert.doesNotMatch(file, /AiSessionTitleWithTags|AiSessionTriggerMark|story-session-unread|story-resource-unread|session-ai-compact-unread|ai-session-unread-dot/);
  }
  assert.doesNotMatch(panelStyles, /session-ai-compact-label|session-ai-compact-unread|ai-session-unread-dot/);
});

test("Story session hover hint masks tags up to the unread dot", () => {
  assert.match(storyView, /\.story-tree-item-unread > \.story-tree-item-hint \{ right:18px; padding-right:6px; \}/);
});
