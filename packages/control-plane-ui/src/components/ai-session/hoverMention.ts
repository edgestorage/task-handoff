import { inject, onBeforeUnmount, provide, shallowRef, type InjectionKey, type Ref } from "vue";
import { instanceMentionCandidate, mentionCandidateKey, type ComposerMentionCandidate, type InstanceMentionSource } from "@task-handoff/control-plane-client";
import {
  AI_SESSION_RESOURCE_MENTION_DESCRIPTION_MAX_LENGTH,
  AI_SESSION_RESOURCE_MENTION_MAX_CANDIDATES,
  AI_SESSION_RESOURCE_MENTION_SUMMARY_MAX_LENGTH,
  AiSessionResourceMentionStatusSchema,
  createAiSessionBrowserTargetMentionPath,
  createAiSessionResourceMentionPath,
  isAiSessionSideChat,
  parseAiSessionBrowserTargetMentionPath,
  parseAiSessionResourceMentionPath,
  type AiSessionResourceMentionStatus,
} from "@task-handoff/protocol/ai-sessions";
import { supportsAiSessionMentionReferenceKind } from "@task-handoff/protocol/ai-session-provider-capabilities";
import { normalizeAppSessionStatus } from "@task-handoff/protocol/app-sessions";
import type { AiSessionSummary, InstanceWithAiSessions } from "../../api/types";
import type { SessionTab } from "../../apps/control-plane/useInstanceSessions";
import type { AiSessionMentionContext } from "./useAiSessionMentions";

export type ComposerHoverMentionController = {
  candidate: Readonly<Ref<ComposerMentionCandidate | undefined>>;
  recentCandidate: Readonly<Ref<ComposerMentionCandidate | undefined>>;
  schedule: (key: string, candidate: ComposerMentionCandidate) => void;
  cancel: (key?: string) => void;
  clear: () => void;
  dispose: () => void;
};

/**
 * Hover-to-mention is resource-kind agnostic: any surface that can produce a
 * ComposerMentionCandidate can publish it here. Adding a future resource kind
 * only needs a candidate adapter plus any target validation in
 * composerHoverMentionSupported; the controller and composer do not need to
 * grow per-kind timers or state.
 */

const composerHoverMentionControllerKey: InjectionKey<ComposerHoverMentionController> = Symbol("composer-hover-mention");

export const COMPOSER_HOVER_MENTION_HOLD_MS = 200;

export function createComposerHoverMentionController(): ComposerHoverMentionController {
  const candidate = shallowRef<ComposerMentionCandidate>();
  const recentCandidate = shallowRef<ComposerMentionCandidate>();
  let activeKey = "";
  let pendingKey = "";
  let pendingCandidate: ComposerMentionCandidate | undefined;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;

  function clearSettleTimer() {
    if (settleTimer === undefined) return;
    clearTimeout(settleTimer);
    settleTimer = undefined;
  }

  function clearPendingIntent() {
    clearSettleTimer();
    pendingKey = "";
    pendingCandidate = undefined;
  }

  function startSettleTimer(action: () => void) {
    clearSettleTimer();
    settleTimer = setTimeout(() => {
      settleTimer = undefined;
      action();
    }, COMPOSER_HOVER_MENTION_HOLD_MS);
  }

  function clear() {
    clearPendingIntent();
    activeKey = "";
    candidate.value = undefined;
    recentCandidate.value = undefined;
  }

  function cancel(key?: string) {
    if (!key) {
      scheduleClear();
      return;
    }
    if (key === pendingKey) {
      clearPendingIntent();
      scheduleClear();
      return;
    }
    if (key !== activeKey) return;
    if (pendingKey) return;
    scheduleClear();
  }

  function scheduleClear() {
    pendingKey = "";
    pendingCandidate = undefined;
    if (!candidate.value) {
      clearSettleTimer();
      activeKey = "";
      return;
    }
    startSettleTimer(() => {
      activeKey = "";
      candidate.value = undefined;
    });
  }

  function schedule(key: string, next: ComposerMentionCandidate) {
    if (!key) return;
    if (key === activeKey && candidate.value) {
      clearPendingIntent();
      candidate.value = next;
      recentCandidate.value = next;
      return;
    }
    pendingKey = key;
    pendingCandidate = next;
    startSettleTimer(() => {
      if (!pendingKey || !pendingCandidate) return;
      activeKey = pendingKey;
      candidate.value = pendingCandidate;
      recentCandidate.value = pendingCandidate;
      pendingKey = "";
      pendingCandidate = undefined;
    });
  }

  return { candidate, recentCandidate, schedule, cancel, clear, dispose: clear };
}

export function provideComposerHoverMentionController() {
  const controller = createComposerHoverMentionController();
  provide(composerHoverMentionControllerKey, controller);
  onBeforeUnmount(controller.dispose);
  return controller;
}

export function useComposerHoverMentionController() {
  return inject(composerHoverMentionControllerKey, undefined);
}

export function useInstanceHoverMention(source: string) {
  const controller = useComposerHoverMentionController();
  const key = (id: string) => composerHoverMentionKey(source, id);
  let activeId: string | undefined;
  function cancel() {
    if (activeId) controller?.cancel(key(activeId));
    activeId = undefined;
  }
  onBeforeUnmount(cancel);
  return {
    enter(instance: InstanceMentionSource) {
      activeId = instance.id;
      controller?.schedule(key(instance.id), instanceMentionCandidate(instance));
    },
    cancel,
  };
}

export function composerHoverMentionKey(source: string, ...parts: string[]) {
  return [source, ...parts].join(":");
}

export type HoverMentionListEntry<T> = { key: string; candidate: T; hovered: boolean };

export function hoverMentionListEntries<T extends Pick<ComposerMentionCandidate, "kind" | "path">>(
  candidates: readonly T[],
  hovered: T | undefined,
): HoverMentionListEntry<T>[] {
  const entries = candidates.map((candidate) => ({ key: mentionCandidateKey(candidate), candidate, hovered: false }));
  return hovered
    ? [{ key: `hover\u0000${mentionCandidateKey(hovered)}`, candidate: hovered, hovered: true }, ...entries]
    : entries;
}

export function composerHoverMentionSupported(
  candidate: ComposerMentionCandidate,
  context: AiSessionMentionContext | undefined,
) {
  if (!context || !supportsAiSessionMentionReferenceKind(context.mentions, candidate.kind)) return false;
  if (candidate.kind === "ai-session") {
    const parsed = parseAiSessionResourceMentionPath("ai-session", candidate.path);
    if (!parsed) return false;
    if (context.kind === "session" && parsed.instanceId === context.instanceId && parsed.resourceId === context.sessionId) return false;
  }
  if (candidate.kind === "terminal") {
    const parsed = parseAiSessionResourceMentionPath("terminal", candidate.path);
    if (!parsed || parsed.instanceId !== context.instanceId) return false;
  }
  if (candidate.kind === "browser-tab") {
    const parsed = parseAiSessionBrowserTargetMentionPath(candidate.path);
    if (!parsed || parsed.instanceId !== context.instanceId) return false;
  }
  return true;
}

export function aiSessionHoverMentionCandidate(input: {
  instanceId: string;
  instanceName?: string;
  session: AiSessionSummary;
}): ComposerMentionCandidate | undefined {
  const id = input.session.id.trim();
  const cwd = input.session.cwd.trim();
  if (!id || !cwd) return undefined;
  const path = resourceMentionPath("ai-session", input.instanceId, id);
  if (!path) return undefined;
  const name = truncate(input.session.title?.trim() || input.session.userPrompt?.trim() || input.session.summary?.trim() || id, 240);
  const description = truncate([
    input.instanceName?.trim() || input.instanceId,
    input.session.agent,
  ].filter(Boolean).join(" · "), AI_SESSION_RESOURCE_MENTION_DESCRIPTION_MAX_LENGTH);
  const parsedStatus = AiSessionResourceMentionStatusSchema.safeParse(input.session.status);
  return {
    kind: "ai-session",
    name,
    ...(description ? { description } : {}),
    path,
    status: parsedStatus.success ? parsedStatus.data : "unknown",
    cwd,
    ...(input.session.summary?.trim() ? { summary: truncate(input.session.summary.trim(), AI_SESSION_RESOURCE_MENTION_SUMMARY_MAX_LENGTH) } : {}),
  };
}

export function searchAiSessionMentionCandidates(
  instances: readonly Pick<InstanceWithAiSessions, "id" | "name" | "aiSessions">[],
  currentInstanceId: string,
  query: string,
) {
  const search = query.trim().toLowerCase();
  return instances.flatMap((instance) => instance.aiSessions.sessions.flatMap((session) => {
    if (isAiSessionSideChat(session)) return [];
    const candidate = aiSessionHoverMentionCandidate({ instanceId: instance.id, instanceName: instance.name, session });
    if (!candidate || (search && ![candidate.name, candidate.description, instance.id, session.cwd, session.status, session.phase, session.summary]
      .some((value) => value?.toLowerCase().includes(search)))) return [];
    return [{ candidate, currentInstance: instance.id === currentInstanceId, updatedAt: session.updatedAt }];
  })).sort((left, right) => (
    Date.parse(right.updatedAt) - Date.parse(left.updatedAt)
    || Number(right.currentInstance) - Number(left.currentInstance)
    || left.candidate.path.localeCompare(right.candidate.path)
  )).slice(0, search ? AI_SESSION_RESOURCE_MENTION_MAX_CANDIDATES : 5).map(({ candidate }) => candidate);
}

export function terminalTabMentionCandidate(instanceId: string, tab: SessionTab | undefined) {
  if (tab?.kind !== "terminal") return undefined;
  return terminalHoverMentionCandidate({
    instanceId,
    sessionId: typeof tab.source?.id === "string" ? tab.source.id : tab.key,
    appId: typeof tab.source?.appId === "string" ? tab.source.appId : tab.label,
    label: tab.label,
    title: tab.title,
    status: tab.status,
    source: tab.source,
  });
}

export function terminalHoverMentionCandidate(input: {
  instanceId: string;
  sessionId: string;
  appId: string;
  label?: string;
  title?: string;
  status?: string;
  source?: Record<string, unknown>;
}): ComposerMentionCandidate | undefined {
  if (normalizeAppSessionStatus(input.status) !== "running") return undefined;
  const id = input.sessionId.trim();
  const appId = input.appId.trim();
  const cwd = appSessionCwd(input.source);
  if (!id || !appId || !cwd) return undefined;
  const path = resourceMentionPath("terminal", input.instanceId, id);
  if (!path) return undefined;
  return {
    kind: "terminal",
    name: truncate(input.title?.trim() || input.label?.trim() || appId, 240),
    description: truncate(appId, AI_SESSION_RESOURCE_MENTION_DESCRIPTION_MAX_LENGTH),
    path,
    status: "running" as AiSessionResourceMentionStatus,
    cwd,
  };
}

export function browserTargetHoverMentionCandidate(input: {
  instanceId: string;
  targetId: string;
  title?: string;
  url?: string;
  pageHost: "renderer-webview" | "main-page-pool";
}): ComposerMentionCandidate | undefined {
  const targetId = input.targetId.trim();
  if (!targetId) return undefined;
  let path: string;
  try {
    path = createAiSessionBrowserTargetMentionPath(input.instanceId, targetId);
  } catch {
    return undefined;
  }
  const url = input.url?.trim() || "about:blank";
  return {
    kind: "browser-tab",
    name: truncate(input.title?.trim() || urlHostname(url) || targetId, 240),
    description: truncate(`${input.pageHost} · ${url}`, AI_SESSION_RESOURCE_MENTION_DESCRIPTION_MAX_LENGTH),
    path,
    targetId,
    url,
    status: "ready",
    pageHost: input.pageHost,
  };
}

function resourceMentionPath(kind: "terminal" | "ai-session", instanceId: string, resourceId: string) {
  try {
    return createAiSessionResourceMentionPath(kind, instanceId, resourceId);
  } catch {
    return undefined;
  }
}

function appSessionCwd(source: Record<string, unknown> | undefined) {
  const workspace = objectRecord(source?.workspace);
  const tty = objectRecord(source?.tty);
  const launch = objectRecord(source?.launch);
  return stringValue(workspace?.cwd) || stringValue(tty?.cwd) || stringValue(launch?.cwd);
}

function urlHostname(value: string) {
  try {
    return new URL(value).hostname;
  } catch {
    return "";
  }
}

function objectRecord(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function stringValue(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function truncate(value: string, maxLength: number) {
  const characters = Array.from(value);
  return characters.length <= maxLength ? value : characters.slice(0, maxLength).join("");
}
