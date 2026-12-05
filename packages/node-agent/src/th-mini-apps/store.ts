import type { DatabaseSync } from "node:sqlite";
import { createId } from "@task-handoff/runtime-shared/persistence/store";
import { z } from "zod";
import {
  DEFAULT_TH_MINI_APP_SETTINGS,
  TH_MINI_APP_OPENING_LEASE_TTL_MS,
  ThMiniAppChangeEventSchema,
  ThMiniAppEventsPageSchema,
  ThMiniAppFrontendArtifactRefSchema,
  ThMiniAppIdSchema,
  ThMiniAppBackendArtifactRefSchema,
  ThMiniAppOpeningLeaseSchema,
  ThMiniAppRecordSchema,
  ThMiniAppSettingsSchema,
  ThMiniAppSettingsUpdateInputSchema,
  ThMiniAppSnapshotSchema,
  type ThMiniAppAppRevision,
  type ThMiniAppChangeEvent,
  type ThMiniAppChangeType,
  type ThMiniAppFrontendArtifactRef,
  type ThMiniAppBackendArtifactRef,
  type ThMiniAppOpeningLease,
  type ThMiniAppRecord,
  type ThMiniAppSettings,
  type ThMiniAppSettingsUpdateInput,
  type ThMiniAppSnapshot,
} from "@task-handoff/protocol/th-mini-app-internal";
import {
  ThMiniAppAgentToolDescriptorSchema,
  ThMiniAppSurfaceSchema,
  ThMiniAppWidgetPreferencesSchema,
  type ThMiniAppAgentToolDescriptor,
  type ThMiniAppSurface,
  type ThMiniAppWidgetPreferences,
} from "@task-handoff/th-mini-app-protocol";
import {
  ThMiniAppAgentToolCatalogSchema,
  ThMiniAppSessionWidgetSnapshotSchema,
  ThMiniAppWidgetEligibilitySchema,
  type ThMiniAppAgentToolCatalog,
  type ThMiniAppSessionWidgetChangeReason,
  type ThMiniAppSessionWidgetSnapshot,
  type ThMiniAppWidgetEligibility,
} from "@task-handoff/protocol/th-mini-app-widget";

type Row = Record<string, unknown>;
type Read = <T>(operation: () => Promise<T>) => Promise<T>;
type Mutate = <T>(operation: () => Promise<T>) => Promise<T>;

const appSelect = `
  SELECT a.id, a.instance_id, a.story_id, a.name, a.description, a.revision, a.state_revision,
    a.status, a.idle_since_at, a.last_opened_at, a.archived_at, a.created_at, a.updated_at,
    r.manifest_digest, r.frontend_digest, r.frontend_size_bytes, r.frontend_file_count,
    r.backend_digest, r.backend_size_bytes, r.backend_file_count
  FROM na_th_mini_apps a
  JOIN na_th_mini_app_revisions r ON r.app_id = a.id AND r.revision = a.revision
`;

export type ThMiniAppCreateInput = {
  instanceId: string;
  storyId?: string;
  name: string;
  description?: string;
  manifestDigest: string;
  frontend: ThMiniAppFrontendArtifactRef;
  backend?: ThMiniAppBackendArtifactRef;
  metadata?: ThMiniAppRevisionMetadata;
};

export type ThMiniAppCommitInput = {
  manifestDigest: string;
  name: string;
  description?: string;
  frontend: ThMiniAppFrontendArtifactRef;
  backend?: ThMiniAppBackendArtifactRef;
  metadata?: ThMiniAppRevisionMetadata;
};

export type ThMiniAppRevisionMetadata = {
  surfaces: ThMiniAppSurface[];
  widget?: ThMiniAppWidgetPreferences;
  agentTools: ThMiniAppAgentToolDescriptor[];
};

export type ThMiniAppSessionWidgetChange = {
  snapshot: ThMiniAppSessionWidgetSnapshot;
  reason: ThMiniAppSessionWidgetChangeReason;
};

export type ThMiniAppStoredEvent = {
  sequence: number;
  revision: number;
  event: ThMiniAppChangeEvent;
};

export type ThMiniAppOpenInput = {
  clientRequestId: string;
  expectedRevision: number;
  frontendDigest: string;
};

function thMiniAppError(code: string, message: string, statusCode: number, details?: Record<string, unknown>) {
  return Object.assign(new Error(message), { code, statusCode, ...(details ? { details } : {}) });
}

function runImmediate<T>(client: DatabaseSync, operation: () => T): T {
  if ((client as DatabaseSync & { isTransaction?: boolean }).isTransaction) return operation();
  client.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    client.exec("COMMIT");
    return result;
  } catch (error) {
    client.exec("ROLLBACK");
    throw error;
  }
}

function artifactRefsEqual(left: ThMiniAppFrontendArtifactRef | ThMiniAppBackendArtifactRef | undefined, right: ThMiniAppFrontendArtifactRef | ThMiniAppBackendArtifactRef | undefined) {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

function recordFromRow(row: Row): ThMiniAppRecord {
  return ThMiniAppRecordSchema.parse({
    id: String(row.id),
    instanceId: String(row.instance_id),
    ...(row.story_id ? { storyId: String(row.story_id) } : {}),
    name: String(row.name),
    ...(row.description ? { description: String(row.description) } : {}),
    revision: Number(row.revision),
    manifestDigest: String(row.manifest_digest),
    stateRevision: Number(row.state_revision),
    status: String(row.status),
    frontend: {
      kind: "frontend",
      digest: String(row.frontend_digest),
      sizeBytes: Number(row.frontend_size_bytes),
      fileCount: Number(row.frontend_file_count),
    },
    ...(row.backend_digest ? {
      backend: {
        kind: "backend",
        digest: String(row.backend_digest),
        sizeBytes: Number(row.backend_size_bytes),
        fileCount: Number(row.backend_file_count),
      },
    } : {}),
    ...(row.last_opened_at ? { lastOpenedAt: String(row.last_opened_at) } : {}),
    idleSinceAt: String(row.idle_since_at),
    ...(row.archived_at ? { archivedAt: String(row.archived_at) } : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  });
}

function revisionMetadataFromRow(row: Row): ThMiniAppRevisionMetadata {
  return {
    surfaces: z.array(ThMiniAppSurfaceSchema).min(1).max(2).parse(JSON.parse(String(row.surfaces_json ?? '["tab"]'))),
    ...(row.widget_json ? { widget: ThMiniAppWidgetPreferencesSchema.parse(JSON.parse(String(row.widget_json))) } : {}),
    agentTools: z.array(ThMiniAppAgentToolDescriptorSchema).max(128).parse(JSON.parse(String(row.agent_tools_json ?? "[]"))),
  };
}

function normalizeRevisionMetadata(input: ThMiniAppRevisionMetadata | undefined): ThMiniAppRevisionMetadata {
  if (!input) return { surfaces: ["tab"], agentTools: [] };
  const surfaces = z.array(ThMiniAppSurfaceSchema).min(1).max(2).parse(input.surfaces);
  const widget = input.widget ? ThMiniAppWidgetPreferencesSchema.parse(input.widget) : undefined;
  if (widget && !surfaces.includes("widget")) {
    throw thMiniAppError("TH_MINI_APP_METADATA_INVALID", "Widget preferences require the widget surface.", 400);
  }
  return {
    surfaces,
    ...(widget ? { widget } : {}),
    agentTools: z.array(ThMiniAppAgentToolDescriptorSchema).max(128).parse(input.agentTools),
  };
}

function sessionWidgetSnapshotFromRow(instanceId: string, sessionId: string, row: Row | undefined): ThMiniAppSessionWidgetSnapshot {
  return ThMiniAppSessionWidgetSnapshotSchema.parse({
    instanceId,
    sessionId,
    revision: row ? Number(row.revision) : 0,
    widget: row?.app_id ? {
      appId: String(row.app_id),
      appRevision: Number(row.app_revision),
      updatedAt: String(row.updated_at),
    } : null,
  });
}

function recordLease(row: Row, app: ThMiniAppRecord): ThMiniAppOpeningLease {
  return ThMiniAppOpeningLeaseSchema.parse({
    leaseId: String(row.lease_id),
    instanceId: String(row.instance_id),
    appId: String(row.app_id),
    revision: app.revision,
    frontendDigest: app.frontend.digest,
    expiresAt: String(row.expires_at),
    app,
  });
}

export function createThMiniAppRepository(client: DatabaseSync, read: Read, mutate: Mutate) {
  const readRecord = (instanceId: string, appId: string) => {
    const row = client.prepare(`${appSelect} WHERE a.instance_id = ? AND a.id = ?`).get(instanceId, appId) as Row | undefined;
    return row ? recordFromRow(row) : undefined;
  };

  const requireInstance = (instanceId: string) => {
    if (!client.prepare("SELECT 1 AS present FROM na_instances WHERE id = ?").get(instanceId)) {
      throw thMiniAppError("TH_MINI_APP_INSTANCE_NOT_FOUND", "The owning controlled instance was not found.", 404);
    }
  };

  const requireStory = (storyId: string | undefined) => {
    if (!storyId) return undefined;
    const row = client.prepare("SELECT id, archived_at FROM na_stories WHERE id = ?").get(storyId) as Row | undefined;
    if (!row) throw thMiniAppError("TH_MINI_APP_STORY_NOT_FOUND", "The Story was not found.", 404);
    if (row.archived_at) throw thMiniAppError("TH_MINI_APP_STORY_ARCHIVED", "Archived Stories cannot own or update TH Mini Apps.", 409);
    return storyId;
  };

  const settingsFor = (instanceId: string): ThMiniAppSettings => {
    const row = client.prepare("SELECT max_active_apps, idle_archive_after_ms FROM na_th_mini_app_settings WHERE instance_id = ?")
      .get(instanceId) as Row | undefined;
    return ThMiniAppSettingsSchema.parse(row ? {
      maxActiveApps: Number(row.max_active_apps),
      idleArchiveAfterMs: row.idle_archive_after_ms === null ? null : Number(row.idle_archive_after_ms),
    } : DEFAULT_TH_MINI_APP_SETTINGS);
  };

  const instanceRevision = (instanceId: string) => {
    const row = client.prepare("SELECT revision FROM na_th_mini_app_state WHERE instance_id = ?").get(instanceId) as Row | undefined;
    return row ? Number(row.revision) : 0;
  };

  const nextInstanceRevision = (instanceId: string, timestamp: string) => {
    client.prepare(`INSERT INTO na_th_mini_app_state (instance_id, revision, updated_at) VALUES (?, 1, ?)
      ON CONFLICT(instance_id) DO UPDATE SET revision = revision + 1, updated_at = excluded.updated_at`)
      .run(instanceId, timestamp);
    return instanceRevision(instanceId);
  };

  const insertRevision = (
    appId: string,
    revision: number,
    manifestDigest: string,
    frontend: ThMiniAppFrontendArtifactRef,
    backend: ThMiniAppBackendArtifactRef | undefined,
    metadataInput: ThMiniAppRevisionMetadata | undefined,
    timestamp: string,
  ) => {
    const metadata = normalizeRevisionMetadata(metadataInput);
    client.prepare(`INSERT INTO na_th_mini_app_revisions
      (app_id, revision, manifest_digest, frontend_digest, frontend_size_bytes, frontend_file_count,
       backend_digest, backend_size_bytes, backend_file_count, surfaces_json, widget_json, agent_tools_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        appId, revision, manifestDigest, frontend.digest, frontend.sizeBytes, frontend.fileCount,
        backend?.digest ?? null, backend?.sizeBytes ?? null, backend?.fileCount ?? null,
        JSON.stringify(metadata.surfaces), metadata.widget ? JSON.stringify(metadata.widget) : null,
        JSON.stringify(metadata.agentTools),
        timestamp,
      );
  };

  const insertEvent = (type: ThMiniAppChangeType, record: ThMiniAppRecord, stateRevision: number, timestamp: string) => {
    const revision = nextInstanceRevision(record.instanceId, timestamp);
    const event = ThMiniAppChangeEventSchema.parse({
      type,
      instanceId: record.instanceId,
      appId: record.id,
      revision,
      stateRevision,
      ...(type === "deleted" ? {} : { app: record }),
    });
    client.prepare(`INSERT INTO na_th_mini_app_events
      (instance_id, app_id, type, state_revision, instance_revision, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(record.instanceId, record.id, type, stateRevision, revision, JSON.stringify(event), timestamp);
    return event;
  };

  const requireRecord = (instanceId: string, appId: string) => {
    const record = readRecord(ThMiniAppIdSchema.parse(instanceId), ThMiniAppIdSchema.parse(appId));
    if (!record) throw thMiniAppError("TH_MINI_APP_NOT_FOUND", "TH Mini App was not found.", 404);
    return record;
  };

  const activeCount = (instanceId: string) => Number((client.prepare(
    "SELECT COUNT(*) AS count FROM na_th_mini_apps WHERE instance_id = ? AND status = 'active'",
  ).get(instanceId) as Row).count);

  const archiveCandidates = (instanceId: string, now: string, limit: number, excludedAppId?: string) => {
    if (limit <= 0) return [];
    const rows = client.prepare(`SELECT a.id FROM na_th_mini_apps a
      WHERE a.instance_id = ? AND a.status = 'active' AND (? IS NULL OR a.id <> ?)
        AND NOT EXISTS (
          SELECT 1 FROM na_th_mini_app_openings o
          WHERE o.app_id = a.id AND o.expires_at > ?
        )
      ORDER BY a.idle_since_at ASC, a.id ASC
      LIMIT ?`).all(instanceId, excludedAppId ?? null, excludedAppId ?? null, now, limit) as Row[];
    return rows.map((row) => String(row.id));
  };

  const archiveRecord = (record: ThMiniAppRecord, timestamp: string) => {
    const stateRevision = record.stateRevision + 1;
    client.prepare(`UPDATE na_th_mini_apps
      SET status = 'archived', archived_at = ?, state_revision = ?, updated_at = ?
      WHERE id = ? AND instance_id = ?`)
      .run(timestamp, stateRevision, timestamp, record.id, record.instanceId);
    const archived = readRecord(record.instanceId, record.id)!;
    insertEvent("archived", archived, stateRevision, timestamp);
    return archived;
  };

  const ensureCapacity = (instanceId: string, now: string, additional: number) => {
    const settings = settingsFor(instanceId);
    const active = activeCount(instanceId);
    const excess = Math.max(0, active + additional - settings.maxActiveApps);
    if (!excess) return;
    const candidates = archiveCandidates(instanceId, now, excess);
    if (candidates.length < excess) {
      throw thMiniAppError(
        "TH_MINI_APP_ACTIVE_LIMIT_REACHED",
        "The active th-mini-app limit cannot be satisfied without archiving an app that is currently open.",
        409,
        { activeAppCount: active, maxActiveApps: settings.maxActiveApps, requiredActiveSlots: additional },
      );
    }
    for (const appId of candidates) archiveRecord(requireRecord(instanceId, appId), now);
  };

  const findLease = (instanceId: string, appId: string, clientRequestId: string) => client.prepare(`SELECT * FROM na_th_mini_app_openings
    WHERE instance_id = ? AND app_id = ? AND client_request_id = ?`).get(instanceId, appId, clientRequestId) as Row | undefined;

  return {
    list(instanceId?: string) {
      return read(async () => {
        const rows = instanceId
          ? client.prepare(`${appSelect} WHERE a.instance_id = ? ORDER BY a.updated_at DESC, a.id ASC`).all(instanceId)
          : client.prepare(`${appSelect} ORDER BY a.updated_at DESC, a.id ASC`).all();
        return (rows as Row[]).map(recordFromRow);
      });
    },

    get(instanceId: string, appId: string) {
      return read(async () => readRecord(instanceId, appId));
    },

    getRevision(appId: string, revision: number): Promise<ThMiniAppAppRevision | undefined> {
      return read(async () => {
        const row = client.prepare("SELECT * FROM na_th_mini_app_revisions WHERE app_id = ? AND revision = ?").get(appId, revision) as Row | undefined;
        if (!row) return undefined;
        return {
          revision: Number(row.revision),
          manifestDigest: String(row.manifest_digest),
          frontend: ThMiniAppFrontendArtifactRefSchema.parse({
            kind: "frontend",
            digest: String(row.frontend_digest),
            sizeBytes: Number(row.frontend_size_bytes),
            fileCount: Number(row.frontend_file_count),
          }),
          ...(row.backend_digest ? {
            backend: ThMiniAppBackendArtifactRefSchema.parse({
              kind: "backend",
              digest: String(row.backend_digest),
              sizeBytes: Number(row.backend_size_bytes),
              fileCount: Number(row.backend_file_count),
            }),
          } : {}),
        };
      });
    },

    getRevisionMetadata(instanceId: string, appId: string, revision?: number) {
      return read(async () => {
        const row = client.prepare(`SELECT r.* FROM na_th_mini_app_revisions r
          JOIN na_th_mini_apps a ON a.id = r.app_id
          WHERE a.instance_id = ? AND a.id = ? AND (? IS NULL OR r.revision = ?)`)
          .get(instanceId, appId, revision ?? null, revision ?? null) as Row | undefined;
        return row ? revisionMetadataFromRow(row) : undefined;
      });
    },

    widgetEligibility(instanceId: string): Promise<ThMiniAppWidgetEligibility> {
      return read(async () => {
        requireInstance(instanceId);
        const rows = client.prepare(`SELECT a.id, a.revision, r.surfaces_json, r.widget_json
          FROM na_th_mini_apps a
          JOIN na_th_mini_app_revisions r ON r.app_id = a.id AND r.revision = a.revision
          WHERE a.instance_id = ? AND a.status = 'active'
          ORDER BY a.id ASC`).all(instanceId) as Row[];
        const apps = rows.flatMap((row) => {
          const metadata = revisionMetadataFromRow(row);
          if (!metadata.surfaces.includes("widget")) return [];
          return [{
            appId: String(row.id),
            appRevision: Number(row.revision),
            surfaces: metadata.surfaces,
            ...(metadata.widget ? { widget: metadata.widget } : {}),
          }];
        });
        return ThMiniAppWidgetEligibilitySchema.parse({
          instanceId,
          revision: instanceRevision(instanceId),
          apps,
        });
      });
    },

    agentToolCatalog(instanceId: string, appId: string): Promise<ThMiniAppAgentToolCatalog | undefined> {
      return read(async () => {
        const record = readRecord(instanceId, appId);
        if (!record || record.status !== "active") return undefined;
        const row = client.prepare(`SELECT r.* FROM na_th_mini_app_revisions r
          WHERE r.app_id = ? AND r.revision = ?`).get(appId, record.revision) as Row | undefined;
        if (!row) return undefined;
        const metadata = revisionMetadataFromRow(row);
        return ThMiniAppAgentToolCatalogSchema.parse({
          instanceId,
          appId,
          appRevision: record.revision,
          manifestDigest: record.manifestDigest,
          tools: metadata.agentTools,
        });
      });
    },

    sessionWidget(instanceId: string, sessionId: string): Promise<ThMiniAppSessionWidgetSnapshot> {
      return read(async () => {
        const row = client.prepare(`SELECT * FROM na_th_mini_app_session_widgets
          WHERE instance_id = ? AND ai_session_id = ?`).get(instanceId, sessionId) as Row | undefined;
        return sessionWidgetSnapshotFromRow(instanceId, sessionId, row);
      });
    },

    presentSessionWidget(instanceId: string, sessionId: string, appId: string): Promise<{
      snapshot: ThMiniAppSessionWidgetSnapshot;
      reason: ThMiniAppSessionWidgetChangeReason;
      changed: boolean;
    }> {
      return mutate(async () => runImmediate(client, () => {
        const record = requireRecord(instanceId, appId);
        if (record.status !== "active") {
          throw thMiniAppError("TH_MINI_APP_ARCHIVED", "Archived TH Mini Apps cannot be presented.", 409);
        }
        const metadataRow = client.prepare("SELECT * FROM na_th_mini_app_revisions WHERE app_id = ? AND revision = ?")
          .get(appId, record.revision) as Row | undefined;
        const metadata = metadataRow ? revisionMetadataFromRow(metadataRow) : undefined;
        if (!metadata?.surfaces.includes("widget")) {
          throw thMiniAppError("TH_MINI_APP_WIDGET_UNSUPPORTED", "This TH Mini App does not declare the widget surface.", 409);
        }
        const current = client.prepare(`SELECT * FROM na_th_mini_app_session_widgets
          WHERE instance_id = ? AND ai_session_id = ?`).get(instanceId, sessionId) as Row | undefined;
        if (current && String(current.app_id) === appId && Number(current.app_revision) === record.revision) {
          return {
            snapshot: sessionWidgetSnapshotFromRow(instanceId, sessionId, current),
            reason: "present" as const,
            changed: false,
          };
        }
        const timestamp = new Date().toISOString();
        const revision = current ? Number(current.revision) + 1 : 1;
        const reason: ThMiniAppSessionWidgetChangeReason = current?.app_id
          ? current.app_id === appId ? "revision-changed" : "replaced"
          : "present";
        client.prepare(`INSERT INTO na_th_mini_app_session_widgets
          (instance_id, ai_session_id, app_id, app_revision, revision, updated_at)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(instance_id, ai_session_id) DO UPDATE SET
            app_id = excluded.app_id,
            app_revision = excluded.app_revision,
            revision = excluded.revision,
            updated_at = excluded.updated_at`)
          .run(instanceId, sessionId, appId, record.revision, revision, timestamp);
        return {
          snapshot: ThMiniAppSessionWidgetSnapshotSchema.parse({
            instanceId,
            sessionId,
            revision,
            widget: { appId, appRevision: record.revision, updatedAt: timestamp },
          }),
          reason,
          changed: true,
        };
      }));
    },

    clearSessionWidget(instanceId: string, sessionId: string, expectedRevision?: number): Promise<{
      snapshot: ThMiniAppSessionWidgetSnapshot;
      reason: ThMiniAppSessionWidgetChangeReason;
      changed: boolean;
    }> {
      return mutate(async () => runImmediate(client, () => {
        const current = client.prepare(`SELECT * FROM na_th_mini_app_session_widgets
          WHERE instance_id = ? AND ai_session_id = ?`).get(instanceId, sessionId) as Row | undefined;
        if (expectedRevision !== undefined && Number(current?.revision ?? 0) !== expectedRevision) {
          throw thMiniAppError("TH_MINI_APP_WIDGET_REVISION_CONFLICT", "The session Widget changed since the expected revision.", 409, {
            expectedRevision,
            currentRevision: Number(current?.revision ?? 0),
          });
        }
        if (!current?.app_id) {
          return {
            snapshot: sessionWidgetSnapshotFromRow(instanceId, sessionId, current),
            reason: "cleared" as const,
            changed: false,
          };
        }
        const revision = Number(current.revision) + 1;
        const timestamp = new Date().toISOString();
        client.prepare(`UPDATE na_th_mini_app_session_widgets
          SET app_id = NULL, app_revision = NULL, revision = ?, updated_at = ?
          WHERE instance_id = ? AND ai_session_id = ?`).run(revision, timestamp, instanceId, sessionId);
        return {
          snapshot: ThMiniAppSessionWidgetSnapshotSchema.parse({ instanceId, sessionId, revision, widget: null }),
          reason: "cleared" as const,
          changed: true,
        };
      }));
    },

    reconcileSessionWidgetsForApp(instanceId: string, appId: string): Promise<ThMiniAppSessionWidgetChange[]> {
      return mutate(async () => runImmediate(client, () => {
        const record = readRecord(instanceId, appId);
        const revisionRow = record
          ? client.prepare("SELECT * FROM na_th_mini_app_revisions WHERE app_id = ? AND revision = ?")
            .get(appId, record.revision) as Row | undefined
          : undefined;
        const metadata = revisionRow ? revisionMetadataFromRow(revisionRow) : undefined;
        const eligible = record?.status === "active" && metadata?.surfaces.includes("widget") === true;
        const rows = client.prepare(`SELECT * FROM na_th_mini_app_session_widgets
          WHERE instance_id = ? AND app_id = ?`).all(instanceId, appId) as Row[];
        const changes: ThMiniAppSessionWidgetChange[] = [];
        for (const row of rows) {
          const timestamp = new Date().toISOString();
          const revision = Number(row.revision) + 1;
          const sessionId = String(row.ai_session_id);
          if (eligible && record) {
            if (Number(row.app_revision) === record.revision) continue;
            client.prepare(`UPDATE na_th_mini_app_session_widgets
              SET app_revision = ?, revision = ?, updated_at = ?
              WHERE instance_id = ? AND ai_session_id = ?`).run(record.revision, revision, timestamp, instanceId, sessionId);
            changes.push({
              snapshot: ThMiniAppSessionWidgetSnapshotSchema.parse({
                instanceId,
                sessionId,
                revision,
                widget: { appId, appRevision: record.revision, updatedAt: timestamp },
              }),
              reason: "revision-changed",
            });
          } else {
            client.prepare(`UPDATE na_th_mini_app_session_widgets
              SET app_id = NULL, app_revision = NULL, revision = ?, updated_at = ?
              WHERE instance_id = ? AND ai_session_id = ?`).run(revision, timestamp, instanceId, sessionId);
            changes.push({
              snapshot: ThMiniAppSessionWidgetSnapshotSchema.parse({ instanceId, sessionId, revision, widget: null }),
              reason: "app-unavailable",
            });
          }
        }
        return changes;
      }));
    },

    removeSessionWidgets(instanceId: string, sessionIds: readonly string[]) {
      return mutate(async () => runImmediate(client, () => {
        let removed = 0;
        for (const sessionId of sessionIds) {
          const result = client.prepare("DELETE FROM na_th_mini_app_session_widgets WHERE instance_id = ? AND ai_session_id = ?")
            .run(instanceId, sessionId);
          removed += Number(result.changes);
        }
        return removed;
      }));
    },

    snapshot(instanceId: string): Promise<ThMiniAppSnapshot> {
      return read(async () => {
        const apps = (client.prepare(`${appSelect} WHERE a.instance_id = ? ORDER BY a.updated_at DESC, a.id ASC`)
          .all(instanceId) as Row[]).map(recordFromRow);
        return ThMiniAppSnapshotSchema.parse({
          instanceId,
          revision: instanceRevision(instanceId),
          apps,
          settings: (() => {
            requireInstance(instanceId);
            return settingsFor(instanceId);
          })(),
          activeAppCount: apps.filter((app) => app.status === "active").length,
        });
      });
    },

    settings(instanceId: string) {
      return read(async () => {
        requireInstance(instanceId);
        return settingsFor(instanceId);
      });
    },

    updateSettings(instanceId: string, input: ThMiniAppSettingsUpdateInput) {
      return mutate(async () => runImmediate(client, () => {
        requireInstance(instanceId);
        const parsed = ThMiniAppSettingsUpdateInputSchema.parse(input);
        const current = settingsFor(instanceId);
        const settings = ThMiniAppSettingsSchema.parse({ ...current, ...parsed });
        const timestamp = new Date().toISOString();
        client.prepare(`INSERT INTO na_th_mini_app_settings
          (instance_id, max_active_apps, idle_archive_after_ms, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(instance_id) DO UPDATE SET
            max_active_apps = excluded.max_active_apps,
            idle_archive_after_ms = excluded.idle_archive_after_ms,
            updated_at = excluded.updated_at`)
          .run(instanceId, settings.maxActiveApps, settings.idleArchiveAfterMs, timestamp);
        const excess = Math.max(0, activeCount(instanceId) - settings.maxActiveApps);
        for (const appId of archiveCandidates(instanceId, timestamp, excess)) archiveRecord(requireRecord(instanceId, appId), timestamp);
        return settings;
      }));
    },

    create(input: ThMiniAppCreateInput) {
      return mutate(async () => runImmediate(client, () => {
        const instanceId = ThMiniAppIdSchema.parse(input.instanceId);
        const name = ThMiniAppRecordSchema.shape.name.parse(input.name);
        const description = input.description?.trim() ? ThMiniAppRecordSchema.shape.description.parse(input.description) : undefined;
        const manifestDigest = ThMiniAppRecordSchema.shape.manifestDigest.parse(input.manifestDigest);
        const frontend = ThMiniAppFrontendArtifactRefSchema.parse(input.frontend);
        const backend = input.backend ? ThMiniAppBackendArtifactRefSchema.parse(input.backend) : undefined;
        requireInstance(instanceId);
        const storyId = requireStory(input.storyId);
        const timestamp = new Date().toISOString();
        ensureCapacity(instanceId, timestamp, 1);
        const id = createId("th_mini_app");
        client.prepare(`INSERT INTO na_th_mini_apps
          (id, instance_id, story_id, name, description, revision, state_revision, status,
           idle_since_at, last_opened_at, archived_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, 1, 1, 'active', ?, NULL, NULL, ?, ?)`)
          .run(id, instanceId, storyId ?? null, name, description ?? null, timestamp, timestamp, timestamp);
        insertRevision(id, 1, manifestDigest, frontend, backend, input.metadata, timestamp);
        const record = readRecord(instanceId, id)!;
        insertEvent("created", record, 1, timestamp);
        return record;
      }));
    },

    commitRevision(instanceId: string, appId: string, expectedRevision: number, input: ThMiniAppCommitInput) {
      return mutate(async () => runImmediate(client, () => {
        const current = requireRecord(instanceId, appId);
        if (current.status === "archived") throw thMiniAppError("TH_MINI_APP_ARCHIVED", "Archived TH Mini Apps cannot accept a new revision.", 409);
        if (current.revision !== expectedRevision) {
          throw thMiniAppError("TH_MINI_APP_REVISION_CONFLICT", "TH Mini App changed since the expected revision.", 409, {
            expectedRevision,
            currentRevision: current.revision,
          });
        }
        const manifestDigest = ThMiniAppRecordSchema.shape.manifestDigest.parse(input.manifestDigest);
        const name = ThMiniAppRecordSchema.shape.name.parse(input.name);
        const description = input.description === undefined
          ? undefined
          : ThMiniAppRecordSchema.shape.description.parse(input.description);
        const frontend = ThMiniAppFrontendArtifactRefSchema.parse(input.frontend);
        const backend = input.backend ? ThMiniAppBackendArtifactRefSchema.parse(input.backend) : undefined;
        if (
          manifestDigest === current.manifestDigest
          && artifactRefsEqual(frontend, current.frontend)
          && artifactRefsEqual(backend, current.backend)
        ) return current;
        const revision = current.revision + 1;
        const stateRevision = current.stateRevision + 1;
        const timestamp = new Date().toISOString();
        insertRevision(current.id, revision, manifestDigest, frontend, backend, input.metadata, timestamp);
        client.prepare("UPDATE na_th_mini_apps SET name = ?, description = ?, revision = ?, state_revision = ?, updated_at = ? WHERE id = ? AND instance_id = ?")
          .run(name, description ?? null, revision, stateRevision, timestamp, current.id, current.instanceId);
        const record = readRecord(current.instanceId, current.id)!;
        insertEvent("updated", record, stateRevision, timestamp);
        return record;
      }));
    },

    setStory(instanceId: string, appId: string, expectedStateRevision: number, storyId: string | null) {
      return mutate(async () => runImmediate(client, () => {
        const current = requireRecord(instanceId, appId);
        if (current.status === "archived") throw thMiniAppError("TH_MINI_APP_ARCHIVED", "Archived TH Mini Apps cannot be changed.", 409);
        if (current.stateRevision !== expectedStateRevision) {
          throw thMiniAppError("TH_MINI_APP_STATE_CONFLICT", "TH Mini App state changed since the expected revision.", 409, {
            expectedStateRevision,
            currentStateRevision: current.stateRevision,
          });
        }
        const nextStoryId = storyId === null ? undefined : requireStory(storyId);
        if (current.storyId === nextStoryId) return current;
        const stateRevision = current.stateRevision + 1;
        const timestamp = new Date().toISOString();
        client.prepare("UPDATE na_th_mini_apps SET story_id = ?, state_revision = ?, updated_at = ? WHERE id = ? AND instance_id = ?")
          .run(nextStoryId ?? null, stateRevision, timestamp, current.id, current.instanceId);
        const record = readRecord(current.instanceId, current.id)!;
        insertEvent("updated", record, stateRevision, timestamp);
        return record;
      }));
    },

    /** Clears Story ownership before the Story row is deleted, emitting authoritative changes. */
    detachStory(storyId: string) {
      return mutate(async () => runImmediate(client, () => {
        const rows = client.prepare("SELECT id, instance_id FROM na_th_mini_apps WHERE story_id = ? ORDER BY id").all(storyId) as Row[];
        const detached: ThMiniAppRecord[] = [];
        for (const row of rows) {
          const current = readRecord(String(row.instance_id), String(row.id));
          if (!current) continue;
          const timestamp = new Date().toISOString();
          const stateRevision = current.stateRevision + 1;
          client.prepare("UPDATE na_th_mini_apps SET story_id = NULL, state_revision = ?, updated_at = ? WHERE id = ? AND instance_id = ?")
            .run(stateRevision, timestamp, current.id, current.instanceId);
          const record = readRecord(current.instanceId, current.id)!;
          insertEvent("updated", record, stateRevision, timestamp);
          detached.push(record);
        }
        return detached;
      }));
    },

    archive(instanceId: string, appId: string) {
      return mutate(async () => runImmediate(client, () => {
        const current = requireRecord(instanceId, appId);
        if (current.status === "archived") return current;
        return archiveRecord(current, new Date().toISOString());
      }));
    },

    restore(instanceId: string, appId: string) {
      return mutate(async () => runImmediate(client, () => {
        const current = requireRecord(instanceId, appId);
        if (current.status === "active") return current;
        const timestamp = new Date().toISOString();
        ensureCapacity(instanceId, timestamp, 1);
        const stateRevision = current.stateRevision + 1;
        client.prepare(`UPDATE na_th_mini_apps SET status = 'active', archived_at = NULL, idle_since_at = ?, state_revision = ?, updated_at = ?
          WHERE id = ? AND instance_id = ?`)
          .run(timestamp, stateRevision, timestamp, current.id, current.instanceId);
        const record = readRecord(current.instanceId, current.id)!;
        insertEvent("restored", record, stateRevision, timestamp);
        return record;
      }));
    },

    delete(instanceId: string, appId: string) {
      return mutate(async () => runImmediate(client, () => {
        const current = requireRecord(instanceId, appId);
        const timestamp = new Date().toISOString();
        const stateRevision = current.stateRevision + 1;
        client.prepare("DELETE FROM na_th_mini_apps WHERE id = ? AND instance_id = ?").run(current.id, current.instanceId);
        insertEvent("deleted", current, stateRevision, timestamp);
        return current;
      }));
    },

    acquireOpening(instanceId: string, appId: string, input: ThMiniAppOpenInput): Promise<ThMiniAppOpeningLease> {
      return mutate(async () => runImmediate(client, () => {
        const current = requireRecord(instanceId, appId);
        if (current.status !== "active") throw thMiniAppError("TH_MINI_APP_ARCHIVED", "Archived TH Mini Apps cannot be opened.", 409);
        if (current.revision !== input.expectedRevision || current.frontend.digest !== input.frontendDigest) {
          throw thMiniAppError("TH_MINI_APP_REVISION_CONFLICT", "The requested th-mini-app revision is no longer current.", 409, {
            expectedRevision: input.expectedRevision,
            currentRevision: current.revision,
            expectedFrontendDigest: input.frontendDigest,
            currentFrontendDigest: current.frontend.digest,
          });
        }
        const timestamp = new Date().toISOString();
        const nowMs = Date.parse(timestamp);
        const expiresAt = new Date(nowMs + TH_MINI_APP_OPENING_LEASE_TTL_MS).toISOString();
        const existing = findLease(instanceId, appId, input.clientRequestId);
        if (existing) {
          client.prepare("UPDATE na_th_mini_app_openings SET updated_at = ?, expires_at = ? WHERE lease_id = ?")
            .run(timestamp, expiresAt, String(existing.lease_id));
          return recordLease({ ...existing, updated_at: timestamp, expires_at: expiresAt }, current);
        }
        const stateRevision = current.stateRevision + 1;
        client.prepare("UPDATE na_th_mini_apps SET last_opened_at = ?, idle_since_at = ?, state_revision = ?, updated_at = ? WHERE id = ? AND instance_id = ?")
          .run(timestamp, timestamp, stateRevision, timestamp, current.id, current.instanceId);
        const record = readRecord(instanceId, appId)!;
        insertEvent("updated", record, stateRevision, timestamp);
        const leaseId = createId("th_mini_app_open");
        client.prepare(`INSERT INTO na_th_mini_app_openings
          (lease_id, instance_id, app_id, client_request_id, created_at, updated_at, expires_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .run(leaseId, instanceId, appId, input.clientRequestId, timestamp, timestamp, expiresAt);
        return recordLease({
          lease_id: leaseId,
          instance_id: instanceId,
          app_id: appId,
          expires_at: expiresAt,
        }, record);
      }));
    },

    renewOpening(instanceId: string, appId: string, leaseId: string): Promise<ThMiniAppOpeningLease> {
      return mutate(async () => runImmediate(client, () => {
        const current = requireRecord(instanceId, appId);
        if (current.status !== "active") throw thMiniAppError("TH_MINI_APP_ARCHIVED", "Archived TH Mini Apps cannot be renewed.", 409);
        const timestamp = new Date().toISOString();
        const expiresAt = new Date(Date.parse(timestamp) + TH_MINI_APP_OPENING_LEASE_TTL_MS).toISOString();
        const result = client.prepare("UPDATE na_th_mini_app_openings SET updated_at = ?, expires_at = ? WHERE lease_id = ? AND instance_id = ? AND app_id = ?")
          .run(timestamp, expiresAt, leaseId, instanceId, appId);
        if (!Number(result.changes)) throw thMiniAppError("TH_MINI_APP_OPENING_NOT_FOUND", "The th-mini-app opening lease was not found.", 404);
        return recordLease({ lease_id: leaseId, instance_id: instanceId, app_id: appId, expires_at: expiresAt }, current);
      }));
    },

    releaseOpening(instanceId: string, appId: string, leaseId: string) {
      return mutate(async () => runImmediate(client, () => {
        const result = client.prepare("DELETE FROM na_th_mini_app_openings WHERE lease_id = ? AND instance_id = ? AND app_id = ?")
          .run(leaseId, instanceId, appId);
        return Number(result.changes) > 0;
      }));
    },

    opening(instanceId: string, appId: string, leaseId: string) {
      return read(async () => {
        const row = client.prepare("SELECT * FROM na_th_mini_app_openings WHERE lease_id = ? AND instance_id = ? AND app_id = ?")
          .get(leaseId, instanceId, appId) as Row | undefined;
        if (!row || String(row.expires_at) <= new Date().toISOString()) return undefined;
        return recordLease(row, requireRecord(instanceId, appId));
      });
    },

    reconcileRetention(now = new Date().toISOString()) {
      return mutate(async () => runImmediate(client, () => {
        const archived: ThMiniAppRecord[] = [];
        const nowMs = Date.parse(now);
        client.prepare("DELETE FROM na_th_mini_app_openings WHERE expires_at <= ?").run(now);
        const instances = client.prepare("SELECT id FROM na_instances").all() as Row[];
        for (const instance of instances) {
          const instanceId = String(instance.id);
          const settings = settingsFor(instanceId);
          if (settings.idleArchiveAfterMs !== null) {
            const cutoff = new Date(nowMs - settings.idleArchiveAfterMs).toISOString();
            const idleRows = client.prepare(`SELECT a.id FROM na_th_mini_apps a
              WHERE a.instance_id = ? AND a.status = 'active' AND a.idle_since_at <= ?
                AND NOT EXISTS (SELECT 1 FROM na_th_mini_app_openings o WHERE o.app_id = a.id AND o.expires_at > ?)
              ORDER BY a.idle_since_at ASC, a.id ASC`).all(instanceId, cutoff, now) as Row[];
            for (const row of idleRows) archived.push(archiveRecord(requireRecord(instanceId, String(row.id)), now));
          }
          const excess = Math.max(0, activeCount(instanceId) - settings.maxActiveApps);
          for (const appId of archiveCandidates(instanceId, now, excess)) archived.push(archiveRecord(requireRecord(instanceId, appId), now));
        }
        return archived;
      }));
    },

    eventsAfter(instanceId: string, afterRevision = 0, limit = 500) {
      return read(async () => {
        const currentRevision = instanceRevision(instanceId);
        if (afterRevision > currentRevision) {
          return ThMiniAppEventsPageSchema.parse({ instanceId, revision: currentRevision, events: [], resetRequired: true });
        }
        const rows = client.prepare(`SELECT sequence, instance_revision, payload_json FROM na_th_mini_app_events
          WHERE instance_id = ? AND instance_revision > ? ORDER BY instance_revision ASC LIMIT ?`)
          .all(instanceId, afterRevision, Math.max(1, Math.min(limit, 1_000))) as Row[];
        const events = rows.map((row) => {
          const parsed = ThMiniAppChangeEventSchema.parse(JSON.parse(String(row.payload_json)));
          return ThMiniAppChangeEventSchema.parse({ ...parsed, revision: Number(row.instance_revision) });
        });
        return ThMiniAppEventsPageSchema.parse({
          instanceId,
          revision: events.at(-1)?.revision ?? currentRevision,
          events,
          resetRequired: false,
        });
      });
    },

    listEventsAfter(instanceId: string, afterSequence = 0, limit = 500) {
      return read(async () => {
        const rows = client.prepare(`SELECT sequence, instance_revision, payload_json FROM na_th_mini_app_events
          WHERE instance_id = ? AND sequence > ? ORDER BY sequence ASC LIMIT ?`).all(instanceId, afterSequence, Math.max(1, Math.min(limit, 1_000))) as Row[];
        return rows.map((row): ThMiniAppStoredEvent => ({
          sequence: Number(row.sequence),
          revision: Number(row.instance_revision),
          event: ThMiniAppChangeEventSchema.parse(JSON.parse(String(row.payload_json))),
        }));
      });
    },

    eventForStateRevision(instanceId: string, appId: string, stateRevision: number) {
      return read(async () => {
        const row = client.prepare(`SELECT instance_revision, payload_json FROM na_th_mini_app_events
          WHERE instance_id = ? AND app_id = ? AND state_revision = ? ORDER BY instance_revision DESC LIMIT 1`)
          .get(instanceId, appId, stateRevision) as Row | undefined;
        if (!row) return undefined;
        const event = ThMiniAppChangeEventSchema.parse(JSON.parse(String(row.payload_json)));
        return ThMiniAppChangeEventSchema.parse({ ...event, revision: Number(row.instance_revision) });
      });
    },

    liveArtifactDigests(instanceId: string) {
      return read(async () => {
        const rows = client.prepare(`SELECT DISTINCT r.manifest_digest, r.frontend_digest, r.backend_digest
          FROM na_th_mini_app_revisions r
          JOIN na_th_mini_apps a ON a.id = r.app_id
          WHERE a.instance_id = ?`).all(instanceId) as Row[];
        const manifests = new Set<string>();
        const frontend = new Set<string>();
        const backend = new Set<string>();
        for (const row of rows) {
          manifests.add(String(row.manifest_digest));
          frontend.add(String(row.frontend_digest));
          if (row.backend_digest !== null && row.backend_digest !== undefined) backend.add(String(row.backend_digest));
        }
        return {
          manifestDigests: [...manifests].sort(),
          frontendDigests: [...frontend].sort(),
          backendDigests: [...backend].sort(),
        };
      });
    },
  };
}

export type ThMiniAppRepository = ReturnType<typeof createThMiniAppRepository>;
