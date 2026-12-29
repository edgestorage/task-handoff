import {
  ThMiniAppChangeEventSchema,
  ThMiniAppSettingsSchema,
  ThMiniAppSnapshotChangedEventSchema,
  type ThMiniAppChangeEvent,
  type ThMiniAppRecord,
  type ThMiniAppSettingsUpdateInput,
  type ThMiniAppSnapshot,
} from "@task-handoff/protocol/th-mini-apps";

export type ThMiniAppEventApplyResult =
  | { state: "applied"; snapshot: ThMiniAppSnapshot }
  | { state: "ignored"; snapshot: ThMiniAppSnapshot }
  | { state: "gap" };

function orderedApps(apps: ThMiniAppRecord[]) {
  return apps.sort((left, right) => (
    right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id)
  ));
}

/** Applies one authoritative event only when its per-instance revision is contiguous. */
export function applyThMiniAppChangeToSnapshot(
  snapshot: ThMiniAppSnapshot,
  input: ThMiniAppChangeEvent,
): ThMiniAppEventApplyResult {
  const event = ThMiniAppChangeEventSchema.parse(input);
  if (event.instanceId !== snapshot.instanceId) return { state: "gap" };
  if (event.revision <= snapshot.revision) return { state: "ignored", snapshot };
  if (event.revision !== snapshot.revision + 1) return { state: "gap" };
  if (event.type !== "deleted" && !event.app) return { state: "gap" };

  let apps = snapshot.apps.filter((app) => app.id !== event.appId);
  if (event.type !== "deleted" && event.app) apps.push(event.app);
  apps = orderedApps(apps);
  return {
    state: "applied",
    snapshot: {
      ...snapshot,
      revision: event.revision,
      apps,
      temporaryAppCount: apps.filter((app) => app.retention === "temporary").length,
    },
  };
}

/** Replays a contiguous event page; any gap requires an authoritative snapshot. */
export function applyThMiniAppEventPage(
  snapshot: ThMiniAppSnapshot,
  events: readonly ThMiniAppChangeEvent[],
): ThMiniAppEventApplyResult {
  let current = snapshot;
  for (const event of events) {
    const applied = applyThMiniAppChangeToSnapshot(current, event);
    if (applied.state === "gap") return applied;
    current = applied.snapshot;
  }
  return { state: "applied", snapshot: current };
}

export function applyThMiniAppSettingsToSnapshot(
  snapshot: ThMiniAppSnapshot,
  input: ThMiniAppSettingsUpdateInput,
): ThMiniAppSnapshot {
  return {
    ...snapshot,
    settings: ThMiniAppSettingsSchema.parse({ ...snapshot.settings, ...input }),
  };
}

export function parseThMiniAppSnapshotSignal(payload: unknown) {
  const parsed = ThMiniAppSnapshotChangedEventSchema.safeParse(payload);
  return parsed.success ? parsed.data : undefined;
}

export function parseThMiniAppChange(payload: unknown) {
  const parsed = ThMiniAppChangeEventSchema.safeParse(payload);
  return parsed.success ? parsed.data : undefined;
}
