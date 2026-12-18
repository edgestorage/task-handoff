import assert from "node:assert/strict";
import test from "node:test";

import {
  AI_SESSION_MESSAGE_TRIGGER_EVENT_SUMMARY_MAX_LENGTH,
  AI_SESSION_MESSAGE_TRIGGER_NAME_MAX_LENGTH,
  AiSessionMessageInputSchema,
  AiSessionMessageTriggerSchema,
  AiSessionQueuedMessageSchema,
  AiSessionUserMessageDetailSchema,
  readAiSessionMessageTrigger,
} from "../src/ai-sessions.ts";

const now = "2026-12-17T00:00:00.000Z";

function queued(trigger: unknown) {
  return {
    id: "aiq_00000000000000000001",
    message: "Run checks",
    attachments: [],
    references: [],
    trigger,
    createdAt: now,
    updatedAt: now,
  };
}

test("message trigger snapshots normalize names and summaries while ignoring unknown fields", () => {
  const parsed = AiSessionMessageTriggerSchema.parse({
    name: "  Nightly review  ",
    triggerId: "  stg_0000000000001  ",
    sourceType: "file-change",
    eventSummary: "  docs/README.md changed  ",
    futureField: true,
  });

  assert.deepEqual(parsed, {
    name: "Nightly review",
    triggerId: "stg_0000000000001",
    sourceType: "file-change",
    eventSummary: "docs/README.md changed",
  });
  assert.deepEqual(AiSessionMessageTriggerSchema.parse({
    name: "Manual run",
    sourceType: "manual",
    eventSummary: "   ",
  }), {
    name: "Manual run",
    sourceType: "manual",
  });
  assert.deepEqual(readAiSessionMessageTrigger(parsed), parsed);
});

test("invalid marker payloads are dropped without rejecting the surrounding message", () => {
  for (const trigger of [
    null,
    "trigger",
    { name: " ", sourceType: "manual" },
    { name: "x".repeat(AI_SESSION_MESSAGE_TRIGGER_NAME_MAX_LENGTH + 1), sourceType: "manual" },
    { name: "Review", sourceType: "unknown" },
    { name: "Review", sourceType: "manual", triggerId: 42 },
    { name: "Review", sourceType: "manual", eventSummary: 42 },
    { name: "Review", sourceType: "manual", eventSummary: null },
  ]) {
    assert.equal(readAiSessionMessageTrigger(trigger), undefined);
    const message = AiSessionUserMessageDetailSchema.parse({
      id: "message-1",
      text: "Keep me",
      attachments: [],
      trigger,
    });
    assert.deepEqual(message, { id: "message-1", text: "Keep me", attachments: [] });
  }

  assert.equal(AiSessionMessageTriggerSchema.safeParse({
    name: "x".repeat(AI_SESSION_MESSAGE_TRIGGER_NAME_MAX_LENGTH + 1),
    sourceType: "manual",
  }).success, false);
  assert.equal(AiSessionMessageTriggerSchema.parse({
    name: `  ${"x".repeat(AI_SESSION_MESSAGE_TRIGGER_NAME_MAX_LENGTH)}  `,
    sourceType: "manual",
  }).name.length, AI_SESSION_MESSAGE_TRIGGER_NAME_MAX_LENGTH);
});

test("event summaries are bounded in UTF-16 units without splitting surrogate pairs", () => {
  const plain = AiSessionMessageTriggerSchema.parse({
    name: "Review",
    sourceType: "schedule",
    eventSummary: "a".repeat(AI_SESSION_MESSAGE_TRIGGER_EVENT_SUMMARY_MAX_LENGTH + 5),
  });
  assert.equal(plain.eventSummary?.length, AI_SESSION_MESSAGE_TRIGGER_EVENT_SUMMARY_MAX_LENGTH);

  const emoji = AiSessionMessageTriggerSchema.parse({
    name: "Review",
    sourceType: "schedule",
    eventSummary: `${"a".repeat(AI_SESSION_MESSAGE_TRIGGER_EVENT_SUMMARY_MAX_LENGTH - 1)}😀`,
  });
  assert.equal(emoji.eventSummary?.length, AI_SESSION_MESSAGE_TRIGGER_EVENT_SUMMARY_MAX_LENGTH - 1);
  assert.equal(emoji.eventSummary?.endsWith("😀"), false);
  assert.doesNotMatch(emoji.eventSummary ?? "", /[\uD800-\uDFFF]/);
});

test("trigger IDs stay opaque across snapshot persistence", () => {
  const opaqueId = `custom:${"x".repeat(300)}`;
  const id = AiSessionMessageTriggerSchema.parse({
    name: "Review",
    triggerId: `  ${opaqueId}  `,
    sourceType: "manual",
  });
  assert.equal(id.triggerId, opaqueId);
});

test("queued messages retain valid trigger snapshots and public send input strips the internal field", () => {
  const parsedQueue = AiSessionQueuedMessageSchema.parse(queued({
    name: "Watcher",
    triggerId: "stg_0000000000001",
    sourceType: "script",
    eventSummary: "script exited 0",
    futureField: true,
  }));
  assert.deepEqual(parsedQueue.trigger, {
    name: "Watcher",
    triggerId: "stg_0000000000001",
    sourceType: "script",
    eventSummary: "script exited 0",
  });

  const invalidQueue = AiSessionQueuedMessageSchema.parse(queued({ name: "Watcher", sourceType: "unknown" }));
  assert.equal(invalidQueue.trigger, undefined);

  const sendInput = AiSessionMessageInputSchema.parse({
    message: "Run checks",
    trigger: { name: "Watcher", sourceType: "script", eventSummary: "script exited 0" },
  });
  assert.equal(Object.hasOwn(sendInput, "trigger"), false);
});
