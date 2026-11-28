import type { MiniAppRecord } from "@task-handoff/protocol/mini-apps";

export const RECENT_MINI_APP_LIMIT = 5;

type LaunchableMiniApp = Pick<MiniAppRecord, "id" | "lastOpenedAt" | "updatedAt">;

function timestamp(value: string | undefined) {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Recently opened apps first; never-opened apps stay discoverable behind them. */
export function compareMiniAppsForLaunch(left: LaunchableMiniApp, right: LaunchableMiniApp) {
  const openedDelta = timestamp(right.lastOpenedAt) - timestamp(left.lastOpenedAt);
  if (openedDelta) return openedDelta;
  return timestamp(right.updatedAt) - timestamp(left.updatedAt) || left.id.localeCompare(right.id);
}

export function recentMiniApps<T extends LaunchableMiniApp>(apps: readonly T[], limit = RECENT_MINI_APP_LIMIT): T[] {
  return [...apps].sort(compareMiniAppsForLaunch).slice(0, Math.max(0, limit));
}

export function hasMoreMiniApps(apps: readonly LaunchableMiniApp[], limit = RECENT_MINI_APP_LIMIT) {
  return apps.length > Math.max(0, limit);
}
