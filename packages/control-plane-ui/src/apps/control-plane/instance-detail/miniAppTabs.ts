import type { MiniAppRecord } from "@task-handoff/protocol/mini-apps";
import type { SessionTab } from "../useInstanceSessions";

export function miniAppTabSource(app: MiniAppRecord) {
  return {
    appId: app.id,
    appRevision: app.revision,
    frontendDigest: app.frontend.digest,
    ...(app.storyId ? { storyId: app.storyId } : {}),
  };
}

/** Reconcile open mini-app tabs with the authoritative catalog revision. */
export function syncMiniAppTabSources(
  tabsByInstance: Record<string, SessionTab[] | undefined>,
  appsForInstance: ((instanceId: string) => readonly MiniAppRecord[]) | undefined,
) {
  if (!appsForInstance) return;
  for (const [instanceId, tabs] of Object.entries(tabsByInstance)) {
    if (!tabs?.length) continue;
    const apps = new Map(appsForInstance(instanceId).map((app) => [app.id, app]));
    for (const tab of tabs) {
      if (tab.kind !== "mini-app") continue;
      const appId = typeof tab.source?.appId === "string" ? tab.source.appId : "";
      const app = appId ? apps.get(appId) : undefined;
      if (!app) continue;
      tab.label = app.name;
      tab.title = app.name;
      tab.source = miniAppTabSource(app);
    }
  }
}
