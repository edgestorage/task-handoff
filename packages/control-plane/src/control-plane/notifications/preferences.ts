import { NotificationPreferencesSchema, type NotificationPreferences } from "@task-handoff/protocol/notification-center";
import type { NodeNotificationPage } from "@task-handoff/protocol/node-notifications";

export type NotificationReadScope = { userId: string; nodeId: string; instanceId: string };
export type SourceRevisions = Record<string, number>;
export type PreferenceHistory = (NotificationPreferences & { effectiveAt: string; through: SourceRevisions })[];
type Item = NodeNotificationPage["items"][number];
const defaults = { agent: true, sessionCompletion: true, revision: 0 };

export function notificationSourceKey(nodeId: string, instanceId: string) {
  return JSON.stringify([nodeId, instanceId]);
}

export function currentPreferences(history: PreferenceHistory): NotificationPreferences {
  return NotificationPreferencesSchema.parse(history.at(-1) ?? defaults);
}

export function acceptsNotification(history: PreferenceHistory, nodeId: string, item: Item, delivery = false) {
  const kind = item.sessionCompletion ? "sessionCompletion" : "agent";
  const source = notificationSourceKey(nodeId, item.instanceId);
  const created = Date.parse(item.createdAt);
  for (let index = history.length - 1; index >= 0; index--) {
    const entry = history[index];
    if (delivery && !entry[kind]) return false;
    // An observed revision survives clock skew. Disconnected sources only have the original event's UTC timestamp.
    const through = entry.through[source];
    if (through !== undefined ? item.revision > through : Date.parse(entry.effectiveAt) <= created) return entry[kind];
  }
  return true;
}
