import { computed, shallowRef, ref } from "vue";
import type { createControlPlaneAiSessionsApi } from "@task-handoff/control-plane-client";
import { NotificationChangedEvent, NotificationChangedSchema, NotificationPolicyChangedEvent, NotificationPolicyChangedSchema } from "@task-handoff/protocol/node-notifications";
import { NotificationReadChangedEvent, NotificationReadResultSchema, type NotificationShard } from "@task-handoff/protocol/notification-center";

export type CenterItem = NotificationShard["items"][number] & { instanceId: string; nodeId: string };
type Hint = { type?: string; payload?: unknown; replay?: boolean; scope?: { nodeId?: string; instanceId?: string } };
type BannerRef = Pick<CenterItem, "nodeId" | "instanceId" | "id" | "revision">;

export function useNotificationCenter(api: Pick<ReturnType<typeof createControlPlaneAiSessionsApi>, "notifications" | "readNotification" | "readAllNotifications">) {
  const shards = shallowRef(new Map<string, NotificationShard>());
  const policyVersions = ref<Record<string, number>>({});
  const loading = ref(false);
  const failed = ref(false);
  const readAllFailed = ref(false);
  const partial = ref(false);
  const expanded = ref(false);
  const pending = shallowRef<BannerRef[]>([]);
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
  const banners = computed(() => pending.value.flatMap(({ nodeId, instanceId, id, revision }) => {
    const shard = shards.value.get(instanceId);
    if (shard?.nodeId !== nodeId) return [];
    const item = shard.items.find((entry) => entry.id === id && entry.revision === revision);
    return item && !item.read ? [{ ...item, nodeId, instanceId }] : [];
  }));

  function dismiss(item: CenterItem) {
    pending.value = pending.value.filter((entry) => entry.nodeId !== item.nodeId || entry.instanceId !== item.instanceId || entry.id !== item.id);
  }

  function setExpanded(value: boolean) {
    expanded.value = value;
    presentation++;
    pending.value = [];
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
      if (current.nodeId !== page.nodeId || page.readRevision !== current.readRevision || page.revision < current.revision) {
        return sync(instanceId, "latest", signal);
      }
      if (mode === "earlier") {
        replace({ ...current, items: [...current.items, ...page.items], hasMore: page.hasMore });
        return;
      }
      const revision = page.items.at(-1)?.revision ?? current.revision;
      if (revision === current.revision && page.hasMore) throw new Error("Empty notification delta.");
      if (page.items.some((item, index) => item.revision !== after! + index + 1)) return sync(instanceId, "latest", signal);
      current = { ...current, revision, items: [...page.items].reverse().concat(current.items) };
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

  async function applyRead(instanceId: string, id: string, revision: number, signal: AbortSignal) {
    const shard = shards.value.get(instanceId);
    if (shard && revision <= shard.readRevision) return;
    if (!shard || revision !== shard.readRevision + 1) return sync(instanceId, "latest", signal);
    replace({ ...shard, readRevision: revision, items: shard.items.map((item) => item.id === id ? { ...item, read: true } : item) });
  }

  function read(item: CenterItem) {
    return enqueue(async (signal) => {
      if (item.read) return;
      const result = await api.readNotification({ notificationId: item.id, revision: item.revision, instanceId: item.instanceId }, signal);
      if (!signal.aborted) await applyRead(item.instanceId, result.notificationId, result.readRevision, signal);
    });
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
          if (result.readRevision === revision && current.revision === revision) {
            replace({ ...current, readRevision: revision, items: current.items.map((item) => ({ ...item, read: true })) });
          } else {
            await applyRead(instanceId, result.notificationId, result.readRevision, signal);
          }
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
      const { notificationId, readRevision } = NotificationReadResultSchema.parse(event.payload);
      void enqueue((signal) => applyRead(instanceId, notificationId, readRevision, signal));
      return true;
    }
    if (event.type !== NotificationChangedEvent) return false;
    const { revision, notificationId } = NotificationChangedSchema.parse(event.payload);
    const source = JSON.stringify([nodeId, instanceId]);
    const snapshot = shards.value.get(instanceId);
    const previousHint = hinted.get(source) ?? (snapshot?.nodeId === nodeId ? snapshot.revision : 0);
    const show = !event.replay && !expanded.value && revision > previousHint;
    const epoch = presentation;
    hinted.set(source, Math.max(previousHint, revision));
    void enqueue(async (signal) => {
      const previous = shards.value.get(instanceId);
      if (!previous || previous.nodeId !== nodeId) await sync(instanceId, "latest", signal);
      else if (revision > previous.revision) await sync(instanceId, "delta", signal);
      if (signal.aborted || !show || epoch !== presentation) return;
      const shard = shards.value.get(instanceId);
      if (shard?.nodeId !== nodeId || !shard.items.some((item) => item.id === notificationId && item.revision === revision && !item.read)) return;
      pending.value = [...pending.value.slice(-2), { nodeId, instanceId, id: notificationId, revision }];
    });
    return true;
  }

  return { items, unread, hasMore, policyVersions, loading, failed, partial, expanded, setExpanded, banners, dismiss,
    read, readAll, readAllFailed, earlier, reset, recover, applyEvent };
}
