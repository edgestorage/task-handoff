import { z } from 'zod';
import {
  AI_SESSION_MAX_MENTION_SPANS, AiSessionReferenceSchema, aiSessionMentionSpansFitText,
  aiSessionMessageForMentionSpans, type AiSessionMentionSpan,
} from '@task-handoff/protocol/ai-sessions';
import type { ThMiniAppSessionInput } from '@task-handoff/th-mini-app-protocol';

const appReference = z.object({
  kind: z.literal('th-mini-app'), name: z.string().trim().min(1).max(120), path: z.string().min(1),
});
export const ComposerReferenceSchema = z.union([AiSessionReferenceSchema, appReference]);
export type ComposerReference = z.infer<typeof ComposerReferenceSchema>;
export type ComposerSpan = { start: number; end: number; reference: ComposerReference };
export type ThMiniAppMentionCandidate = z.infer<typeof appReference> & { description: string };
type AppIdentity = { id: string; name: string };
export type ComposerInputEdit = Omit<ThMiniAppSessionInput, 'mentionSelf'> & { app?: AppIdentity };

export function thMiniAppMentionCandidate(app: AppIdentity): ThMiniAppMentionCandidate {
  return { kind: 'th-mini-app', name: app.name, path: app.id, description: `TH App · ${app.id}` };
}

export function composerMentionToken(trigger: string, reference: Pick<ComposerReference, 'kind' | 'path' | 'name'>) {
  const label = trigger + reference.name.trim().replace(/\s+/g, '-');
  return reference.kind === 'th-mini-app' ? `${label} (TH App appId=${reference.path})` : label;
}

const composerSpans = z.array(z.object({ start: z.number().int(), end: z.number().int(), reference: ComposerReferenceSchema })).max(AI_SESSION_MAX_MENTION_SPANS);

export function readComposerSpans(text: string, value: unknown) {
  const spans = composerSpans.safeParse(value);
  return spans.success && spans.data.length && aiSessionMentionSpansFitText(text, spans.data) ? spans.data : undefined;
}

export function sessionMentionSpans(spans: readonly ComposerSpan[]) {
  return spans.filter((span): span is ComposerSpan & AiSessionMentionSpan => span.reference.kind !== 'th-mini-app');
}

export function composerMessage(text: string, spans: readonly ComposerSpan[]) {
  return aiSessionMessageForMentionSpans(text, sessionMentionSpans(spans));
}

export function composerInputReplacement(edit: ComposerInputEdit, draft: string, selection: { start: number; end: number }, trigger = '@') {
  const start = edit.mode === 'replace' ? 0 : edit.mode === 'append' ? draft.length : selection.start;
  const end = edit.mode === 'insert' ? selection.end : draft.length;
  const mentions: ComposerSpan[] = [];
  let text = edit.text;
  if (edit.app) {
    const { kind, name, path } = thMiniAppMentionCandidate(edit.app);
    const reference = { kind, name, path };
    const prefix = start && !/\s/.test(draft[start - 1]!) ? ' ' : '';
    const token = composerMentionToken(trigger, reference);
    mentions.push({ start: prefix.length, end: prefix.length + token.length, reference });
    text = `${prefix}${token}${/^\s/.test(text) ? '' : ' '}${text}`;
  }
  return { start, end, text, mentions };
}

export function createSessionInputTargets() {
  type Writer = (edit: ComposerInputEdit) => boolean | Promise<boolean>;
  const targets = new Map<string, Set<Writer>>();
  return {
    register(scope: readonly string[], writer: Writer) {
      const key = JSON.stringify(scope);
      const writers = targets.get(key) ?? new Set<Writer>();
      writers.add(writer);
      targets.set(key, writers);
      return () => {
        writers.delete(writer);
        if (!writers.size) targets.delete(key);
      };
    },
    write(scope: readonly string[], edit: ComposerInputEdit) {
      const writers = targets.get(JSON.stringify(scope));
      if (!writers) return undefined;
      if (writers.size !== 1) return false;
      return writers.values().next().value!(edit);
    },
  };
}
