import type { NodeNotificationPage } from "@task-handoff/protocol/node-notifications";
import { notificationSourceKey, type NotificationReadScope } from "./preferences.ts";

export type ReadWindow = Pick<NodeNotificationPage, "revision" | "expiredThrough" | "supersededRevisions">;
type VisibleWindow = ReadWindow & { ids: Map<number, string> };
type Source = { nodeId: string; instanceId: string; expiredThrough: number; users: Map<string, VisibleWindow> };

export function notificationReadWindows() {
  const sources = new Map<string, Source>();

  function expire(nodeId: string, instanceId: string, expiredThrough: number) {
    const source = sources.get(notificationSourceKey(nodeId, instanceId));
    if (!source || expiredThrough <= source.expiredThrough) return;
    source.expiredThrough = expiredThrough;
    for (const [userId, window] of source.users) {
      for (const revision of window.ids.keys()) if (revision <= expiredThrough) window.ids.delete(revision);
      if (!window.ids.size) source.users.delete(userId);
    }
  }

  function observe({ nodeId, instanceId, userId }: NotificationReadScope, page: NodeNotificationPage) {
    const key = notificationSourceKey(nodeId, instanceId);
    const source = sources.get(key) ?? { nodeId, instanceId, expiredThrough: 0, users: new Map<string, VisibleWindow>() };
    sources.set(key, source);
    expire(nodeId, instanceId, page.expiredThrough ?? 0);
    const previous = source.users.get(userId);
    const window = previous && previous.revision > page.revision ? previous : {
      revision: page.revision, supersededRevisions: page.supersededRevisions, ids: previous?.ids ?? new Map<number, string>(),
    };
    for (const item of page.items) {
      if (item.revision > source.expiredThrough) window.ids.set(item.revision, item.id);
    }
    for (const revision of window.supersededRevisions ?? []) window.ids.delete(revision);
    if (window.ids.size) source.users.set(userId, window);
    else source.users.delete(userId);
  }

  function lookup({ nodeId, instanceId, userId }: NotificationReadScope, revision: number, notificationId: string): ReadWindow | undefined {
    const source = sources.get(notificationSourceKey(nodeId, instanceId));
    const window = source?.users.get(userId);
    if (!source || !window || window.ids.get(revision) !== notificationId) return;
    return { revision: window.revision, expiredThrough: source.expiredThrough, supersededRevisions: window.supersededRevisions };
  }

  function remove(nodeId: string | undefined, instanceId?: string) {
    for (const [key, source] of sources) {
      if ((!nodeId || source.nodeId === nodeId) && (!instanceId || source.instanceId === instanceId)) sources.delete(key);
    }
  }

  return { observe, lookup, expire, remove };
}
