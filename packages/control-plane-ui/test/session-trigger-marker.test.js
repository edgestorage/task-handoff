import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

function source(path) {
  return fs.readFileSync(new URL(path, import.meta.url), "utf8");
}

const mark = source("../src/components/ai-session/AiSessionTriggerMark.vue");
const presence = source("../src/apps/control-plane/sessionTriggerPresence.ts");
const story = source("../src/apps/control-plane/story/StoryView.vue");
const panel = source("../src/apps/control-plane/instance-detail/AiSessionPanel.vue");
const card = source("../src/apps/control-plane/ai-board/AiSessionCard.vue");
const triggerList = source("../src/components/ai-session/AiSessionTriggerList.vue");

test("the session trigger marker is presence-only and uses the trigger lightning icon", () => {
  assert.match(mark, /<Zap\b/);
  assert.doesNotMatch(mark, /<Bolt\b/);
  assert.match(mark, /triggers\.session\.activeMarker/);
  assert.doesNotMatch(mark, /\{\{[^}]*count[^}]*\}\}/i);
  assert.doesNotMatch(mark, /\{\{[^}]*length[^}]*\}\}/);
});

test("the presence helper only checks the authoritative active session id set", () => {
  assert.match(presence, /activeSessionTriggerSessionIds\?\.includes\(sessionId\)/);
});

test("story, instance, and board session entries render the marker when a trigger is present", () => {
  for (const file of [story, panel, card]) {
    assert.match(file, /<AiSessionTriggerMark v-if="hasActiveSessionTrigger\(/);
    assert.match(file, /from "[^"]*sessionTriggerPresence/);
  }
});

test("the compact session list renders the marker beside the session title", () => {
  assert.match(
    panel,
    /class="session-ai-compact-label">\s*<AiSessionTitleWithTags[^>]*>[\s\S]*?<\/AiSessionTitleWithTags>\s*<AiSessionTriggerMark v-if="hasActiveSessionTrigger\(props\.instance, session\.id\)"/,
  );
});

test("the idle session body lists its triggers below the conversation content", () => {
  assert.match(triggerList, /<Zap\b/);
  assert.match(triggerList, /triggers\.session\.listTitle/);
  assert.match(triggerList, /triggers\.session\.state/);
  assert.doesNotMatch(triggerList, /\{\{[^}]*count[^}]*\}\}/i);
  assert.match(panel, /const showEndedSessionTriggerList = computed\(\(\) => \{/);
  assert.match(panel, /session\.status !== "idle"/);
  assert.match(panel, /selectedSessionTriggers\.triggers\.value\.length/);
  assert.match(panel, /effectiveTimelineViewMode\.value === "full"/);
  assert.match(panel, /promptIndexFor\(session\) >= promptCount\(session\) - 1/);
  const conversation = panel.indexOf("<AiSessionConversationContent");
  const list = panel.indexOf("<AiSessionTriggerList");
  assert.ok(conversation >= 0);
  assert.ok(list > conversation);
  assert.match(panel, /<AiSessionTriggerList[\s\S]{0,200}v-if="showEndedSessionTriggerList"/);
});
