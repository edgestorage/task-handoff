import { aiSessionMentionTargetSessionId, terminalMentionTargetId } from "@task-handoff/control-plane-client";
import type { AiSessionReference } from "@task-handoff/protocol/ai-sessions";

export type AiSessionMentionReferenceAction = {
  available: boolean;
  open?: () => void;
};

type TerminalMentionInstance = {
  id: string;
  apps: { sessions: readonly Record<string, unknown>[] };
};

type AiSessionMentionInstance = {
  id: string;
  aiSessions: { sessions: readonly Record<string, unknown>[] };
};

/**
 * Resolves a sent Terminal mention from the current instance's authoritative
 * App Session projection. The canonical URI is the only navigation key; names
 * and historical previews are never used to guess a replacement target.
 */
export function terminalMentionAppSessionId(
  instance: TerminalMentionInstance,
  reference: AiSessionReference,
): string | undefined {
  return terminalMentionTargetId(instance.id, instance.apps.sessions, reference);
}

/**
 * Resolves a sent AI Session mention from the current instance's authoritative
 * session projection. The canonical URI is the only navigation key; names and
 * cached previews never select a replacement session.
 */
export function aiSessionMentionSessionId(
  instance: AiSessionMentionInstance,
  reference: AiSessionReference,
): string | undefined {
  return aiSessionMentionTargetSessionId(instance.id, instance.aiSessions.sessions, reference);
}
