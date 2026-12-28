import type { NodeNotificationPage, NodeNotificationQuery } from "@task-handoff/protocol/node-notifications";
import type { ControlPlaneService } from "../application/service.ts";
import { acceptsNotification, notificationSourceKey, type PreferenceHistory } from "./preferences.ts";

type Source = { id: string; nodeId: string };
type Snapshot = Pick<NodeNotificationPage, "revision" | "expiredThrough" | "items">;

export function notificationCenterPages(service: Pick<ControlPlaneService, "notificationPage">, observe: (nodeId: string, id: string, revision: number) => void) {
  const snapshots = new Map<string, Snapshot>();

  async function snapshot({ id, nodeId }: Source) {
    const key = notificationSourceKey(nodeId, id);
    const previous = snapshots.get(key);
    let after = previous?.revision ?? 0;
    let items = previous?.items ?? [];
    for (;;) {
      const page = await service.notificationPage(nodeId, id, { after, limit: 100 });
      const floor = page.expiredThrough ?? 0;
      if (page.revision < after || floor < (previous?.expiredThrough ?? 0)) {
        snapshots.delete(key);
        throw Object.assign(new Error("Notification source changed."), { statusCode: 409 });
      }
      items = items.filter(item => item.revision > floor).concat(page.items);
      after = items.at(-1)?.revision ?? floor;
      if (items.length !== after - floor || (page.hasMore && !page.items.length)) throw new Error("Notification revision gap.");
      if (page.hasMore) continue;
      if (after !== page.revision) throw new Error("Incomplete notification snapshot.");
      const next = { revision: after, expiredThrough: floor, items };
      if ((snapshots.get(key)?.revision ?? 0) <= after) {
        snapshots.delete(key);
        snapshots.set(key, next);
        if (snapshots.size > 64) snapshots.delete(snapshots.keys().next().value!);
      }
      return next;
    }
  }

  return async (source: Source, history: PreferenceHistory, query: NodeNotificationQuery): Promise<NodeNotificationPage> => {
    if (!history.length) {
      const page = await service.notificationPage(source.nodeId, source.id, { view: "center", ...query });
      observe(source.nodeId, source.id, page.revision);
      return page;
    }
    const { items, expiredThrough } = await snapshot(source);
    observe(source.nodeId, source.id, items.at(-1)?.revision ?? expiredThrough);
    // Compatibility for v0.0.83: read-all uses the newest visible item as the shard cursor.
    let revision = expiredThrough;
    const sessions = new Set<string>();
    const supersededRevisions: number[] = [];
    const visible: Snapshot["items"] = [];
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index];
      if (!acceptsNotification(history, source.nodeId, item) || (item.sessionCompletion && sessions.has(item.sessionId))) {
        if (revision > expiredThrough) supersededRevisions.push(item.revision);
        continue;
      }
      if (revision === expiredThrough) revision = item.revision;
      if (item.sessionCompletion) sessions.add(item.sessionId);
      if (query.before !== undefined && item.revision >= query.before) continue;
      if (query.after !== undefined && item.revision <= query.after) continue;
      visible.push(item);
    }
    if (query.after !== undefined) visible.reverse();
    return { revision, expiredThrough, supersededRevisions, items: visible.slice(0, query.limit), hasMore: visible.length > query.limit };
  };
}
