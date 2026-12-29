import { canOpenThMiniAppTab, type ThMiniAppRecord } from "@task-handoff/protocol/th-mini-apps";
import type { ControlPlaneThMiniAppsApi } from "./th-mini-apps.ts";

export async function loadThMiniAppIcon(api: Pick<ControlPlaneThMiniAppsApi, "frontendFile">, app: ThMiniAppRecord, signal: AbortSignal) {
  if (!app.icon?.startsWith("frontend/") || app.status !== "active") return undefined;
  const file = await api.frontendFile(app.instanceId, app.id, app.icon.slice("frontend/".length), {
    revision: app.revision, digest: app.frontend.digest,
  }, signal);
  const mime = file.contentType?.split(";", 1)[0].trim().toLowerCase();
  if (signal.aborted || !mime || !/^image\/(?:png|jpeg|gif|webp|avif|svg\+xml|x-icon|vnd\.microsoft\.icon)$/.test(mime)) return undefined;
  let binary = "";
  for (let offset = 0; offset < file.body.length; offset += 8192) {
    binary += String.fromCharCode(...file.body.subarray(offset, offset + 8192));
  }
  return `data:${mime};base64,${globalThis.btoa(binary)}`;
}

export const RECENT_TH_MINI_APP_LIMIT = 5;

type LaunchableThMiniApp = Pick<ThMiniAppRecord, "id" | "lastOpenedAt" | "updatedAt" | "supportsTab">;

function timestamp(value: string | undefined) {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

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

export function thMiniAppLibrarySections(apps: readonly ThMiniAppRecord[], search: string, locale: string) {
  const query = search.trim().toLocaleLowerCase(locale);
  const grouped: Record<"saved" | "temporary", ThMiniAppRecord[]> = { saved: [], temporary: [] };
  for (const app of apps) {
    if (app.status === "archived") continue;
    if (query && ![app.name, app.description].some(text => text?.toLocaleLowerCase(locale).includes(query))) continue;
    grouped[app.retention].push(app);
  }
  return (["saved", "temporary"] as const).map(key => ({ key, apps: grouped[key].sort(compareThMiniAppsForLaunch) }))
    .filter(section => section.apps.length);
}
