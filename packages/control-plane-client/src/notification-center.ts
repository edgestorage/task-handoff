import type { createControlPlaneAiSessionsApi } from "./ai-sessions.ts";
import { NotificationChangedEvent, NotificationChangedSchema, NotificationExpiredEvent, NotificationExpiredSchema,
  NotificationPolicyChangedEvent, NotificationPolicyChangedSchema } from "@task-handoff/protocol/node-notifications";
import { NotificationPreferencesChangedEvent, NotificationPreferencesChangedSchema, NotificationReadChangedEvent,
  NotificationReadResultSchema, type NotificationPreferences, type NotificationShard } from "@task-handoff/protocol/notification-center";

export type CenterItem = NotificationShard["items"][number] & { instanceId: string; nodeId: string };
type Hint = { type?: string; payload?: unknown; replay?: boolean; scope?: { nodeId?: string; instanceId?: string } };
export type NotificationTarget = Pick<CenterItem, "nodeId" | "instanceId" | "id" | "revision">;
export type SessionView = Pick<CenterItem, "nodeId" | "instanceId" | "sessionId"> & { canRead?: boolean };
export type NotificationPresentationContext = { completionKey?: string; viewed: boolean };

function history(shards: Map<string, NotificationShard>) {
  const sources = [...shards.values()];
  const items = sources.flatMap(({ items, instanceId, nodeId }) => items.map(item => ({ ...item, instanceId, nodeId })))
    .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt) || right.id.localeCompare(left.id));
  const unread = sources.reduce((sum, shard) => sum + Math.max(0, shard.revision - shard.readRevision), 0);
  return { items, unread, hasMore: sources.some(shard => shard.hasMore) };
}

function sessionKey({ nodeId, instanceId, sessionId }: SessionView) {
  return JSON.stringify([nodeId, instanceId, sessionId]);
}

function completionKey(item: CenterItem) {
  return item.sessionCompletion ? sessionKey(item) : undefined;
}

type PreferencesApi = Pick<ReturnType<typeof createControlPlaneAiSessionsApi>, "notifications" | "notificationPreferences" | "updateNotificationPreferences">;

export function createNotificationPreferences(api: PreferencesApi) {
  let state = { value: undefined as NotificationPreferences | undefined, busy: false, failed: false };
  const listeners = new Set<() => void>();
  let controller: AbortController | undefined;
  function update(change: Partial<typeof state>) {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  }
  function commit(value?: NotificationPreferences) {
    if (value && value.revision >= (state.value?.revision ?? 0)) update({ value });
  }
  function reset() {
    controller?.abort();
    controller = undefined;
    update({ value: undefined, failed: false, busy: false });
  }
  async function refresh() {
    const signal = (controller ??= new AbortController()).signal;
    try {
      const value = state.value ? await api.notificationPreferences(signal) : (await api.notifications({ limit: 1 }, signal)).preferences;
      if (!signal.aborted) { commit(value); update({ failed: false }); }
    } catch {
      if (!signal.aborted) update({ failed: true });
    }
  }
  async function change(kind: "agent" | "sessionCompletion", enabled: boolean) {
    if (!state.value || state.busy || state.value[kind] === enabled) return;
    const { revision, agent, sessionCompletion } = state.value;
    const signal = (controller ??= new AbortController()).signal;
    update({ busy: true, failed: false });
    try {
      const result = await api.updateNotificationPreferences({ agent, sessionCompletion, expectedRevision: revision, [kind]: enabled }, signal);
      if (!signal.aborted) commit(result);
    } catch {
      if (!signal.aborted) await refresh();
      if (!signal.aborted) update({ failed: true });
    } finally {
      if (!signal.aborted) update({ busy: false });
    }
  }
  function applyEvent(event: Hint) {
    if (event.type !== NotificationPreferencesChangedEvent) return false;
    const { revision } = NotificationPreferencesChangedSchema.parse(event.payload);
    if (revision > (state.value?.revision ?? 0)) void refresh();
    return true;
  }
  return { snapshot: () => state, reset, commit, refresh, change, applyEvent, subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  } };
}

export function createNotificationCenter(
  api: PreferencesApi & Pick<ReturnType<typeof createControlPlaneAiSessionsApi>, "readNotification" | "readAllNotifications">,
  present?: (item: CenterItem, context: NotificationPresentationContext) => Promise<boolean>,
  dismissDesktop?: (target: NotificationTarget) => void,
  bannersEnabled = () => true,
  viewedSessionsChanged?: (keys: string[]) => void,
) {
  const views = new Set<SessionView>();
  const preferences = createNotificationPreferences(api);
  let shards = new Map<string, NotificationShard>();
  let pending: NotificationTarget[] = [];
  const listeners = new Set<() => void>();
  let state = {
    ...history(shards), banners: [] as CenterItem[], policyVersions: {} as Record<string, number>,
    loading: false, failed: false, partial: false, readAllFailed: false, expanded: false,
  };
  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }
  function update(change: Partial<typeof state>) {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  }
  function setShards(next: Map<string, NotificationShard>) {
    shards = next;
    update({ ...history(shards), banners: banners() });
  }
  function setPending(targets: NotificationTarget[]) {
    pending = targets;
    update({ banners: banners() });
  }
  const hinted = new Map<string, number>();
  let presentation = 0;
  let controller: AbortController | undefined;
  let scopedInstance: string | undefined;
  let queue = Promise.resolve();
  function resolve({ nodeId, instanceId, id, revision }: NotificationTarget) {
    const shard = shards.get(instanceId);
    if (shard?.nodeId !== nodeId) return;
    const item = shard.items.find((entry) => entry.id === id && entry.revision === revision);
    return item && { ...item, nodeId, instanceId };
  }
  const banners = () => pending.flatMap((target) => {
    const item = resolve(target);
    return item && !item.read ? [item] : [];
  });

  function dismiss(item: CenterItem) {
    setPending(pending.filter((entry) => entry.nodeId !== item.nodeId || entry.instanceId !== item.instanceId || entry.id !== item.id));
  }

  function clearBanners() {
    presentation++;
    setPending([]);
  }

  function setExpanded(value: boolean) {
    update({ expanded: value });
    clearBanners();
  }

  function clearData() {
    preferences.reset();
    controller?.abort();
    controller = undefined;
    hinted.clear();
    pending = [];
    scopedInstance = undefined;
    queue = Promise.resolve();
    shards = new Map();
    update({ ...history(shards), banners: [], policyVersions: {}, loading: false, failed: false, partial: false, readAllFailed: false });
  }

  function reset() {
    setExpanded(false);
    clearData();
  }

  function enqueue(operation: (signal: AbortSignal) => Promise<void>) {
    const signal = controller?.signal;
    if (!signal) return Promise.resolve();
    queue = queue.then(async () => {
      if (signal.aborted) return;
      update({ loading: true });
      try {
        await operation(signal);
      } catch {
        if (!signal.aborted) update({ failed: true });
      } finally {
        if (!signal.aborted) update({ loading: false });
      }
    });
    return queue;
  }

  function recover(instanceId?: string) {
    clearData();
    scopedInstance = instanceId;
    controller = new AbortController();
    return enqueue(async (signal) => {
      const next = new Map<string, NotificationShard>();
      let cursor: string | undefined;
      let unavailable = false;
      do {
        const page = await api.notifications({ instanceId, cursor }, signal);
        if (signal.aborted) return;
        preferences.commit(page.preferences);
        for (const shard of page.shards) next.set(shard.instanceId, shard);
        unavailable ||= page.unavailable.length > 0;
        if (cursor && page.nextCursor && page.nextCursor <= cursor) throw new Error("Invalid notification cursor.");
        cursor = page.nextCursor;
      } while (cursor);
      update({ partial: unavailable });
      setShards(next);
      for (const view of views) await readViewedCompletions(view, signal);
    });
  }

  function replace(shard: NotificationShard) {
    setShards(new Map(shards).set(shard.instanceId, shard));
  }

  async function sync(instanceId: string, mode: "latest" | "earlier" | "delta", signal: AbortSignal) {
    let current = shards.get(instanceId);
    do {
      const before = mode === "earlier" ? current?.items.at(-1)?.revision : undefined;
      const after = mode === "delta" ? current?.revision : undefined;
      const [page] = (await api.notifications({ instanceId, before, after }, signal)).shards;
      if (signal.aborted) return;
      if (!page || page.instanceId !== instanceId) throw new Error("Missing notification shard.");
      if (!current || mode === "latest") { replace(page); return; }
      if (current.nodeId !== page.nodeId || page.revision < current.revision
        || (page.expiredThrough ?? 0) !== (current.expiredThrough ?? 0)) {
        return sync(instanceId, "latest", signal);
      }
      if (mode === "earlier") {
        if (page.revision !== current.revision || page.readRevision !== current.readRevision) return sync(instanceId, "latest", signal);
        replace({ ...current, items: [...current.items, ...page.items], hasMore: page.hasMore });
        return;
      }
      const revision = page.hasMore ? page.items.at(-1)?.revision ?? current.revision : page.revision;
      if (revision === current.revision && page.hasMore) throw new Error("Empty notification delta.");
      if (page.items.some((item, index) => item.revision <= (page.items[index - 1]?.revision ?? after!))) return sync(instanceId, "latest", signal);
      const completed = new Set(page.items.filter(item => item.sessionCompletion).map(item => item.sessionId));
      const replaced = current.items.filter(item => item.sessionCompletion && completed.has(item.sessionId));
      const excluded = revision - current.revision - page.items.length;
      if (excluded < 0 || page.readRevision !== current.readRevision + excluded + replaced.filter(item => !item.read).length) return sync(instanceId, "latest", signal);
      const retained = current.items.filter(item => !replaced.includes(item));
      current = { ...current, revision, readRevision: page.readRevision, items: [...page.items].reverse().concat(retained) };
      for (const item of replaced) dismissDesktop?.({ nodeId: current.nodeId, instanceId, id: item.id, revision: item.revision });
      replace(current);
      if (!page.hasMore) return;
    } while (!signal.aborted);
  }

  function earlier() {
    return enqueue(async (signal) => {
      for (const shard of shards.values()) {
        if (signal.aborted) return;
        if (shard.hasMore) await sync(shard.instanceId, "earlier", signal);
      }
    });
  }

  async function applyRead(instanceId: string, id: string, revision: number, signal: AbortSignal, through?: number) {
    const shard = shards.get(instanceId);
    if (shard && dismissDesktop) {
      for (const item of shard.items) {
        if (!item.read && (through === undefined ? item.id === id : item.revision <= through)) {
          dismissDesktop({ nodeId: shard.nodeId, instanceId, id: item.id, revision: item.revision });
        }
      }
    }
    if (shard && revision <= shard.readRevision) return;
    if (shard && through !== undefined && through <= shard.revision
      && (!shard.hasMore || (shard.items.at(-1)?.revision ?? Infinity) <= through)) {
      const unread = shard.items.filter(item => !item.read && item.revision > through).length;
      if (unread === shard.revision - revision) {
        replace({ ...shard, readRevision: revision,
          items: shard.items.map(item => item.revision <= through ? { ...item, read: true } : item) });
        return;
      }
    }
    if (!shard || through !== undefined || revision !== shard.readRevision + 1) return sync(instanceId, "latest", signal);
    replace({ ...shard, readRevision: revision, items: shard.items.map((item) => item.id === id ? { ...item, read: true } : item) });
  }

  async function readItem(item: CenterItem, signal: AbortSignal) {
    if (item.read || resolve(item)?.read) return;
    const result = await api.readNotification({ notificationId: item.id, revision: item.revision, instanceId: item.instanceId }, signal);
    if (!signal.aborted) await applyRead(item.instanceId, result.notificationId, result.readRevision, signal);
  }

  function read(item: CenterItem) {
    return enqueue(signal => readItem(item, signal));
  }

  function viewSession(view: SessionView) {
    views.add(view);
    viewedSessionsChanged?.(Array.from(views, sessionKey));
    const key = sessionKey(view);
    for (const item of state.banners) if (completionKey(item) === key) dismiss(item);
    void enqueue(signal => readViewedCompletions(view, signal));
    return () => {
      if (views.delete(view)) viewedSessionsChanged?.(Array.from(views, sessionKey));
    };
  }

  async function readViewedCompletions(view: SessionView, signal: AbortSignal, after?: number) {
    if (view.canRead === false) return;
    const { instanceId, nodeId, sessionId } = view;
    while (!signal.aborted && views.has(view)) {
      const shard = shards.get(instanceId);
      if (!shard || shard.nodeId !== nodeId || shard.readRevision >= shard.revision) return;
      const unread = shard.items.filter(item => !item.read);
      for (const item of unread) {
        if (signal.aborted || !views.has(view)) return;
        if (after !== undefined && item.revision <= after) break;
        if (!item.sessionCompletion || item.sessionId !== sessionId) continue;
        try {
          await readItem({ ...item, nodeId, instanceId }, signal);
        } catch {
          if (!signal.aborted) update({ failed: true });
        }
      }
      if (after !== undefined || !shard.hasMore || unread.length >= shard.revision - shard.readRevision || signal.aborted || !views.has(view)) return;
      const before = shard.items.at(-1)?.revision;
      if (!before) return;
      await sync(instanceId, "earlier", signal);
      if ((shards.get(instanceId)?.items.at(-1)?.revision ?? before) >= before) return;
    }
  }

  function readAll() {
    const targets = [...shards.values()].filter((shard) => shard.readRevision < shard.revision);
    return enqueue(async (signal) => {
      update({ readAllFailed: false });
      for (const { instanceId, nodeId, items } of targets) {
        if (signal.aborted) return;
        const current = shards.get(instanceId);
        if (current?.nodeId !== nodeId || current.readRevision === current.revision) continue;
        const latest = items[0];
        if (!latest) { update({ readAllFailed: true }); continue; }
        const revision = latest.revision;
        try {
          const result = await api.readAllNotifications({ instanceId, revision, notificationId: latest.id }, signal);
          if (signal.aborted) return;
          await applyRead(instanceId, result.notificationId, result.readRevision, signal, revision);
        } catch {
          if (!signal.aborted) update({ readAllFailed: true });
        }
      }
    });
  }

  function applyEvent(event: Hint) {
    if (controller && preferences.applyEvent(event)) return true;
    const { instanceId, nodeId } = event.scope ?? {};
    if (!nodeId) return false;
    if (event.type === NotificationPolicyChangedEvent) {
      const { revision } = NotificationPolicyChangedSchema.parse(event.payload);
      update({ policyVersions: { ...state.policyVersions, [nodeId]: Math.max(revision, state.policyVersions[nodeId] ?? 0) } });
      return true;
    }
    if (!controller || !instanceId || (scopedInstance && instanceId !== scopedInstance)) return false;
    if (event.type === NotificationReadChangedEvent) {
      const { notificationId, readRevision, throughRevision } = NotificationReadResultSchema.parse(event.payload);
      void enqueue((signal) => applyRead(instanceId, notificationId, readRevision, signal, throughRevision));
      return true;
    }
    if (event.type === NotificationExpiredEvent) {
      const { expiredThrough } = NotificationExpiredSchema.parse(event.payload);
      void enqueue(async (signal) => {
        const current = shards.get(instanceId);
        if (current?.nodeId !== nodeId || (current.expiredThrough ?? 0) >= expiredThrough) return;
        const key = JSON.stringify([nodeId, instanceId]);
        if (!hinted.has(key)) hinted.set(key, current.revision);
        await sync(instanceId, "latest", signal);
      });
      return true;
    }
    if (event.type !== NotificationChangedEvent) return false;
    const { revision, notificationId } = NotificationChangedSchema.parse(event.payload);
    const source = JSON.stringify([nodeId, instanceId]);
    const snapshot = shards.get(instanceId);
    const previousHint = hinted.get(source) ?? (snapshot?.nodeId === nodeId ? snapshot.revision : 0);
    const live = !event.replay && revision > previousHint;
    const showBanner = bannersEnabled() && !state.expanded;
    const openAtArrival = [...views];
    const epoch = presentation;
    hinted.set(source, Math.max(previousHint, revision));
    void enqueue(async (signal) => {
      const previous = shards.get(instanceId);
      if (!previous || previous.nodeId !== nodeId) await sync(instanceId, "latest", signal);
      else if (revision > previous.revision) await sync(instanceId, "delta", signal);
      for (const view of views) {
        if (view.nodeId === nodeId && view.instanceId === instanceId) {
          await readViewedCompletions(view, signal, previous?.nodeId === nodeId ? previous.revision : 0);
        }
      }
      if (signal.aborted || !live) return;
      const target = { nodeId, instanceId, id: notificationId, revision };
      const item = resolve(target);
      if (!item || item.read) return;
      const key = completionKey(item);
      const viewed = () => key !== undefined && [...openAtArrival, ...views].some(view => sessionKey(view) === key);
      if (present && await present(item, { completionKey: key, viewed: viewed() }).catch(() => false)) return;
      if (signal.aborted || !showBanner || epoch !== presentation) return;
      if (viewed()) return;
      setPending([...pending.slice(-2), target]);
    });
    return true;
  }

  return { snapshot: () => state, preferences, subscribe, setExpanded, clearBanners, dismiss, read, readAll, earlier, reset, recover, applyEvent, resolve, viewSession };
}
