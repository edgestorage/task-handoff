import {
  MiniAppChangeEventSchema,
  MiniAppSettingsSchema,
  MiniAppSnapshotChangedEventSchema,
  type MiniAppChangeEvent,
  type MiniAppRecord,
  type MiniAppSettingsUpdateInput,
  type MiniAppSnapshot,
} from "@task-handoff/protocol/mini-apps";

export type MiniAppEventApplyResult =
  | { state: "applied"; snapshot: MiniAppSnapshot }
  | { state: "ignored"; snapshot: MiniAppSnapshot }
  | { state: "gap" };

function orderedApps(apps: MiniAppRecord[]) {
  return apps.sort((left, right) => (
    right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id)
  ));
}

/** Applies one authoritative event only when its per-instance revision is contiguous. */
export function applyMiniAppChangeToSnapshot(
  snapshot: MiniAppSnapshot,
  input: MiniAppChangeEvent,
): MiniAppEventApplyResult {
  const event = MiniAppChangeEventSchema.parse(input);
  if (event.instanceId !== snapshot.instanceId) return { state: "gap" };
  if (event.revision <= snapshot.revision) return { state: "ignored", snapshot };
  if (event.revision !== snapshot.revision + 1) return { state: "gap" };
  if (event.type !== "deleted" && !event.app) return { state: "gap" };

  let apps = snapshot.apps.filter((app) => app.id !== event.appId);
  if (event.app) apps.push(event.app);
  apps = orderedApps(apps);
  return {
    state: "applied",
    snapshot: {
      ...snapshot,
      revision: event.revision,
      apps,
      activeAppCount: apps.filter((app) => app.status === "active").length,
    },
  };
}

/** Replays a contiguous event page; any gap requires an authoritative snapshot. */
export function applyMiniAppEventPage(
  snapshot: MiniAppSnapshot,
  events: readonly MiniAppChangeEvent[],
): MiniAppEventApplyResult {
  let current = snapshot;
  for (const event of events) {
    const applied = applyMiniAppChangeToSnapshot(current, event);
    if (applied.state === "gap") return applied;
    current = applied.snapshot;
  }
  return { state: "applied", snapshot: current };
}

export function applyMiniAppSettingsToSnapshot(
  snapshot: MiniAppSnapshot,
  input: MiniAppSettingsUpdateInput,
): MiniAppSnapshot {
  return {
    ...snapshot,
    settings: MiniAppSettingsSchema.parse({ ...snapshot.settings, ...input }),
  };
}

export function parseMiniAppSnapshotSignal(payload: unknown) {
  const parsed = MiniAppSnapshotChangedEventSchema.safeParse(payload);
  return parsed.success ? parsed.data : undefined;
}

export function parseMiniAppChange(payload: unknown) {
  const parsed = MiniAppChangeEventSchema.safeParse(payload);
  return parsed.success ? parsed.data : undefined;
}
