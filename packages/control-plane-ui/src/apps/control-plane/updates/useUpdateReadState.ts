import { computed, onScopeDispose, ref, watch, type Ref } from "vue";
import type { UpdateCenterSummary } from "@task-handoff/protocol/update-center";
import type { DesktopUpdateState } from "../settings/useDesktopUpdates";
import { desktopUpdateStatus } from "./updateCenterPresentation.ts";

// Read state is notification-only and browser-local; update status remains authoritative.
const STORAGE_PREFIX = "task-handoff:update-center-read:v1:";

type UpdateReadRecord = {
  streamId?: string;
  availabilityRevision?: number;
  desktop?: string;
};

type ReadStorage = Pick<Storage, "getItem" | "setItem">;

function storageKey(scope: string | undefined) {
  return scope ? `${STORAGE_PREFIX}${scope}` : undefined;
}

function defaultStorage(): ReadStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function parseRecord(raw: string | null | undefined): UpdateReadRecord | undefined {
  if (!raw) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const candidate = value as Record<string, unknown>;
    const streamId = typeof candidate.streamId === "string" && candidate.streamId ? candidate.streamId : undefined;
    const availabilityRevision = typeof candidate.availabilityRevision === "number"
      && Number.isInteger(candidate.availabilityRevision) && candidate.availabilityRevision >= 0
      ? candidate.availabilityRevision : undefined;
    const desktop = typeof candidate.desktop === "string" && candidate.desktop ? candidate.desktop : undefined;
    return streamId || availabilityRevision !== undefined || desktop
      ? { streamId, availabilityRevision, desktop } : undefined;
  } catch {
    return undefined;
  }
}

export function desktopUpdateNotificationKey(state: DesktopUpdateState | undefined) {
  if (!state || !desktopUpdateStatus(state).available) return undefined;
  return `${state.channel}:${state.currentVersion}->${state.availableVersion ?? ""}`;
}

export function useUpdateReadState(options: {
  scope: Ref<string | undefined>;
  summary: Ref<UpdateCenterSummary | undefined>;
  open: Ref<boolean>;
  desktop?: Ref<DesktopUpdateState | undefined>;
  storage?: ReadStorage | null;
}) {
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const record = ref<UpdateReadRecord>();
  let loadedScope: string | undefined;

  function read(scope: string | undefined) {
    const key = storageKey(scope);
    if (!key || !storage) return undefined;
    try {
      return parseRecord(storage.getItem(key));
    } catch {
      return undefined;
    }
  }

  function write(scope: string | undefined, value: UpdateReadRecord) {
    const key = storageKey(scope);
    if (!key || !storage) return;
    try {
      storage.setItem(key, JSON.stringify(value));
    } catch {
      // Local notification state is optional; keep the indicator unread when it cannot persist.
    }
  }

  function sync() {
    const scopeChanged = options.scope.value !== loadedScope;
    if (scopeChanged) {
      loadedScope = options.scope.value;
      record.value = read(loadedScope);
      return;
    }
    if (!options.open.value || !options.scope.value) return;
    const summary = options.summary.value;
    const desktop = desktopUpdateNotificationKey(options.desktop?.value);
    const current = record.value;
    const next: UpdateReadRecord = {
      ...(current ?? {}),
      ...(summary?.streamId && summary.availabilityRevision !== undefined
        ? { streamId: summary.streamId, availabilityRevision: summary.availabilityRevision } : {}),
      ...(desktop ? { desktop } : {}),
    };
    if (!next.streamId && next.availabilityRevision === undefined && !next.desktop) return;
    if (current?.streamId === next.streamId && current?.availabilityRevision === next.availabilityRevision
      && current?.desktop === next.desktop) return;
    record.value = next;
    write(loadedScope, next);
  }

  watch([options.scope, options.open, options.summary, () => options.desktop?.value], sync, { immediate: true, flush: "sync" });
  onScopeDispose(() => {
    loadedScope = undefined;
    record.value = undefined;
  });

  const unreadControlPlaneAvailable = computed(() => {
    const summary = options.summary.value;
    if (!summary || summary.available <= 0) return 0;
    if (summary.availabilityRevision === undefined) return summary.available;
    const seen = record.value;
    if (!seen?.streamId || seen.streamId !== summary.streamId
      || summary.availabilityRevision > (seen.availabilityRevision ?? -1)) return summary.available;
    return 0;
  });

  const unreadDesktopAvailable = computed(() => {
    const key = desktopUpdateNotificationKey(options.desktop?.value);
    if (!key) return 0;
    return record.value?.desktop === key ? 0 : 1;
  });

  return {
    unreadAvailable: computed(() => unreadControlPlaneAvailable.value + unreadDesktopAvailable.value),
    unreadControlPlaneAvailable,
    unreadDesktopAvailable,
  };
}
