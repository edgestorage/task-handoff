import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { aiSessionUserMessageSegments, joinAiSessionUserMessageText, turnGoalObjective } from "../src/components/ai-session/aiSessionUserMessages.ts";

const compactPrompt = fs.readFileSync(new URL("../src/components/ai-session/AiSessionCompactPrompt.vue", import.meta.url), "utf8");
const userMessageBlock = fs.readFileSync(new URL("../src/components/ai-session/AiSessionUserMessageBlock.vue", import.meta.url), "utf8");

test("recorded goals survive changes and only the current turn can use an unrecorded goal", () => {
  const goal = { status: "active", objective: "finish the task" };
  const turn = { id: "next", providerTurnId: "provider-next" };
  const session = { activeTurnId: turn.id, goal };
  const recorded = { ...turn, goalTriggerObjective: "original" };
  assert.equal(turnGoalObjective(undefined, recorded), "original");
  assert.equal(turnGoalObjective(session, recorded), "original");
  assert.equal(turnGoalObjective({ ...session, activeTurnId: "later" }, recorded), "original");
  assert.equal(turnGoalObjective(session, turn), goal.objective);
  assert.equal(turnGoalObjective({ ...session, activeTurnId: turn.providerTurnId }, turn), goal.objective);
  assert.equal(turnGoalObjective(session, { id: "previous" }), undefined);
  assert.equal(turnGoalObjective(session, undefined), undefined);
  assert.equal(turnGoalObjective({ goal }, { id: "next" }), undefined);
  assert.equal(turnGoalObjective({ activeTurnId: turn.id }, turn), undefined);
  for (const status of ["paused", "complete", "blocked", "budgetLimited", "usageLimited"]) {
    const changed = { ...session, goal: { ...goal, status } };
    assert.equal(turnGoalObjective(changed, recorded), "original");
    assert.equal(turnGoalObjective(changed, turn), status === "paused" ? goal.objective : undefined);
  }
});

test("compact and conversation modes share the goal label without replacing messages or creating copy actions", () => {
  const timeline = fs.readFileSync(new URL("../src/components/ai-session/AiSessionTimelineView.vue", import.meta.url), "utf8");
  const label = fs.readFileSync(new URL("../src/components/ai-session/AiSessionGoalTriggerLabel.vue", import.meta.url), "utf8");
  assert.match(label, /<AiSessionInlineLabel[\s\S]*?sessions\.goal\.triggered[\s\S]*?:detail="objective"/);
  assert.match(compactPrompt, /<AiSessionUserMessageBlock\s+v-if="firstMessage"[^>]*\/>\s*<AiSessionGoalTriggerLabel\s+v-else-if="goalObjective"/);
  assert.match(timeline, /<\/footer>\s*<\/div>\s*<AiSessionGoalTriggerLabel\s+v-else-if="turns\[virtualTurn.index\].goalObjective"/);
  assert.match(timeline, /goalObjective: turnGoalObjective\(props.session, turn\)/);
  assert.match(compactPrompt, /<footer\s+v-if="messages.length"/);
  for (const input of [{ text: "manual" }, { attachments: [{ id: "image" }] }, { trigger: { name: "scheduled" } }]) {
    const message = { id: "message", text: "", attachments: [], ...input };
    assert.deepEqual(aiSessionUserMessageSegments([message]), [message]);
  }
  assert.equal(aiSessionUserMessageSegments([], { text: "/compact" })[0].text, "/compact");
  for (const path of ["instance-detail/AiSessionPanel", "ai-board/AiSessionFloatingDock"]) {
    const source = fs.readFileSync(new URL(`../src/apps/control-plane/${path}.vue`, import.meta.url), "utf8");
    assert.match(source, /<AiSessionCompactPrompt\s[^>]*:goal-objective=/);
    assert.match(source, /turnGoalObjective\(/);
  }
});

test("user message groups keep every steer message in order", () => {
  const messages = [
    { id: "message-1", text: "first prompt", attachments: [] },
    { id: "message-2", text: "second prompt", attachments: [] },
    { id: "message-3", text: "", attachments: [{ id: "image-1", kind: "image", name: "image.png", mime: "image/png", size: 1, contentState: "available" }] },
  ];

  const segments = aiSessionUserMessageSegments(messages);

  assert.deepEqual(segments.map((message) => message.id), ["message-1", "message-2", "message-3"]);
  assert.equal(joinAiSessionUserMessageText(segments), "first prompt\n\nsecond prompt");
});

test("user message groups fall back to the turn prompt only when the body is unavailable", () => {
  assert.deepEqual(aiSessionUserMessageSegments(undefined, { id: "summary", text: "summary prompt" }), [
    { id: "summary", text: "summary prompt", attachments: [] },
  ]);
  assert.deepEqual(aiSessionUserMessageSegments([], { id: "summary", text: " " }), []);
});

test("empty text messages without attachments do not create blank blocks", () => {
  const segments = aiSessionUserMessageSegments([
    { id: "empty", text: "   ", attachments: [] },
    { id: "keep", text: "kept", attachments: [] },
  ]);

  assert.deepEqual(segments.map((message) => message.id), ["keep"]);
});

test("compact prompt keeps the first message and only the latest adjustment", () => {
  assert.match(compactPrompt, /const firstMessage = computed\(\(\) => messages\.value\[0\]\);/);
  assert.match(compactPrompt, /const adjustments = computed\(\(\) => messages\.value\.slice\(1\)\);/);
  assert.match(compactPrompt, /const middleAdjustments = computed\(\(\) => adjustments\.value\.slice\(0, -1\)\);/);
  assert.match(compactPrompt, /const lastAdjustment = computed\(\(\) => adjustments\.value\[adjustments\.value\.length - 1\]\);/);
  assert.match(compactPrompt, /<AiSessionUserMessageBlock\s+v-if="firstMessage"[\s\S]*?:message="firstMessage"/);
  assert.match(compactPrompt, /class="ai-session-user-prompt-history-content"[\s\S]*?v-for="message in middleAdjustments"/);
  assert.match(compactPrompt, /<\/Transition>[\s\S]*?<AiSessionUserMessageBlock\s+v-if="lastAdjustment"[\s\S]*?:message="lastAdjustment"/);
});

test("adjustment history follows the processed disclosure indent and animates disclosure", () => {
  assert.match(compactPrompt, /class="ai-session-user-prompt-history-toggle"[\s\S]*?:aria-expanded="historyExpanded"[\s\S]*?t\("sessions\.detail\.adjustmentHistory"\)/);
  assert.match(compactPrompt, /<Transition\s+name="prompt-history-disclosure"[\s\S]*?@before-enter="prepareDisclosureEnter"[\s\S]*?@after-leave="finishDisclosureLeave"/);
  assert.match(compactPrompt, /\.ai-session-user-prompt-history \{[\s\S]*?padding-left: 7px;/);
  assert.match(compactPrompt, /\.ai-session-user-prompt-history-content \{[\s\S]*?gap: 12px;[\s\S]*?padding: 0 0 0 12px;[\s\S]*?border-left: 1px solid var\(--line-subtle\);/);
  assert.match(compactPrompt, /\.prompt-history-disclosure-enter-active,[\s\S]*?transition: height 180ms ease, opacity 180ms ease;/);
  assert.doesNotMatch(userMessageBlock, /user-message-block \+ \.ai-session-user-message-block::before/);
});

test("compact prompt owns one time and copy action for the whole prompt", () => {
  assert.match(compactPrompt, /class="ai-session-compact-prompt-actions"[\s\S]*?class="ai-session-compact-prompt-time"[\s\S]*?class="ai-session-compact-prompt-copy"[\s\S]*?@click="copyPrompt"/);
  assert.match(compactPrompt, /const text = joinAiSessionUserMessageText\(messages\.value\);/);
  assert.match(compactPrompt, /navigator\.clipboard\.writeText\(text\)/);
  assert.equal((compactPrompt.match(/:show-meta="false"/g) || []).length, 3);
  assert.doesNotMatch(compactPrompt, /captureAiSessionUserMessagePositions|animateAiSessionUserMessagePositions/);
});

test("message blocks hide their own metadata on request without adding dividers", () => {
  assert.match(userMessageBlock, /v-if="showMeta \|\| \(collapsible && hasOverflow\)"[\s\S]*?class="ai-session-user-message-block-actions-reveal"/);
  assert.match(userMessageBlock, /v-if="showMeta && timestamp"[\s\S]*?class="ai-session-user-prompt-time"/);
  assert.match(userMessageBlock, /v-if="showMeta"[\s\S]*?class="ai-session-user-prompt-copy"/);
  assert.doesNotMatch(userMessageBlock, />\s*----\s*</);
  assert.match(userMessageBlock, /\.ai-session-user-message-block-actions-reveal \{[\s\S]*?display: none;/);
});

test("prompt disclosure resets by message identity when switching sessions", () => {
  assert.match(userMessageBlock, /watch\(\[\(\) => props\.message\.id, \(\) => props\.message\.text, \(\) => props\.collapsible\], resetDisclosure, \{ flush: "pre" \}\)/);
  assert.match(
    userMessageBlock,
    /watch\(\s*\[\(\) => props\.message\.id, \(\) => props\.message\.text, \(\) => props\.collapsible\],\s*updateOverflow,\s*\{ flush: "post" \},?\s*\)/,
  );
  assert.doesNotMatch(userMessageBlock, /resetDisclosure[\s\S]{0,200}nextTick\(updateOverflow\)/);
  assert.match(compactPrompt, /watch\(\s*\(\) => messages\.value\.map\(\(message\) => `\$\{message\.id\}\\u0000\$\{message\.text\}`\)\.join\("\\u0001"\)/);
});
