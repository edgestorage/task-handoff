import { computed, inject, shallowRef, ref, watch, type InjectionKey } from "vue";
import { useDocumentVisibility, useWindowFocus } from "@vueuse/core";
import type { createControlPlaneAiSessionsApi } from "@task-handoff/control-plane-client";
import { NotificationChangedEvent, NotificationChangedSchema, NotificationExpiredEvent, NotificationExpiredSchema,
  NotificationPolicyChangedEvent, NotificationPolicyChangedSchema } from "@task-handoff/protocol/node-notifications";
import { NotificationReadChangedEvent, NotificationReadResultSchema, type NotificationShard } from "@task-handoff/protocol/notification-center";

export type CenterItem = NotificationShard["items"][number] & { instanceId: string; nodeId: string };
type Hint = { type?: string; payload?: unknown; replay?: boolean; scope?: { nodeId?: string; instanceId?: string } };
export type NotificationTarget = Pick<CenterItem, "nodeId" | "instanceId" | "id" | "revision">;
type SessionView = Pick<CenterItem, "nodeId" | "instanceId" | "sessionId"> & { canRead?: boolean };
export const notificationSessionViewKey: InjectionKey<(view: SessionView) => () => void> = Symbol("notificationSessionView");

export function useNotificationSessionView(current: () => SessionView | undefined) {
  const viewSession = inject(notificationSessionViewKey, undefined);
  if (!viewSession) return;
  const visibility = useDocumentVisibility();
  const focused = useWindowFocus();
  const view = computed(() => {
    const session = current();
    return session && { ...session, canRead: focused.value && visibility.value === "visible" && session.canRead !== false };
  });
  watch([() => view.value?.nodeId, () => view.value?.instanceId, () => view.value?.sessionId, () => view.value?.canRead],
    (_, _previous, onCleanup) => {
      if (view.value) onCleanup(viewSession(view.value));
    }, { immediate: true, flush: "post" });
}

function matchesCompletion(view: SessionView, item: CenterItem) {
  return item.sessionCompletion && view.nodeId === item.nodeId && view.instanceId === item.instanceId && view.sessionId === item.sessionId;
}

export function useNotificationCenter(
  api: Pick<ReturnType<typeof createControlPlaneAiSessionsApi>, "notifications" | "readNotification" | "readAllNotifications">,
  present?: (item: CenterItem) => Promise<boolean>,
  dismissDesktop?: (target: NotificationTarget) => void,
  bannersEnabled = ref(true),
) {
  const views = new Set<SessionView>();
  const shards = shallowRef(new Map<string, NotificationShard>());
  const policyVersions = ref<Record<string, number>>({});
  const loading = ref(false);
  const failed = ref(false);
  const readAllFailed = ref(false);
  const partial = ref(false);
  const expanded = ref(false);
  const pending = shallowRef<NotificationTarget[]>([]);
  const hinted = new Map<string, number>();
  let presentation = 0;
  let controller: AbortController | undefined;
  let scopedInstance: string | undefined;
  let queue = Promise.resolve();
  const items = computed(() => [...shards.value.values()].flatMap(({ items, instanceId, nodeId }) =>
    items.map((item) => ({ ...item, instanceId, nodeId })))
    .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt) || right.id.localeCompare(left.id)));
  const unread = computed(() => [...shards.value.values()].reduce((sum, shard) => sum + Math.max(0, shard.revision - shard.readRevision), 0));
  const hasMore = computed(() => [...shards.value.values()].some((shard) => shard.hasMore));
  function resolve({ nodeId, instanceId, id, revision }: NotificationTarget) {
    const shard = shards.value.get(instanceId);
    if (shard?.nodeId !== nodeId) return;
    const item = shard.items.find((entry) => entry.id === id && entry.revision === revision);
    return item && { ...item, nodeId, instanceId };
  }
  const banners = computed(() => pending.value.flatMap((target) => {
    const item = resolve(target);
    return item && !item.read ? [item] : [];
  }));

  function dismiss(item: CenterItem) {
    pending.value = pending.value.filter((entry) => entry.nodeId !== item.nodeId || entry.instanceId !== item.instanceId || entry.id !== item.id);
  }

  function clearBanners() {
    presentation++;
    pending.value = [];
  }

  watch(bannersEnabled, clearBanners, { flush: "sync" });

  function setExpanded(value: boolean) {
    expanded.value = value;
    clearBanners();
  }

  function clearData() {
    controller?.abort();
    controller = undefined;
    hinted.clear();
    pending.value = [];
    scopedInstance = undefined;
    queue = Promise.resolve();
    shards.value = new Map();
    policyVersions.value = {};
    loading.value = failed.value = partial.value = readAllFailed.value = false;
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
      loading.value = true;
      try {
        await operation(signal);
      } catch {
        if (!signal.aborted) failed.value = true;
      } finally {
        if (!signal.aborted) loading.value = false;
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
        for (const shard of page.shards) next.set(shard.instanceId, shard);
        unavailable ||= page.unavailable.length > 0;
        if (cursor && page.nextCursor && page.nextCursor <= cursor) throw new Error("Invalid notification cursor.");
        cursor = page.nextCursor;
      } while (cursor);
      partial.value = unavailable;
      shards.value = next;
      for (const view of views) await readViewedCompletions(view, signal);
    });
  }

  function replace(shard: NotificationShard) {
    shards.value = new Map(shards.value).set(shard.instanceId, shard);
  }

  async function sync(instanceId: string, mode: "latest" | "earlier" | "delta", signal: AbortSignal) {
    let current = shards.value.get(instanceId);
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
      const revision = page.items.at(-1)?.revision ?? current.revision;
      if (revision === current.revision && page.hasMore) throw new Error("Empty notification delta.");
      if (page.items.some((item, index) => item.revision !== after! + index + 1)) return sync(instanceId, "latest", signal);
      const completed = new Set(page.items.filter(item => item.sessionCompletion).map(item => item.sessionId));
      const replaced = current.items.filter(item => item.sessionCompletion && completed.has(item.sessionId));
      if (page.readRevision !== current.readRevision + replaced.filter(item => !item.read).length) return sync(instanceId, "latest", signal);
      const retained = current.items.filter(item => !replaced.includes(item));
      current = { ...current, revision, readRevision: page.readRevision, items: [...page.items].reverse().concat(retained) };
      for (const item of replaced) dismissDesktop?.({ nodeId: current.nodeId, instanceId, id: item.id, revision: item.revision });
      replace(current);
      if (!page.hasMore) return;
    } while (!signal.aborted);
  }

  function earlier() {
    return enqueue(async (signal) => {
      for (const shard of shards.value.values()) {
        if (signal.aborted) return;
        if (shard.hasMore) await sync(shard.instanceId, "earlier", signal);
      }
    });
  }

  async function applyRead(instanceId: string, id: string, revision: number, signal: AbortSignal, through?: number) {
    const shard = shards.value.get(instanceId);
    if (shard && dismissDesktop) {
      for (const item of shard.items) {
        if (!item.read && (through === undefined ? item.id === id : item.revision <= through)) {
          dismissDesktop({ nodeId: shard.nodeId, instanceId, id: item.id, revision: item.revision });
        }
      }
    }
    if (shard && revision <= shard.readRevision) return;
    if (shard && through === shard.revision && revision === shard.revision) {
      replace({ ...shard, readRevision: revision, items: shard.items.map((item) => ({ ...item, read: true })) });
      return;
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
    for (const item of banners.value) if (matchesCompletion(view, item)) dismiss(item);
    void enqueue(signal => readViewedCompletions(view, signal));
    return () => views.delete(view);
  }

  async function readViewedCompletions(view: SessionView, signal: AbortSignal, after?: number) {
    if (view.canRead === false) return;
    const { instanceId, nodeId, sessionId } = view;
    while (!signal.aborted && views.has(view)) {
      const shard = shards.value.get(instanceId);
      if (!shard || shard.nodeId !== nodeId || shard.readRevision >= shard.revision) return;
      const unread = shard.items.filter(item => !item.read);
      for (const item of unread) {
        if (signal.aborted || !views.has(view)) return;
        if (after !== undefined && item.revision <= after) break;
        if (!item.sessionCompletion || item.sessionId !== sessionId) continue;
        try {
          await readItem({ ...item, nodeId, instanceId }, signal);
        } catch {
          if (!signal.aborted) failed.value = true;
        }
      }
      if (after !== undefined || !shard.hasMore || unread.length >= shard.revision - shard.readRevision || signal.aborted || !views.has(view)) return;
      const before = shard.items.at(-1)?.revision;
      if (!before) return;
      await sync(instanceId, "earlier", signal);
      if ((shards.value.get(instanceId)?.items.at(-1)?.revision ?? before) >= before) return;
    }
  }

  function readAll() {
    const targets = [...shards.value.values()].filter((shard) => shard.readRevision < shard.revision);
    return enqueue(async (signal) => {
      readAllFailed.value = false;
      for (const { instanceId, nodeId, revision, items } of targets) {
        if (signal.aborted) return;
        const current = shards.value.get(instanceId);
        if (current?.nodeId !== nodeId || current.readRevision === current.revision) continue;
        const latest = items[0];
        if (!latest || latest.revision !== revision) { readAllFailed.value = true; continue; }
        try {
          const result = await api.readAllNotifications({ instanceId, revision, notificationId: latest.id }, signal);
          if (signal.aborted) return;
          await applyRead(instanceId, result.notificationId, result.readRevision, signal, revision);
        } catch {
          if (!signal.aborted) readAllFailed.value = true;
        }
      }
    });
  }

  function applyEvent(event: Hint) {
    const { instanceId, nodeId } = event.scope ?? {};
    if (!nodeId || !controller) return false;
    if (event.type === NotificationPolicyChangedEvent) {
      const { revision } = NotificationPolicyChangedSchema.parse(event.payload);
      policyVersions.value[nodeId] = Math.max(revision, policyVersions.value[nodeId] ?? 0);
      return true;
    }
    if (!instanceId || (scopedInstance && instanceId !== scopedInstance)) return false;
    if (event.type === NotificationReadChangedEvent) {
      const { notificationId, readRevision, throughRevision } = NotificationReadResultSchema.parse(event.payload);
      void enqueue((signal) => applyRead(instanceId, notificationId, readRevision, signal, throughRevision));
      return true;
    }
    if (event.type === NotificationExpiredEvent) {
      const { expiredThrough } = NotificationExpiredSchema.parse(event.payload);
      void enqueue(async (signal) => {
        const current = shards.value.get(instanceId);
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
    const snapshot = shards.value.get(instanceId);
    const previousHint = hinted.get(source) ?? (snapshot?.nodeId === nodeId ? snapshot.revision : 0);
    const live = !event.replay && revision > previousHint;
    const showBanner = bannersEnabled.value && !expanded.value;
    const openAtArrival = [...views];
    const epoch = presentation;
    hinted.set(source, Math.max(previousHint, revision));
    void enqueue(async (signal) => {
      const previous = shards.value.get(instanceId);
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
      if (present && await present(item).catch(() => false)) return;
      if (signal.aborted || !showBanner || epoch !== presentation) return;
      if (item.sessionCompletion && [...openAtArrival, ...views].some(view => matchesCompletion(view, item))) return;
      pending.value = [...pending.value.slice(-2), target];
    });
    return true;
  }

  return { items, unread, hasMore, policyVersions, loading, failed, partial, expanded, setExpanded, banners, dismiss,
    read, readAll, readAllFailed, earlier, reset, recover, applyEvent, resolve, viewSession };
}
