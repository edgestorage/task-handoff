import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { computed, ref } from "vue";
import type { AiSessionSideChatList, AiSessionSummary } from "@task-handoff/protocol/ai-sessions";
import type { InstanceWithAiSessions } from "../src/api/types";
import { closeStoryResourceTarget, storyResourceKey } from "../src/apps/control-plane/story/storyResources.ts";
import { useStoryResourceSidebar } from "../src/apps/control-plane/story/useStoryResourceSidebar.ts";
import {
  matchingActiveSideChat,
  resolveCreatedStorySideChat,
  storySideChatAvailable,
  storySideChatTabNumber,
  waitForAuthoritativeSideChat,
} from "../src/apps/control-plane/story/storySideChat.ts";

const parentId = "parent-session";
const parentProviderId = "parent-thread";
const instanceId = "instance-1";

test("Chinese side chat labels use the product name 侧边聊天", () => {
  const locale = fs.readFileSync(new URL("../src/i18n/locales/zh-CN/stories.ts", import.meta.url), "utf8");
  assert.match(locale, /sideChat: "侧边聊天"/);
  assert.match(locale, /sideChatNumbered: "侧边聊天 \{count\}"/);
  assert.match(locale, /sideChatStarting: "正在启动侧边聊天…"/);
  assert.match(locale, /sideChatUnavailable: "此侧边聊天已不可用"/);
  assert.match(locale, /sideChatCreateFailed: "无法启动侧边聊天。"/);
  assert.match(locale, /sideChatCreateTimeout: "侧边聊天未能及时就绪，请重试。"/);
  assert.match(locale, /sideChatDeleteFailed: "无法关闭侧边聊天。"/);
  assert.doesNotMatch(locale, /侧聊/);
});

function parentSession(sideChat = true): AiSessionSummary {
  return {
    id: parentId,
    providerSessionId: parentProviderId,
    storyId: "story-1",
    agent: "codex",
    status: "idle",
    updatedAt: "2026-12-05T00:00:00.000Z",
    actions: sideChat ? { sideChat: { ephemeral: true } } : {},
  } as unknown as AiSessionSummary;
}

function sideChatSession(id: string, providerSessionId = `thread-${id}`): AiSessionSummary {
  return {
    id,
    providerSessionId,
    storyId: "story-1",
    agent: "codex",
    status: "idle",
    updatedAt: "2026-12-05T00:00:01.000Z",
    lineage: { kind: "side-chat", parentProviderSessionId: parentProviderId },
  } as unknown as AiSessionSummary;
}

function instance(sessions: AiSessionSummary[]): InstanceWithAiSessions {
  return {
    id: instanceId,
    name: "Instance",
    nodeId: "node-1",
    apps: { sessions: [] },
    aiSessions: {
      sessions,
      runningCount: 0,
      waitingCount: 0,
      staleCount: 0,
      updatedAt: "2026-12-05T00:00:00.000Z",
    },
  } as unknown as InstanceWithAiSessions;
}

function sidebar(currentInstance: InstanceWithAiSessions) {
  const instances = ref([currentInstance]);
  return useStoryResourceSidebar({
    aiSessionId: computed(() => parentId),
    instanceId: computed(() => instanceId),
    instances: computed(() => instances.value),
  });
}

test("creating a side chat selects its resource without switching the Story parent session", () => {
  const parent = parentSession();
  const state = sidebar(instance([parent]));
  const pending = state.beginSideChat(instanceId, parentId);

  assert.ok(pending);
  assert.equal(state.activeResource.value?.kind, "side-chat");
  assert.equal(parent.id, parentId);
  assert.equal(state.resources.value.filter((resource) => resource.kind === "side-chat").length, 1);
});

test("multiple side chat tabs receive stable one-based numbering", () => {
  const state = sidebar(instance([parentSession()]));
  const first = state.beginSideChat(instanceId, parentId);
  const second = state.beginSideChat(instanceId, parentId);
  assert.ok(first && second);

  state.completeSideChat(first, "side-a");
  state.completeSideChat(second, "side-b");
  const sideChats = state.resources.value.filter((resource) => resource.kind === "side-chat");

  assert.equal(sideChats.length, 2);
  assert.equal(storySideChatTabNumber(state.resources.value, sideChats[0]!), 1);
  assert.equal(storySideChatTabNumber(state.resources.value, sideChats[1]!), 2);
});

test("pending side chat is replaced only after its authoritative identity is known", () => {
  const state = sidebar(instance([parentSession(), sideChatSession("side-a")]));
  const pending = state.beginSideChat(instanceId, parentId);
  assert.ok(pending);
  assert.equal(state.pendingSideChatKeys().size, 1);

  assert.equal(state.completeSideChat(pending, "side-a"), true);
  assert.equal(state.resources.value.some((resource) => resource.kind === "side-chat" && resource.sideChatSessionId === "side-a"), true);
  assert.equal(state.pendingSideChatKeys().size, 0);
});

test("create failure removes the pending tab", () => {
  const state = sidebar(instance([parentSession()]));
  const pending = state.beginSideChat(instanceId, parentId);
  assert.ok(pending);

  assert.equal(state.failSideChat(pending), true);
  assert.equal(state.resources.value.some((resource) => resource.kind === "side-chat"), false);
});

test("authority wait resolves from a matching snapshot or times out, then active-list is the single fallback", async () => {
  const summary = sideChatSession("side-a");
  let notify = () => undefined;
  let authoritative: AiSessionSummary | undefined;
  const waiting = waitForAuthoritativeSideChat({
    read: () => authoritative,
    subscribe: (callback) => { notify = callback; return () => undefined; },
    timeoutMs: 50,
  });
  authoritative = summary;
  notify();
  assert.equal(await waiting, summary);

  let listCalls = 0;
  const missed = await resolveCreatedStorySideChat({
    expected: { aiSessionId: "side-a", providerSessionId: "thread-side-a", parentAiSessionId: parentId },
    readAuthoritative: () => undefined,
    subscribeAuthoritative: () => () => undefined,
    timeoutMs: 1,
    listActive: async () => {
      listCalls += 1;
      return { items: [] };
    },
  });
  assert.equal(missed, undefined);
  assert.equal(listCalls, 1);
});

test("active-list fallback matches both session identities and parent", () => {
  const list: AiSessionSideChatList = {
    items: [{
      aiSessionId: "side-a",
      providerSessionId: "thread-side-a",
      parentAiSessionId: parentId,
      status: "idle",
      updatedAt: "2026-12-05T00:00:01.000Z",
    }],
  };
  assert.ok(matchingActiveSideChat(list, {
    aiSessionId: "side-a",
    providerSessionId: "thread-side-a",
    parentAiSessionId: parentId,
  }));
  assert.equal(matchingActiveSideChat(list, {
    aiSessionId: "side-a",
    providerSessionId: "different-thread",
    parentAiSessionId: parentId,
  }), undefined);
});

test("closing a real side chat calls delete immediately and a failed delete keeps the tab", async () => {
  const state = sidebar(instance([parentSession(), sideChatSession("side-a")]));
  const pending = state.beginSideChat(instanceId, parentId);
  assert.ok(pending);
  state.completeSideChat(pending, "side-a");
  const resource = state.resources.value.find((candidate) => candidate.kind === "side-chat");
  assert.ok(resource?.kind === "side-chat");

  let calls = 0;
  const actions = {
    stopAppSession: async () => undefined,
    closeRepository: () => undefined,
    closeEmbeddedBrowser: () => undefined,
    closeRemoteDesktop: () => undefined,
    closeThMiniApp: () => undefined,
    closeSideChat: async () => { calls += 1; },
  };
  await closeStoryResourceTarget(resource, actions);
  assert.equal(calls, 1);

  await assert.rejects(closeStoryResourceTarget(resource, {
    ...actions,
    closeSideChat: async () => { throw new Error("delete failed"); },
  }));
  assert.equal(state.resources.value.some((candidate) => storyResourceKey(candidate) === storyResourceKey(resource)), true);
});

test("a fresh sidebar does not restore side chat tabs", () => {
  const first = sidebar(instance([parentSession(), sideChatSession("side-a")]));
  const pending = first.beginSideChat(instanceId, parentId);
  assert.ok(pending);
  first.completeSideChat(pending, "side-a");

  const reloaded = sidebar(instance([parentSession(), sideChatSession("side-a")]));
  assert.equal(reloaded.resources.value.some((resource) => resource.kind === "side-chat"), false);
});

test("side chat entry is unavailable for unsupported or non-root parents", () => {
  assert.equal(storySideChatAvailable(instance([parentSession(false)]), parentId), false);
  assert.equal(storySideChatAvailable(instance([parentSession(true)]), parentId), true);
  assert.equal(storySideChatAvailable(instance([sideChatSession("side-a")]), "side-a"), false);
});
