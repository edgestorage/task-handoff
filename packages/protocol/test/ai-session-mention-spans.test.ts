import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import {
  AI_SESSION_MAX_MENTION_SPANS,
  AiSessionMentionSpansSchema,
  AiSessionMessageRefInputSchema,
  AiSessionUserMessageDetailSchema,
  aiSessionMentionSpansFitText,
  aiSessionReferencesForMentions,
  projectAiSessionTurnMentions,
} from "../src/ai-sessions.ts";

const skill = { kind: "skill" as const, name: "docs", path: "/workspace/.agents/skills/docs/SKILL.md" };
const mention = { start: 3, end: 8, reference: skill };

test("mention spans use ordered UTF-16 ranges without requiring unique labels", () => {
  const text = "\u{1F600} @docs @docs";
  const repeated = { ...mention, start: 9, end: 14 };
  const spans = AiSessionMentionSpansSchema.parse([mention, repeated]);
  assert.equal(aiSessionMentionSpansFitText(text, spans), true);
  assert.deepEqual(aiSessionReferencesForMentions(spans), [skill]);
  assert.equal(aiSessionMentionSpansFitText(text, [repeated, mention]), false);
  assert.equal(aiSessionMentionSpansFitText(text, [mention, { ...repeated, start: 7 }]), false);
  assert.equal(aiSessionMentionSpansFitText(text, [{ ...mention, start: 1 }]), false);
  assert.equal(aiSessionMentionSpansFitText(text, [{ ...mention, start: 0, end: 1 }]), false);
  assert.equal(aiSessionMentionSpansFitText(text, [{ ...repeated, end: 15 }]), false);
  assert.equal(aiSessionMentionSpansFitText("one\ntwo", [{ ...mention, start: 0, end: 7 }]), false);
  assert.equal(aiSessionMentionSpansFitText(" a", [{ ...mention, start: 0, end: 1 }]), false);
  assert.equal(AiSessionMentionSpansSchema.safeParse(Array(AI_SESSION_MAX_MENTION_SPANS + 1).fill(mention)).success, false);
  assert.equal(AiSessionMentionSpansSchema.safeParse([{ ...mention, reference: { ...skill, path: "docs/SKILL.md" } }]).success, false);
});

test("valid annotations round-trip while v0.0.65 reads keep the strict legacy shape", () => {
  const body = { message: "\u{1F600} @docs", references: [skill] };
  const read = { id: "message", text: body.message };
  const legacyRead = z.strictObject({ id: z.string(), text: z.string(), attachments: z.array(z.unknown()) });
  assert.equal(AiSessionMessageRefInputSchema.safeParse(body).success, true);
  assert.deepEqual(AiSessionMessageRefInputSchema.parse({ ...body, mentions: [mention] }).mentions, [mention]);
  assert.equal(AiSessionMessageRefInputSchema.safeParse({ ...body, references: [], mentions: [mention] }).success, false);
  assert.equal(AiSessionMessageRefInputSchema.safeParse({ ...body, mentions: [{ ...mention, start: 1 }] }).success, false);
  const userMessage = AiSessionUserMessageDetailSchema.parse({ ...read, mentions: [mention] });
  const turn = { userMessages: [userMessage] };
  assert.deepEqual(projectAiSessionTurnMentions(turn, true), turn);
  assert.deepEqual(legacyRead.parse(projectAiSessionTurnMentions(turn, false).userMessages[0]), { ...read, attachments: [] });
  assert.deepEqual(AiSessionUserMessageDetailSchema.parse({ ...read, mentions: [{ ...mention, start: 1 }] }), { ...read, attachments: [] });
});
