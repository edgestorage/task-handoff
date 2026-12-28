import { computed, reactive, ref, watch, type ComputedRef } from "vue";
import type { InstanceWithAiSessions } from "../../../api/types";
import {
  activeStoryResourceKey,
  aiSessionResourceContextKey,
  instanceAppResourceRefs,
  repositoryResourcesForContext,
  storyResourceKey,
  upsertAiSessionRepositoryResource,
  type StoryRepositoryResourceRef,
  type StoryEmbeddedBrowserResourceRef,
  type StoryThMiniAppCatalogResourceRef,
  type StoryThMiniAppResourceRef,
  type StoryResourceRef,
  type StoryRemoteDesktopResourceRef,
  type StorySideChatResourceRef,
} from "./storyResources.ts";
import { reorderStoryResourceKeys, type StoryResourceDropPlacement } from "./storyResourceOrder.ts";
import { createBrowserUuid } from "../../../lib/random-id.ts";
import type { BrowserPageSurface } from "../instance-detail/browserPageTabs.ts";
import { normalizeBrowserFaviconUrl } from "../shared/browserFavicon.ts";
import { orderedResourceTabs, TabOpeners } from "../shared/resourceTabOrder.ts";
import { STORY_RESOURCE_STORY_TAB_KEY } from "./storyResourceTabs.ts";

export const STORY_RESOURCE_SIDEBAR_MIN_WIDTH = 320;
export const STORY_RESOURCE_SIDEBAR_DEFAULT_WIDTH = 420;
const VISIBILITY_STORAGE_KEY = "task-handoff.control-plane.story-resources.visible-by-ai-session";
const WIDTH_STORAGE_KEY = "task-handoff.control-plane.story-resources.width";
const OVERLAY_WIDTH_STORAGE_KEY = "task-handoff.control-plane.story-resources.overlay-width";

export function normalizeStoryResourceSidebarWidth(value: unknown) {
  const width = typeof value === "number" ? value : Number(value);
  return Number.isFinite(width)
    ? Math.max(STORY_RESOURCE_SIDEBAR_MIN_WIDTH, width)
    : STORY_RESOURCE_SIDEBAR_DEFAULT_WIDTH;
}

function storedRecord(key: string) {
  try {
    const value: unknown = JSON.parse(window.localStorage?.getItem(key) || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function storedWidth(key: string, fallback = STORY_RESOURCE_SIDEBAR_DEFAULT_WIDTH) {
  try {
    const value = window.localStorage?.getItem(key);
    return value === null || value === undefined ? fallback : normalizeStoryResourceSidebarWidth(value);
  } catch {
    return fallback;
  }
}

export function useStoryResourceSidebar(input: {
  aiSessionId: ComputedRef<string>;
  instanceId: ComputedRef<string>;
  instances: ComputedRef<InstanceWithAiSessions[]>;
  compactShellMode?: ComputedRef<boolean>;
}) {
  const storedVisibleByAiSession = storedRecord(VISIBILITY_STORAGE_KEY);
  const visibleByAiSession = reactive<Record<string, boolean>>(Object.fromEntries(
    Object.entries(storedVisibleByAiSession).filter((entry): entry is [string, boolean] => Boolean(entry[0]) && typeof entry[1] === "boolean"),
  ));
  const width = ref(storedWidth(WIDTH_STORAGE_KEY));
  const overlayWidth = ref(storedWidth(OVERLAY_WIDTH_STORAGE_KEY, width.value));
  const repositoryByAiSession = reactive<Record<string, StoryRepositoryResourceRef[]>>({});
  const browserByAiSession = reactive<Record<string, StoryEmbeddedBrowserResourceRef[]>>({});
  const thMiniAppByAiSession = reactive<Record<string, StoryThMiniAppResourceRef[]>>({});
  const thMiniAppCatalogByAiSession = reactive<Record<string, StoryThMiniAppCatalogResourceRef>>({});
  const browserPageKeyByResource = reactive<Record<string, string>>({});
  const desktopByAiSession = reactive<Record<string, StoryRemoteDesktopResourceRef>>({});
  const sideChatByAiSession = reactive<Record<string, StorySideChatResourceRef[]>>({});
  const pendingSideChatKeys = reactive(new Set<string>());
  const activeByAiSession = reactive<Record<string, string>>({});
  const pendingAppByAiSession = new Map<string, { key: string; created: boolean }>();
  const orderByAiSession = reactive<Record<string, string[]>>({});
  const openersByAiSession = new Map<string, TabOpeners>();
  const contextKey = computed(() => aiSessionResourceContextKey(input.instanceId.value, input.aiSessionId.value));
  const compactContextKey = computed(() => input.compactShellMode?.value ? contextKey.value : "");
  const presentation = ref<"sidebar" | "story" | "resource" | "new-tab">("story");
  const fullscreen = computed(() => Boolean(compactContextKey.value) && presentation.value !== "sidebar");
  const storyTabActive = computed(() => fullscreen.value && presentation.value === "story");
  const visible = computed({
    get: () => Boolean(contextKey.value && visibleByAiSession[contextKey.value]),
    set(value: boolean) {
      if (contextKey.value) visibleByAiSession[contextKey.value] = value;
    },
  });
  const panelVisible = computed(() => fullscreen.value || visible.value);

  function showStory() {
    if (fullscreen.value) presentation.value = "story";
  }

  watch(compactContextKey, showStory, { flush: "sync" });

  function toggleFullscreen() {
    if (!compactContextKey.value) return;
    if (fullscreen.value) presentation.value = "sidebar";
    else if (!visible.value) presentation.value = "story";
    else presentation.value = activeKey.value ? "resource" : "new-tab";
  }

  function collapse() {
    if (fullscreen.value) showStory();
    else visible.value = false;
  }

  const unorderedResources = computed<StoryResourceRef[]>(() => {
    const aiSessionId = input.aiSessionId.value;
    const instanceId = input.instanceId.value;
    if (!aiSessionId || !instanceId) return [];
    return [
      ...instanceAppResourceRefs(instanceId, input.instances.value),
      ...(thMiniAppByAiSession[contextKey.value] || []),
      ...(thMiniAppCatalogByAiSession[contextKey.value] ? [thMiniAppCatalogByAiSession[contextKey.value]!] : []),
      ...repositoryResourcesForContext(contextKey.value, repositoryByAiSession),
      ...(browserByAiSession[contextKey.value] || []),
      ...(desktopByAiSession[contextKey.value] ? [desktopByAiSession[contextKey.value]!] : []),
      ...(sideChatByAiSession[contextKey.value] || []),
    ];
  });
  const resources = computed(() => orderedResourceTabs(unorderedResources.value, orderByAiSession[contextKey.value] || [], storyResourceKey));
  const openers = computed(() => {
    const key = contextKey.value;
    const targets = openersByAiSession.get(key) ?? new TabOpeners();
    openersByAiSession.set(key, targets);
    return targets;
  });

  const activeKey = computed({
    get() {
      const resourceContextKey = contextKey.value;
      const current = activeByAiSession[resourceContextKey];
      return resourceContextKey ? activeStoryResourceKey(current, resources.value, orderByAiSession[resourceContextKey], openers.value.get(current)) : "";
    },
    set(key: string) {
      const resourceContextKey = contextKey.value;
      if (!resourceContextKey) return;
      if (key === "") {
        pendingAppByAiSession.delete(resourceContextKey);
        openers.value.remember("", storyTabActive.value ? STORY_RESOURCE_STORY_TAB_KEY : activeKey.value);
      } else if (key !== activeKey.value) openers.value.forget(key);
      activate(key);
    },
  });
  function activate(key: string) {
    if (key && !resources.value.some((resource) => storyResourceKey(resource) === key)) return;
    activeByAiSession[contextKey.value] = key;
    if (fullscreen.value) presentation.value = key ? "resource" : "new-tab";
  }

  function closeNewTab() {
    const target = openers.value.get("");
    openers.value.forget("");
    if (target === STORY_RESOURCE_STORY_TAB_KEY && fullscreen.value) return showStory();
    if (target && resources.value.some((resource) => storyResourceKey(resource) === target)) return activate(target);
    const last = resources.value.at(-1);
    if (last) activate(storyResourceKey(last));
    else collapse();
  }
  const activeResource = computed(() => resources.value.find((resource) => storyResourceKey(resource) === activeKey.value));
  const displayedResource = computed(() => panelVisible.value && !storyTabActive.value ? activeResource.value : undefined);
  watch(activeKey, (key) => {
    if (!key && presentation.value === "resource") showStory();
  });

  watch([contextKey, unorderedResources], ([resourceContextKey]) => {
    if (!resourceContextKey) return;
    const nextOrder = resources.value.map(storyResourceKey);
    const currentOrder = orderByAiSession[resourceContextKey] || [];
    const pending = pendingAppByAiSession.get(resourceContextKey);
    const pendingResource = pending && resources.value.find((resource) => storyResourceKey(resource) === pending.key);
    if (pending && pendingResource) {
      pendingAppByAiSession.delete(resourceContextKey);
      select(pendingResource, pending.created);
    } else if (activeKey.value) activeByAiSession[resourceContextKey] = activeKey.value;
    else if (activeByAiSession[resourceContextKey]) delete activeByAiSession[resourceContextKey];
    if (nextOrder.length !== currentOrder.length || nextOrder.some((key, index) => key !== currentOrder[index])) {
      orderByAiSession[resourceContextKey] = nextOrder;
      openers.value.prune([...nextOrder, STORY_RESOURCE_STORY_TAB_KEY]);
    }
  }, { immediate: true, flush: "sync" });
  watch(visibleByAiSession, (value) => {
    try { window.localStorage?.setItem(VISIBILITY_STORAGE_KEY, JSON.stringify(value)); } catch { /* Local storage is optional. */ }
  }, { deep: true });
  watch(width, (value) => {
    try { window.localStorage?.setItem(WIDTH_STORAGE_KEY, String(normalizeStoryResourceSidebarWidth(value))); } catch { /* Local storage is optional. */ }
  });
  watch(overlayWidth, (value) => {
    try { window.localStorage?.setItem(OVERLAY_WIDTH_STORAGE_KEY, String(normalizeStoryResourceSidebarWidth(value))); } catch { /* Local storage is optional. */ }
  });

  function belongsToCurrentAiSession(resource: StoryResourceRef) {
    return resource.instanceId === input.instanceId.value
      && (resource.kind === "app-session"
        || (resource.kind === "side-chat"
          ? resource.parentAiSessionId === input.aiSessionId.value
          : resource.aiSessionId === input.aiSessionId.value));
  }

  function select(resource: StoryResourceRef, created = false) {
    const resourceContextKey = contextKey.value;
    if (!resourceContextKey || !belongsToCurrentAiSession(resource)) return;
    const key = storyResourceKey(resource);
    if (created) {
      openers.value.remember(key, activeKey.value || openers.value.get(""));
      activate(key);
    } else activeKey.value = key;
    if (!fullscreen.value) visible.value = true;
  }

  function openRepository(resource: StoryRepositoryResourceRef) {
    if (!belongsToCurrentAiSession(resource)) return;
    const current = repositoryByAiSession[contextKey.value] || [];
    const next = upsertAiSessionRepositoryResource(current, resource);
    repositoryByAiSession[contextKey.value] = next;
    select(resource, next.length > current.length);
  }

  function removeRepository(resource: StoryRepositoryResourceRef) {
    const resourceContextKey = aiSessionResourceContextKey(resource.instanceId, resource.aiSessionId);
    if (resourceContextKey !== contextKey.value) return;
    const key = storyResourceKey(resource);
    repositoryByAiSession[resourceContextKey] = (repositoryByAiSession[resourceContextKey] || []).filter((candidate) => storyResourceKey(candidate) !== key);
  }

  function openBrowserForAiSession(
    instanceId: string,
    aiSessionId: string,
    initialUrl?: string,
    options: { title?: string; creationRef?: string } = {},
  ) {
    if (!instanceId || !aiSessionId) return undefined;
    const resource: StoryEmbeddedBrowserResourceRef = {
      kind: "embedded-browser",
      aiSessionId,
      instanceId,
      browserTabId: `story-browser:${createBrowserUuid()}`,
      ...(options.creationRef ? { creationRef: options.creationRef } : {}),
      ...(options.title?.trim() ? { title: options.title.trim().slice(0, 120) } : {}),
      status: initialUrl ? "loading" : "running",
      ...(initialUrl ? { initialUrl } : {}),
    };
    const resourceContextKey = aiSessionResourceContextKey(instanceId, aiSessionId);
    browserByAiSession[resourceContextKey] = [...(browserByAiSession[resourceContextKey] || []), resource];
    // A page opened by another Agent belongs in that Session's sidebar, but it
    // must not steal the current Story selection from the person using the app.
    if (resourceContextKey === contextKey.value) select(resource, true);
    return resource;
  }

  function openBrowser(instanceId: string, initialUrl?: string, options: { title?: string; creationRef?: string } = {}) {
    const aiSessionId = input.aiSessionId.value;
    if (!aiSessionId || instanceId !== input.instanceId.value) return;
    openBrowserForAiSession(instanceId, aiSessionId, initialUrl, options);
  }

  function openThMiniApp(instanceId: string, appId: string) {
    const aiSessionId = input.aiSessionId.value;
    if (!aiSessionId || instanceId !== input.instanceId.value || !appId) return;
    const resource = { kind: "th-mini-app" as const, instanceId, aiSessionId, appId };
    const resourceContextKey = aiSessionResourceContextKey(instanceId, aiSessionId);
    const current = thMiniAppByAiSession[resourceContextKey] || [];
    const created = !current.some((candidate) => candidate.appId === appId);
    if (created) {
      thMiniAppByAiSession[resourceContextKey] = [...current, resource];
    }
    select(resource, created);
  }

  function removeThMiniApp(resource: StoryThMiniAppResourceRef) {
    const resourceContextKey = aiSessionResourceContextKey(resource.instanceId, resource.aiSessionId);
    const key = storyResourceKey(resource);
    thMiniAppByAiSession[resourceContextKey] = (thMiniAppByAiSession[resourceContextKey] || [])
      .filter((candidate) => storyResourceKey(candidate) !== key);
  }

  function openThMiniAppCatalog(instanceId: string, aiSessionId: string) {
    if (!aiSessionId || aiSessionId !== input.aiSessionId.value || instanceId !== input.instanceId.value) return;
    const resource: StoryThMiniAppCatalogResourceRef = { kind: "th-mini-app-catalog", instanceId, aiSessionId };
    const created = !thMiniAppCatalogByAiSession[contextKey.value];
    thMiniAppCatalogByAiSession[contextKey.value] = resource;
    select(resource, created);
  }

  function removeThMiniAppCatalog(resource: StoryThMiniAppCatalogResourceRef) {
    delete thMiniAppCatalogByAiSession[aiSessionResourceContextKey(resource.instanceId, resource.aiSessionId)];
  }

  /**
   * Opens an existing page host as a new Story resource tab. The resource owns
   * its own browserTabId while `browserPageKeyByResource` keeps the live page
   * host identity, so no <webview> is recreated during the move.
   */
  function openBrowserPageForAiSession(
    instanceId: string,
    aiSessionId: string,
    pageKey: string,
    metadata: { title?: string; status?: string; faviconUrl?: string; initialUrl?: string; currentUrl?: string; creationRef?: string } = {},
  ) {
    if (!instanceId || !aiSessionId || !pageKey) return undefined;
    const resource: StoryEmbeddedBrowserResourceRef = {
      kind: "embedded-browser",
      aiSessionId,
      instanceId,
      browserTabId: `story-browser:${createBrowserUuid()}`,
      ...browserMetadataFields(metadata),
      status: metadata.status?.trim() || "running",
    };
    const resourceContextKey = aiSessionResourceContextKey(instanceId, aiSessionId);
    browserPageKeyByResource[storyResourceKey(resource)] = pageKey;
    browserByAiSession[resourceContextKey] = [...(browserByAiSession[resourceContextKey] || []), resource];
    if (resourceContextKey === contextKey.value) select(resource, true);
    return resource;
  }

  function browserResourceKeyOf(resource: StoryEmbeddedBrowserResourceRef) {
    return storyResourceKey(resource);
  }

  function browserPageKeyOf(resource: StoryEmbeddedBrowserResourceRef) {
    const key = browserResourceKeyOf(resource);
    return browserPageKeyByResource[key] || key;
  }

  function allBrowserResourceList() {
    return Object.values(browserByAiSession).flat();
  }

  function browserResourceForPage(pageKey: string) {
    return allBrowserResourceList().find((resource) => browserPageKeyOf(resource) === pageKey);
  }

  function browserMetadataFields(resource: { title?: string; status?: string; faviconUrl?: string; initialUrl?: string; currentUrl?: string; creationRef?: string }) {
    return {
      ...(resource.title ? { title: resource.title } : {}),
      ...(resource.status ? { status: resource.status } : {}),
      ...(resource.faviconUrl ? { faviconUrl: resource.faviconUrl } : {}),
      ...(resource.initialUrl ? { initialUrl: resource.initialUrl } : {}),
      ...(resource.currentUrl ? { currentUrl: resource.currentUrl } : {}),
      ...(resource.creationRef ? { creationRef: resource.creationRef } : {}),
    };
  }

  function updateBrowserPage(pageKey: string, patch: { title?: string; url?: string; status?: string; faviconUrl?: string }) {
    const resource = browserResourceForPage(pageKey);
    if (!resource) return false;
    updateBrowser(resource, patch);
    return true;
  }

  function updateBrowser(resource: StoryEmbeddedBrowserResourceRef, patch: { title?: string; url?: string; status?: string; faviconUrl?: string }) {
    const resourceContextKey = aiSessionResourceContextKey(resource.instanceId, resource.aiSessionId);
    const current = browserByAiSession[resourceContextKey] || [];
    const index = current.findIndex((candidate) => candidate.browserTabId === resource.browserTabId && candidate.instanceId === resource.instanceId);
    if (index < 0) return;
    const next = [...current];
    const updated: StoryEmbeddedBrowserResourceRef = {
      ...next[index]!,
      ...(patch.title?.trim() ? { title: patch.title.trim().slice(0, 120) } : {}),
      ...(patch.url?.trim() ? { currentUrl: patch.url.trim().slice(0, 2000) } : {}),
      ...(patch.status?.trim() ? { status: patch.status.trim().slice(0, 40) } : {}),
    };
    if (patch.faviconUrl !== undefined) {
      const faviconUrl = normalizeBrowserFaviconUrl(patch.faviconUrl);
      if (faviconUrl) updated.faviconUrl = faviconUrl;
      else delete updated.faviconUrl;
    }
    next[index] = updated;
    browserByAiSession[resourceContextKey] = next;
  }

  function removeBrowser(resource: StoryEmbeddedBrowserResourceRef) {
    const resourceContextKey = aiSessionResourceContextKey(resource.instanceId, resource.aiSessionId);
    const key = storyResourceKey(resource);
    delete browserPageKeyByResource[key];
    browserByAiSession[resourceContextKey] = (browserByAiSession[resourceContextKey] || []).filter((candidate) => storyResourceKey(candidate) !== key);
  }

  function openRemoteDesktop(instanceId: string, aiSessionId: string) {
    if (!aiSessionId || aiSessionId !== input.aiSessionId.value || instanceId !== input.instanceId.value) return;
    const resource: StoryRemoteDesktopResourceRef = { kind: "remote-desktop", instanceId, aiSessionId };
    const created = !desktopByAiSession[contextKey.value];
    desktopByAiSession[contextKey.value] = resource;
    select(resource, created);
  }

  function removeRemoteDesktop(resource: StoryRemoteDesktopResourceRef) {
    const key = aiSessionResourceContextKey(resource.instanceId, resource.aiSessionId);
    delete desktopByAiSession[key];
  }

  function beginSideChat(instanceId: string, parentAiSessionId: string) {
    if (!parentAiSessionId || parentAiSessionId !== input.aiSessionId.value || instanceId !== input.instanceId.value) return undefined;
    const resource: StorySideChatResourceRef = {
      kind: "side-chat",
      instanceId,
      parentAiSessionId,
      sideChatSessionId: `pending:${createBrowserUuid()}`,
    };
    const resourceContextKey = aiSessionResourceContextKey(instanceId, parentAiSessionId);
    sideChatByAiSession[resourceContextKey] = [...(sideChatByAiSession[resourceContextKey] || []), resource];
    pendingSideChatKeys.add(storyResourceKey(resource));
    select(resource, true);
    return resource;
  }

  function completeSideChat(resource: StorySideChatResourceRef, sideChatSessionId: string) {
    if (!sideChatSessionId || sideChatSessionId.startsWith("pending:")) return false;
    const resourceContextKey = aiSessionResourceContextKey(resource.instanceId, resource.parentAiSessionId);
    const previousKey = storyResourceKey(resource);
    const current = sideChatByAiSession[resourceContextKey] || [];
    const index = current.findIndex((candidate) => storyResourceKey(candidate) === previousKey);
    if (index < 0) return false;
    const nextResource: StorySideChatResourceRef = { ...resource, sideChatSessionId };
    const next = [...current];
    next[index] = nextResource;
    const nextKey = storyResourceKey(nextResource);
    openersByAiSession.get(resourceContextKey)?.replace(previousKey, nextKey);
    orderByAiSession[resourceContextKey] = (orderByAiSession[resourceContextKey] || []).map((key) => key === previousKey ? nextKey : key);
    if (activeByAiSession[resourceContextKey] === previousKey) activeByAiSession[resourceContextKey] = nextKey;
    sideChatByAiSession[resourceContextKey] = next;
    pendingSideChatKeys.delete(previousKey);
    pendingSideChatKeys.add(nextKey);
    return true;
  }

  function failSideChat(resource: StorySideChatResourceRef) {
    const resourceContextKey = aiSessionResourceContextKey(resource.instanceId, resource.parentAiSessionId);
    const key = storyResourceKey(resource);
    const current = sideChatByAiSession[resourceContextKey] || [];
    const next = current.filter((candidate) => storyResourceKey(candidate) !== key);
    if (next.length === current.length) return false;
    sideChatByAiSession[resourceContextKey] = next;
    pendingSideChatKeys.delete(key);
    return true;
  }

  function removeSideChat(resource: StorySideChatResourceRef) {
    const removed = failSideChat(resource);
    if (!removed) pendingSideChatKeys.delete(storyResourceKey(resource));
  }

  function pendingSideChatKeySet() {
    const pending = new Set<string>();
    for (const key of pendingSideChatKeys) {
      const resource = Object.values(sideChatByAiSession).flat().find((candidate) => storyResourceKey(candidate) === key);
      if (!resource) continue;
      const instance = input.instances.value.find((candidate) => candidate.id === resource.instanceId);
      if (!instance?.aiSessions.sessions.some((session) => session.id === resource.sideChatSessionId)) pending.add(key);
    }
    return pending;
  }

  function reconcileSideChats(parentAiSessionId: string, activeSideChatSessionIds: readonly string[]) {
    if (!parentAiSessionId) return;
    const instanceId = input.instanceId.value;
    const resourceContextKey = aiSessionResourceContextKey(instanceId, parentAiSessionId);
    const active = new Set(activeSideChatSessionIds);
    const current = sideChatByAiSession[resourceContextKey] || [];
    const next = current.filter((resource) => (
      resource.sideChatSessionId.startsWith("pending:")
      || pendingSideChatKeys.has(storyResourceKey(resource))
      || active.has(resource.sideChatSessionId)
    ));
    if (next.length === current.length && next.every((resource, index) => resource === current[index])) return;
    sideChatByAiSession[resourceContextKey] = next;
  }

  const allRemoteDesktopResources = computed(() => Object.values(desktopByAiSession));
  const allBrowserResources = computed(() => Object.values(browserByAiSession).flat());
  const browserPageSurfaces = computed<Record<string, BrowserPageSurface[]>>(() => {
    const pages: Record<string, BrowserPageSurface[]> = {};
    for (const resource of allBrowserResources.value) {
      (pages[resource.instanceId] ||= []).push({
        key: browserPageKeyOf(resource),
        ...browserMetadataFields(resource),
      });
    }
    return pages;
  });

  function focusApp(instanceId: string, sessionId: string, created = false) {
    const resourceContextKey = contextKey.value;
    if (!resourceContextKey || instanceId !== input.instanceId.value) return;
    const key = storyResourceKey({ kind: "app-session", instanceId, sessionId });
    const resource = resources.value.find((candidate) => candidate.kind === "app-session" && candidate.instanceId === instanceId && candidate.sessionId === sessionId);
    if (resource) {
      pendingAppByAiSession.delete(resourceContextKey);
      select(resource, created);
      return;
    }
    pendingAppByAiSession.set(resourceContextKey, { key, created });
    if (!fullscreen.value) visible.value = true;
  }

  function reorder(sourceKey: string, targetKey: string, placement: StoryResourceDropPlacement) {
    const resourceContextKey = contextKey.value;
    const keys = resources.value.map(storyResourceKey);
    if (!resourceContextKey) return;
    const nextKeys = reorderStoryResourceKeys(keys, sourceKey, targetKey, placement);
    if (nextKeys !== keys) orderByAiSession[resourceContextKey] = nextKeys;
  }

  return {
    contextKey,
    fullscreen,
    storyTabActive,
    panelVisible,
    displayedResource,
    showStory,
    toggleFullscreen,
    collapse,
    closeNewTab,
    visible,
    width,
    overlayWidth,
    resources,
    activeKey,
    activeResource,
    select,
    openRepository,
    removeRepository,
    openBrowser,
    openThMiniApp,
    removeThMiniApp,
    openThMiniAppCatalog,
    removeThMiniAppCatalog,
    openBrowserForAiSession,
    updateBrowser,
    updateBrowserPage,
    removeBrowser,
    openBrowserPageForAiSession,
    browserPageKeyOf,
    browserResourceForPage,
    browserPageSurfaces,
    allBrowserResources,
    allRemoteDesktopResources,
    openRemoteDesktop,
    removeRemoteDesktop,
    beginSideChat,
    completeSideChat,
    failSideChat,
    removeSideChat,
    reconcileSideChats,
    pendingSideChatKeys: pendingSideChatKeySet,
    focusApp,
    reorder,
  };
}
