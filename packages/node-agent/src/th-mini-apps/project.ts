import {
  ThMiniAppChangeEventSchema,
  ThMiniAppEventsPageSchema,
  ThMiniAppOpeningLeaseSchema,
  ThMiniAppRecordSchema,
  ThMiniAppSnapshotSchema,
  type ThMiniAppChangeEvent,
  type ThMiniAppEventsPage,
  type ThMiniAppOpeningLease,
  type ThMiniAppRecord,
  type ThMiniAppSnapshot,
} from "@task-handoff/protocol/th-mini-apps";
import type {
  ThMiniAppChangeEvent as InternalThMiniAppChangeEvent,
  ThMiniAppEventsPage as InternalThMiniAppEventsPage,
  ThMiniAppOpeningLease as InternalThMiniAppOpeningLease,
  ThMiniAppRecord as InternalThMiniAppRecord,
  ThMiniAppSnapshot as InternalThMiniAppSnapshot,
} from "@task-handoff/protocol/th-mini-app-internal";

export function projectThMiniAppRecord(record: InternalThMiniAppRecord): ThMiniAppRecord {
  const { backend: _backend, manifestDigest: _manifestDigest, storeOrigin, ...publicRecord } = record;
  return ThMiniAppRecordSchema.parse({
    ...publicRecord,
    hasBackend: Boolean(_backend),
    ...(storeOrigin ? {
      storeOrigin: {
        miniAppId: storeOrigin.miniAppId,
        version: storeOrigin.version,
        locallyModified: record.revision !== storeOrigin.installedRevision,
      },
    } : {}),
  });
}

export function projectThMiniAppSnapshot(snapshot: InternalThMiniAppSnapshot): ThMiniAppSnapshot {
  return ThMiniAppSnapshotSchema.parse({
    ...snapshot,
    apps: snapshot.apps.map(projectThMiniAppRecord),
  });
}

export function projectThMiniAppEvent(event: InternalThMiniAppChangeEvent): ThMiniAppChangeEvent {
  return ThMiniAppChangeEventSchema.parse({
    ...event,
    ...(event.app ? { app: projectThMiniAppRecord(event.app) } : {}),
  });
}

export function projectThMiniAppEventsPage(page: InternalThMiniAppEventsPage): ThMiniAppEventsPage {
  return ThMiniAppEventsPageSchema.parse({
    ...page,
    events: page.events.map(projectThMiniAppEvent),
  });
}

export function projectThMiniAppOpeningLease(lease: InternalThMiniAppOpeningLease): ThMiniAppOpeningLease {
  return ThMiniAppOpeningLeaseSchema.parse({
    ...lease,
    app: projectThMiniAppRecord(lease.app),
  });
}
