import type { QueryClient } from "@tanstack/vue-query";
import type { ControlPlaneThMiniAppsApi } from "@task-handoff/control-plane-client";
import type { ThMiniAppSettingsUpdateInput, ThMiniAppSnapshot } from "@task-handoff/protocol/th-mini-apps";
import { controlPlaneQueryKeys } from "../../api/queryKeys.ts";
import {
  applyThMiniAppChangeToSnapshot,
  applyThMiniAppEventPage,
  applyThMiniAppSettingsToSnapshot,
  parseThMiniAppChange,
  parseThMiniAppSnapshotSignal,
} from "@task-handoff/control-plane-client";

type ThMiniAppQueryStore = Pick<QueryClient, "getQueryData" | "setQueryData">;

export function createThMiniAppSync(input: {
  queryClient: ThMiniAppQueryStore;
  api: Pick<ControlPlaneThMiniAppsApi, "snapshot" | "events" | "updateSettings">;
  onSnapshot?: (snapshot: ThMiniAppSnapshot) => void;
  onError?: (error: unknown, instanceId: string) => void;
}) {
  const recoveries = new Map<string, Promise<ThMiniAppSnapshot>>();

  const snapshotOf = (instanceId: string) => input.queryClient.getQueryData<ThMiniAppSnapshot>(
    controlPlaneQueryKeys.thMiniApps(instanceId),
  );

  function store(snapshot: ThMiniAppSnapshot) {
    input.queryClient.setQueryData(controlPlaneQueryKeys.thMiniApps(snapshot.instanceId), snapshot);
    input.onSnapshot?.(snapshot);
    return snapshot;
  }

  async function refresh(instanceId: string) {
    return store(await input.api.snapshot(instanceId));
  }

  function recover(instanceId: string, options: { forceSnapshot?: boolean } = {}): Promise<ThMiniAppSnapshot> {
    const existing = recoveries.get(instanceId);
    if (existing && !options.forceSnapshot) return existing;
    const recovery = (async () => {
      // A snapshot signal can carry the same revision when only mutable snapshot
      // fields (for example settings) changed. Order it after any active
      // recovery, then replace the cursor with the authoritative snapshot.
      if (options.forceSnapshot) {
        if (existing) await existing.catch(() => undefined);
        return refresh(instanceId);
      }
      let current = snapshotOf(instanceId);
      if (!current) return refresh(instanceId);
      for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
        const page = await input.api.events(instanceId, current.revision);
        if (page.resetRequired) return refresh(instanceId);
        if (!page.events.length) {
          return page.revision === current.revision ? current : refresh(instanceId);
        }
        const applied = applyThMiniAppEventPage(current, page.events);
        if (applied.state === "gap") return refresh(instanceId);
        current = store(applied.snapshot);
        if (current.revision >= page.revision) return current;
      }
      return refresh(instanceId);
    })().catch((error) => {
      input.onError?.(error, instanceId);
      throw error;
    }).finally(() => {
      if (recoveries.get(instanceId) === recovery) recoveries.delete(instanceId);
    });
    recoveries.set(instanceId, recovery);
    return recovery;
  }

  /** Returns false when no active snapshot owns this update; the event fallback
   * then invalidates the authoritative query domain. */
  function applyEvent(payload: unknown) {
    const change = parseThMiniAppChange(payload);
    if (change) {
      const current = snapshotOf(change.instanceId);
      if (!current) return false;
      const applied = applyThMiniAppChangeToSnapshot(current, change);
      if (applied.state === "applied") {
        store(applied.snapshot);
      } else if (applied.state === "gap") {
        void recover(change.instanceId).catch(() => undefined);
      }
      return true;
    }
    const signal = parseThMiniAppSnapshotSignal(payload);
    if (!signal) return false;
    if (!snapshotOf(signal.instanceId)) return false;
    void recover(signal.instanceId, { forceSnapshot: true }).catch(() => undefined);
    return true;
  }

  async function load(instanceId: string) {
    return snapshotOf(instanceId) ?? refresh(instanceId);
  }

  async function updateSettings(instanceId: string, update: ThMiniAppSettingsUpdateInput) {
    const settings = await input.api.updateSettings(instanceId, update);
    const current = snapshotOf(instanceId);
    if (current) store(applyThMiniAppSettingsToSnapshot(current, settings));
    return settings;
  }

  return { applyEvent, load, recover, refresh, updateSettings };
}

export type ThMiniAppSync = ReturnType<typeof createThMiniAppSync>;
