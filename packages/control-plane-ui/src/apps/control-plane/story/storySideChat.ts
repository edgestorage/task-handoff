import {
  isAiSessionRootSession,
  isAiSessionSideChat,
  type AiSessionSideChatCreateResult,
  type AiSessionSideChatList,
  type AiSessionSideChatSummary,
  type AiSessionSummary,
} from "@task-handoff/protocol/ai-sessions";
import type { InstanceWithAiSessions } from "../../../api/types";
import type { StoryResourceRef, StorySideChatResourceRef } from "./storyResources";

export const STORY_SIDE_CHAT_AUTHORITY_TIMEOUT_MS = 5_000;

export type StorySideChatExpectation = Pick<
  AiSessionSideChatCreateResult,
  "aiSessionId" | "providerSessionId" | "parentAiSessionId"
>;

export function storySideChatParent(
  instance: InstanceWithAiSessions | undefined,
  parentAiSessionId: string,
) {
  return instance?.aiSessions.sessions.find((session) => (
    session.id === parentAiSessionId && isAiSessionRootSession(session)
  ));
}

export function storySideChatAvailable(
  instance: InstanceWithAiSessions | undefined,
  parentAiSessionId: string,
) {
  return storySideChatParent(instance, parentAiSessionId)?.actions?.sideChat?.ephemeral === true;
}

export function storySideChatTabNumber(
  resources: readonly StoryResourceRef[],
  resource: StorySideChatResourceRef,
) {
  let number = 0;
  for (const candidate of resources) {
    if (candidate.kind !== "side-chat") continue;
    number += 1;
    if (candidate.parentAiSessionId === resource.parentAiSessionId
      && candidate.instanceId === resource.instanceId
      && candidate.sideChatSessionId === resource.sideChatSessionId) {
      return number;
    }
  }
  return number;
}

export function matchingAuthoritativeSideChat(
  instance: InstanceWithAiSessions | undefined,
  expected: StorySideChatExpectation,
) {
  return instance?.aiSessions.sessions.find((session) => (
    session.id === expected.aiSessionId
    && session.providerSessionId === expected.providerSessionId
    && isAiSessionSideChat(session)
  ));
}

export function matchingActiveSideChat(
  list: AiSessionSideChatList,
  expected: StorySideChatExpectation,
): AiSessionSideChatSummary | undefined {
  return list.items.find((item) => (
    item.aiSessionId === expected.aiSessionId
    && item.providerSessionId === expected.providerSessionId
    && item.parentAiSessionId === expected.parentAiSessionId
  ));
}

export async function waitForAuthoritativeSideChat(input: {
  read: () => AiSessionSummary | undefined;
  subscribe: (notify: () => void) => () => void;
  timeoutMs?: number;
}): Promise<AiSessionSummary | undefined> {
  const initial = input.read();
  if (initial) return initial;

  const timeoutMs = input.timeoutMs ?? STORY_SIDE_CHAT_AUTHORITY_TIMEOUT_MS;
  return await new Promise((resolve) => {
    let stop = () => undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const finish = (summary: AiSessionSummary | undefined) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      stop();
      resolve(summary);
    };
    stop = input.subscribe(() => {
      const summary = input.read();
      if (summary) finish(summary);
    });
    timer = setTimeout(() => finish(undefined), timeoutMs);
    if (settled) stop();
    else {
      const summary = input.read();
      if (summary) finish(summary);
    }
  });
}

export async function resolveCreatedStorySideChat(input: {
  expected: StorySideChatExpectation;
  readAuthoritative: () => AiSessionSummary | undefined;
  subscribeAuthoritative: (notify: () => void) => () => void;
  listActive: () => Promise<AiSessionSideChatList>;
  timeoutMs?: number;
}): Promise<AiSessionSummary | AiSessionSideChatSummary | undefined> {
  const authoritative = await waitForAuthoritativeSideChat({
    read: input.readAuthoritative,
    subscribe: input.subscribeAuthoritative,
    timeoutMs: input.timeoutMs,
  });
  if (authoritative) return authoritative;
  return matchingActiveSideChat(await input.listActive(), input.expected);
}
