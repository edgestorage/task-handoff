import {
  MiniAppChangeEventSchema,
  MiniAppEventsPageSchema,
  MiniAppOpeningLeaseSchema,
  MiniAppRecordSchema,
  MiniAppSnapshotSchema,
  type MiniAppChangeEvent,
  type MiniAppEventsPage,
  type MiniAppOpeningLease,
  type MiniAppRecord,
  type MiniAppSnapshot,
} from "@task-handoff/protocol/mini-apps";
import type {
  MiniAppChangeEvent as InternalMiniAppChangeEvent,
  MiniAppEventsPage as InternalMiniAppEventsPage,
  MiniAppOpeningLease as InternalMiniAppOpeningLease,
  MiniAppRecord as InternalMiniAppRecord,
  MiniAppSnapshot as InternalMiniAppSnapshot,
} from "@task-handoff/protocol/mini-app-internal";

export function projectMiniAppRecord(record: InternalMiniAppRecord): MiniAppRecord {
  const { backend: _backend, manifestDigest: _manifestDigest, ...publicRecord } = record;
  return MiniAppRecordSchema.parse({ ...publicRecord, hasBackend: Boolean(_backend) });
}

export function projectMiniAppSnapshot(snapshot: InternalMiniAppSnapshot): MiniAppSnapshot {
  return MiniAppSnapshotSchema.parse({
    ...snapshot,
    apps: snapshot.apps.map(projectMiniAppRecord),
  });
}

export function projectMiniAppEvent(event: InternalMiniAppChangeEvent): MiniAppChangeEvent {
  return MiniAppChangeEventSchema.parse({
    ...event,
    ...(event.app ? { app: projectMiniAppRecord(event.app) } : {}),
  });
}

export function projectMiniAppEventsPage(page: InternalMiniAppEventsPage): MiniAppEventsPage {
  return MiniAppEventsPageSchema.parse({
    ...page,
    events: page.events.map(projectMiniAppEvent),
  });
}

export function projectMiniAppOpeningLease(lease: InternalMiniAppOpeningLease): MiniAppOpeningLease {
  return MiniAppOpeningLeaseSchema.parse({
    ...lease,
    app: projectMiniAppRecord(lease.app),
  });
}
