import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { aiSessionUserMessageSegments, joinAiSessionUserMessageText } from "../src/components/ai-session/aiSessionUserMessages.ts";

const compactPrompt = fs.readFileSync(new URL("../src/components/ai-session/AiSessionCompactPrompt.vue", import.meta.url), "utf8");
const timeline = fs.readFileSync(new URL("../src/components/ai-session/AiSessionTimelineView.vue", import.meta.url), "utf8");
const userMessageBlock = fs.readFileSync(new URL("../src/components/ai-session/AiSessionUserMessageBlock.vue", import.meta.url), "utf8");
const flip = fs.readFileSync(new URL("../src/components/ai-session/aiSessionUserMessageFlip.ts", import.meta.url), "utf8");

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

test("hover and focus only change the active message and leaving does not reset it", () => {
  assert.match(userMessageBlock, /@mouseenter="activate"/);
  assert.match(userMessageBlock, /@focusin="activate"/);
  assert.doesNotMatch(userMessageBlock, /@mouseleave/);
  assert.match(compactPrompt, /async function activateMessage\(messageId: string\) \{[\s\S]*?activeMessageId\.value = messageId;[\s\S]*?\}/);
  assert.match(compactPrompt, /messages\.value\.some\(\(message\) => message\.id === activeMessageId\.value\)[\s\S]*activeMessageId\.value = messages\.value\[0\]\?\.id \|\| ""/);
});

test("message blocks use left-aligned short dividers and hide inactive footer space", () => {
  assert.match(userMessageBlock, /class="ai-session-user-message-block-actions-reveal"[\s\S]*:class="\{ 'is-active': active \}"/);
  assert.match(userMessageBlock, /\.ai-session-user-message-block \+ \.ai-session-user-message-block::before \{[\s\S]*?width: 44px;[\s\S]*?height: 1px;[\s\S]*?margin: 0 0 6px;[\s\S]*?background: var\(--line-subtle\);/);
  assert.doesNotMatch(userMessageBlock, />\s*----\s*</);
  assert.match(userMessageBlock, /\.ai-session-user-message-block-actions-reveal \{[\s\S]*?display: none;/);
  assert.match(userMessageBlock, /\.ai-session-user-message-block-actions-reveal\.is-active \{[\s\S]*?display: block;[\s\S]*?animation: ai-session-user-message-actions-in 140ms ease-out;/);
});

test("active message changes animate positions with transforms instead of changing group height", () => {
  assert.match(compactPrompt, /const previous = captureAiSessionUserMessagePositions\(contentElement\.value\);[\s\S]*?activeMessageId\.value = messageId;[\s\S]*?await nextTick\(\);[\s\S]*?animateAiSessionUserMessagePositions\(contentElement\.value, previous\);/);
  assert.match(timeline, /const previous = captureAiSessionUserMessagePositions\(group\);[\s\S]*?activeUserMessages\.value = \{ \.\.\.activeUserMessages\.value, \[turnId\]: messageId \};[\s\S]*?await nextTick\(\);[\s\S]*?animateAiSessionUserMessagePositions\(group, previous\);/);
  assert.match(flip, /const offset = previousTop - block\.getBoundingClientRect\(\)\.top;/);
  assert.match(flip, /transform: `translateY\(\$\{offset\}px\)`/);
  assert.match(flip, /duration: 180, easing: "cubic-bezier\(0\.22, 1, 0\.36, 1\)"/);
  assert.doesNotMatch(userMessageBlock, /grid-template-rows/);
});

test("conversation mode renders one user bubble containing every steer message", () => {
  assert.match(timeline, /class="ai-session-timeline-user-message"[\s\S]*?class="ai-session-timeline-user-message-group"[\s\S]*?<AiSessionUserMessageBlock[\s\S]*?v-for="message in turns\[virtualTurn\.index\]\.userMessages"/);
  assert.equal((timeline.match(/class="ai-session-timeline-user-message"/g) || []).length, 1);
  assert.match(timeline, /:active="activeUserMessageId\(turns\[virtualTurn\.index\]\) === message\.id"/);
  assert.match(timeline, /const activeUserMessages = ref<Record<string, string>>\(\{\}\);/);
});
