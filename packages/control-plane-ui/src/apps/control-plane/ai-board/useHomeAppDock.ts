import { computed, ref, shallowReactive, watch } from "vue";
import { isAiSessionSideChat } from "@task-handoff/protocol/ai-sessions";
import type { AiSessionSummary } from "../../../api/types";
import type { SessionTab } from "../useInstanceSessions";

export function homeAppDockKey(owner: string, instanceId: string, tab: SessionTab | undefined) {
  if (!instanceId || !tab) return undefined;
  if (tab.kind === "embedded-browser") {
    const page = tab.source?.pageKey;
    return typeof page === "string" && page ? JSON.stringify([owner, instanceId, "page", page]) : undefined;
  }
  if (tab.kind === "th-mini-app") return JSON.stringify([owner, instanceId, "mini-app", tab.key]);
  if (!["terminal", "browser", "app", "logs"].includes(tab.kind)) return undefined;
  return JSON.stringify([owner, instanceId, "app", tab.key]);
}

const prefix = "task-handoff:home-app-dock:";
export type HomeDockCreation = { storyId?: string; cwdFolderId?: string; agent?: string };

export function useHomeAppDock(input: {
  key: () => string | undefined;
  sessions: () => readonly AiSessionSummary[];
  source: () => string | undefined;
  storage: () => Pick<Storage, "getItem" | "setItem">;
}) {
  const drawerOpen = ref(false);
  const choices = shallowReactive(new Map<string, string>());
  const drafts = shallowReactive(new Map<string, HomeDockCreation>());
  const creation = computed(() => drafts.get(input.key() || ""));
  const creating = shallowReactive(new Map<string, { superseded: boolean }>());
  const sessions = computed(() => input.sessions().filter((session) => !isAiSessionSideChat(session)));
  const sessionId = computed(() => {
    const key = input.key();
    if (!key) return undefined;
    const id = choices.get(key) ?? input.source();
    return id && sessions.value.some((session) => session.id === id) ? id : undefined;
  });

  function restore(key: string) {
    try {
      const stored = input.storage().getItem(prefix + key);
      if (stored === null) choices.delete(key);
      else choices.set(key, stored);
    } catch {
      return;
    }
  }

  watch(input.key, (key) => {
    drawerOpen.value = false;
    if (key) restore(key);
  }, { immediate: true, flush: "sync" });

  function onStorage(event: Pick<StorageEvent, "key">) {
    for (const [pendingKey, request] of creating) {
      if (event.key === null || event.key === prefix + pendingKey) request.superseded = true;
    }
    const key = input.key();
    if (key && (event.key === null || event.key === prefix + key)) restore(key);
  }

  function remember(key: string, id: string) {
    choices.set(key, id);
    try {
      input.storage().setItem(prefix + key, id);
    } catch {
      return;
    }
  }

  function select(id = "", defaults?: HomeDockCreation) {
    const key = input.key();
    if (!key || (id && !sessions.value.some((session) => session.id === id))) return;
    const request = creating.get(key);
    if (request) request.superseded = true;
    if (!id && defaults) drafts.set(key, defaults);
    else drafts.delete(key);
    remember(key, id);
    drawerOpen.value = false;
  }

  function beginCreation() {
    const key = input.key();
    if (!key || creating.has(key)) return;
    const previous = choices.get(key);
    const request = { superseded: false };
    creating.set(key, request);
    return (id?: string) => {
      if (creating.get(key) !== request) return;
      creating.delete(key);
      if (!id || request.superseded) return;
      restore(key);
      if (choices.get(key) === previous) {
        drafts.delete(key);
        remember(key, id);
      }
    };
  }

  const pending = computed(() => creating.has(input.key() || ""));
  return { drawerOpen, sessions, sessionId, creation, select, beginCreation, pending, onStorage };
}
