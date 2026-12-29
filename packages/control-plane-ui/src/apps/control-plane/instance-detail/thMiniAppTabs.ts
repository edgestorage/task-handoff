import type { ThMiniAppRecord } from "@task-handoff/protocol/th-mini-apps";
import type { ThMiniAppRenderMode, SessionTab } from "../useInstanceSessions";

export function thMiniAppTabSource(app: ThMiniAppRecord, aiSessionId?: string) {
  return {
    ...(aiSessionId ? { aiSessionId } : {}),
    appId: app.id,
    appRevision: app.revision,
    frontendDigest: app.frontend.digest,
    ...(app.storyId ? { storyId: app.storyId } : {}),
  };
}

export type ThMiniAppDebugTabBinding = {
  requestRef: string;
  debugSessionRef: string;
  revision: number;
  frontendDigest: string;
};

export function thMiniAppDebugTabSource(app: ThMiniAppRecord, debug: ThMiniAppDebugTabBinding) {
  return {
    ...thMiniAppTabSource(app),
    appRevision: debug.revision,
    frontendDigest: debug.frontendDigest,
    debugRequestRef: debug.requestRef,
    debugSessionRef: debug.debugSessionRef,
  };
}

export function thMiniAppTabRenderMode(tab: SessionTab): ThMiniAppRenderMode {
  return tab.renderMode === "electron-debug" ? "electron-debug" : "iframe";
}

/** Reconcile open th-mini-app tabs with the authoritative catalog revision. */
export function syncThMiniAppTabSources(
  tabsByInstance: Record<string, SessionTab[] | undefined>,
  appsForInstance: ((instanceId: string) => readonly ThMiniAppRecord[]) | undefined,
) {
  if (!appsForInstance) return;
  for (const [instanceId, tabs] of Object.entries(tabsByInstance)) {
    if (!tabs?.length) continue;
    const apps = new Map(appsForInstance(instanceId).map((app) => [app.id, app]));
    for (const tab of tabs) {
      if (tab.kind !== "th-mini-app") continue;
      const appId = typeof tab.source?.appId === "string" ? tab.source.appId : "";
      const app = appId ? apps.get(appId) : undefined;
      if (!app) continue;
      const debugRequestRef = typeof tab.source?.debugRequestRef === "string" ? tab.source.debugRequestRef : "";
      const debugSessionRef = typeof tab.source?.debugSessionRef === "string" ? tab.source.debugSessionRef : "";
      const debugRevision = typeof tab.source?.appRevision === "number" ? tab.source.appRevision : undefined;
      const debugDigest = typeof tab.source?.frontendDigest === "string" ? tab.source.frontendDigest : undefined;
      tab.label = app.name;
      tab.title = app.name;
      tab.source = {
        ...thMiniAppTabSource(app, typeof tab.source?.aiSessionId === "string" ? tab.source.aiSessionId : undefined),
        ...(debugRequestRef && debugSessionRef
          ? {
            ...(debugRevision !== undefined ? { appRevision: debugRevision } : {}),
            ...(debugDigest ? { frontendDigest: debugDigest } : {}),
            debugRequestRef,
            debugSessionRef,
          }
          : {}),
      };
    }
  }
}
