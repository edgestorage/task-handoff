import type { ControlPlaneThMiniAppsApi } from "@task-handoff/control-plane-client";
import {
  TH_MINI_APP_CATALOG_CHANGED_EVENT_TYPE,
  ThMiniAppCatalogChangedEventSchema,
  type ThMiniAppCatalogChangedEvent,
  type ThMiniAppCatalogSnapshot,
} from "@task-handoff/protocol/th-mini-app-catalog";

type StoreCatalogApi = Pick<ControlPlaneThMiniAppsApi, "storeCatalog">;

export function parseThMiniAppStoreChanged(payload: unknown): ThMiniAppCatalogChangedEvent | undefined {
  const parsed = ThMiniAppCatalogChangedEventSchema.safeParse(payload);
  if (!parsed.success || parsed.data.type !== TH_MINI_APP_CATALOG_CHANGED_EVENT_TYPE) return undefined;
  return parsed.data;
}

/** A catalog change carries only the revision, so clients verify against the HTTP snapshot. */
export function shouldRefreshThMiniAppStoreSnapshot(currentRevision: number | undefined, eventRevision: number) {
  return currentRevision !== undefined && eventRevision > currentRevision;
}

export function createThMiniAppStoreSync(input: {
  api: StoreCatalogApi;
  onSnapshot?: (snapshot: ThMiniAppCatalogSnapshot) => void;
  onError?: (error: unknown) => void;
}) {
  let current: ThMiniAppCatalogSnapshot | undefined;
  let inFlight: Promise<ThMiniAppCatalogSnapshot> | undefined;
  let followUpScheduled = false;
  let desiredRevision: number | undefined;

  function applySnapshot(snapshot: ThMiniAppCatalogSnapshot) {
    if (current && snapshot.catalogRevision < current.catalogRevision) return current;
    current = snapshot;
    input.onSnapshot?.(snapshot);
    return snapshot;
  }

  function refresh(): Promise<ThMiniAppCatalogSnapshot> {
    if (inFlight) {
      scheduleFollowUp();
      return inFlight;
    }
    const request = (async () => {
      let snapshot = applySnapshot(await input.api.storeCatalog());
      for (let attempt = 0; attempt < 3 && desiredRevision !== undefined && desiredRevision > snapshot.catalogRevision; attempt += 1) {
        snapshot = applySnapshot(await input.api.storeCatalog());
      }
      return snapshot;
    })().catch((error) => {
      input.onError?.(error);
      throw error;
    }).finally(() => {
      if (inFlight === request) inFlight = undefined;
    });
    inFlight = request;
    return request;
  }

  function scheduleFollowUp() {
    const pending = inFlight;
    if (!pending || followUpScheduled) return;
    followUpScheduled = true;
    void pending.finally(() => {
      followUpScheduled = false;
      if (desiredRevision !== undefined && desiredRevision > (current?.catalogRevision ?? -1)) void refresh().catch(() => undefined);
    }).catch(() => undefined);
  }

  function load() {
    return current ? Promise.resolve(current) : refresh();
  }

  function applyEvent(payload: unknown) {
    const change = parseThMiniAppStoreChanged(payload);
    if (!change) return false;
    desiredRevision = Math.max(desiredRevision ?? 0, change.catalogRevision);
    if (shouldRefreshThMiniAppStoreSnapshot(current?.catalogRevision, change.catalogRevision)) {
      if (inFlight) scheduleFollowUp();
      else void refresh().catch(() => undefined);
    }
    return true;
  }

  async function recoverOpen() {
    if (!current) return;
    await refresh().catch(() => undefined);
  }

  return {
    applyEvent,
    applySnapshot,
    load,
    recoverOpen,
    refresh,
    snapshot: () => current,
  };
}

export type ThMiniAppStoreSync = ReturnType<typeof createThMiniAppStoreSync>;
