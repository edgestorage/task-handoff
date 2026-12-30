import { composerInputReplacement, createSessionInputTargets, type ComposerInputEdit } from "@task-handoff/control-plane-client";
import { AI_SESSION_MAX_MENTION_SPANS } from "@task-handoff/protocol/ai-sessions";
import { loadAiSessionDraftPayload, persistAiSessionDraftPayload } from "../../apps/control-plane/useAiSessionDraft";
import { createBrowserUuid } from "../../lib/random-id";
import type { AiSessionMentionBinding } from "./mentions";

export const sessionInputTargets = createSessionInputTargets();

export function inputReplacement(edit: ComposerInputEdit, draft: { value: string; start: number; end: number; bindings: AiSessionMentionBinding[] }, trigger?: string) {
  const { start, end, text, mentions } = composerInputReplacement(edit, draft.value, draft, trigger);
  const bindings = mentions.map((span) => ({ ...span, id: createBrowserUuid(), token: text.slice(span.start, span.end) }));
  if (draft.bindings.filter((span) => span.end <= start || span.start >= end).length + bindings.length > AI_SESSION_MAX_MENTION_SPANS) return;
  return { start, end, text, bindings };
}

export function writeSessionInput(instanceId: string, sessionId: string, edit: ComposerInputEdit) {
  const applied = sessionInputTargets.write([instanceId, sessionId], edit);
  if (applied !== undefined) return applied;
  const draft = loadAiSessionDraftPayload(sessionId);
  const insertion = inputReplacement(edit, { ...draft, start: draft.value.length, end: draft.value.length });
  if (!insertion) return false;
  const { start, text, bindings } = insertion;
  const value = draft.value.slice(0, start) + text;
  persistAiSessionDraftPayload(sessionId, value, [
    ...draft.bindings.filter((span) => span.end <= start),
    ...bindings.map((span) => ({ ...span, start: start + span.start, end: start + span.end })),
  ]);
  return loadAiSessionDraftPayload(sessionId).value === value;
}
