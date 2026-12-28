import { aiSessionMentionTargetSessionId, terminalMentionTargetId, type InstanceMentionCandidate } from "@task-handoff/control-plane-client";
import { connectionStatusKeys, instanceStatusKeys, translateStatus, type Translate } from "../../i18n/status.ts";
import { parseAiSessionBrowserTargetMentionPath, parseAiSessionResourceMentionPath, type AiSessionReference } from "@task-handoff/protocol/ai-sessions";
import type { ComputedRef, InjectionKey } from "vue";

export type AiSessionMentionReferenceAction = {
  available: boolean;
  open?: () => void;
};

export type ComposerMentionNavigation = {
  openPath?: (path: string) => void;
  referenceAction?: (reference: AiSessionReference) => AiSessionMentionReferenceAction | undefined;
};

export const composerMentionNavigationKey: InjectionKey<ComputedRef<ComposerMentionNavigation | undefined>> = Symbol("composer-mention-navigation");

export function instanceMentionStatus(candidate: Pick<InstanceMentionCandidate, "status" | "connectionStatus">, translate: Translate) {
  return candidate.status === "running"
    ? translateStatus(connectionStatusKeys, candidate.connectionStatus, translate)
    : translateStatus(instanceStatusKeys, candidate.status, translate);
}

export function instanceMentionDescription(candidate: InstanceMentionCandidate, translate: Translate) {
  return `${instanceMentionStatus(candidate, translate)} · ${candidate.description}`;
}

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

/**
 * Resolves the instance and session encoded in a canonical AI Session URI.
 * Cross-instance targets are selected from the Control Plane projection by the
 * workbench, so this helper deliberately does not require the current
 * instance's session list.
 */
export function aiSessionMentionNavigationTarget(
  reference: AiSessionReference,
): { instanceId: string; sessionId: string } | undefined {
  if (reference.kind !== "ai-session") return undefined;
  const parsed = parseAiSessionResourceMentionPath("ai-session", reference.path);
  return parsed ? { instanceId: parsed.instanceId, sessionId: parsed.resourceId } : undefined;
}

/**
 * Browser mentions identify a desktop webview target, not the workspace tab
 * key. The host resolves targetId through the desktop bridge before selecting
 * the tab that owns it.
 */
export function browserTabMentionNavigationTarget(
  reference: AiSessionReference,
): { instanceId: string; targetId: string } | undefined {
  if (reference.kind !== "browser-tab") return undefined;
  const parsed = parseAiSessionBrowserTargetMentionPath(reference.path);
  return parsed ? { instanceId: parsed.instanceId, targetId: parsed.resourceId } : undefined;
}
