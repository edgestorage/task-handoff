import { canOpenThMiniAppTab, type ThMiniAppRecord } from "@task-handoff/protocol/th-mini-apps";

export const RECENT_TH_MINI_APP_LIMIT = 5;

type LaunchableThMiniApp = Pick<ThMiniAppRecord, "id" | "lastOpenedAt" | "updatedAt" | "supportsTab">;

function timestamp(value: string | undefined) {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Recently opened apps first; never-opened apps stay discoverable behind them. */
export function compareThMiniAppsForLaunch(left: LaunchableThMiniApp, right: LaunchableThMiniApp) {
  const openedDelta = timestamp(right.lastOpenedAt) - timestamp(left.lastOpenedAt);
  if (openedDelta) return openedDelta;
  return timestamp(right.updatedAt) - timestamp(left.updatedAt) || left.id.localeCompare(right.id);
}

export function recentThMiniApps<T extends LaunchableThMiniApp>(apps: readonly T[], limit = RECENT_TH_MINI_APP_LIMIT): T[] {
  return apps.filter(canOpenThMiniAppTab).sort(compareThMiniAppsForLaunch).slice(0, Math.max(0, limit));
}

export function hasMoreThMiniApps(apps: readonly LaunchableThMiniApp[], limit = RECENT_TH_MINI_APP_LIMIT) {
  return apps.length > Math.max(0, limit) || apps.some((app) => !canOpenThMiniAppTab(app));
}
