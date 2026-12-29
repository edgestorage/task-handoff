import crypto from "node:crypto";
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
  type ThMiniAppLifecycleInput,
  type ThMiniAppRetention,
  ThMiniAppBackendArtifactRefSchema,
  ThMiniAppOpeningLeaseSchema,
  ThMiniAppRecordSchema,
  ThMiniAppSettingsSchema,
  ThMiniAppSettingsUpdateInputSchema,
  ThMiniAppSnapshotSchema,
  ThMiniAppStoreOriginRecordSchema,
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
  type ThMiniAppStoreOriginRecord,
} from "@task-handoff/protocol/th-mini-app-internal";
import type { ThMiniAppStoreInstallCommand } from "@task-handoff/protocol/th-mini-app-store-internal";
import {
  ThMiniAppDigestSchema,
  ThMiniAppSemVerSchema,
  ThMiniAppAgentToolDescriptorSchema,
  ThMiniAppSurfaceSchema,
  ThMiniAppWidgetPreferencesSchema,
  compareThMiniAppSemVer,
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
    a.status, a.retention, a.idle_since_at, a.last_opened_at, a.archived_at, a.created_at, a.updated_at,
    r.manifest_digest, r.frontend_digest, r.frontend_size_bytes, r.frontend_file_count,
    r.backend_digest, r.backend_size_bytes, r.backend_file_count, r.surfaces_json, r.project_digest,
    so.mini_app_id AS store_mini_app_id, so.version AS store_version,
    so.package_digest AS store_package_digest, so.installed_revision AS store_installed_revision
  FROM na_th_mini_apps a
  JOIN na_th_mini_app_revisions r ON r.app_id = a.id AND r.revision = a.revision
  LEFT JOIN na_th_mini_app_store_origins so ON so.app_id = a.id
`;

export type ThMiniAppCreateInput = {
  projectDigest?: string;
  retention?: ThMiniAppRetention;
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
  projectDigest?: string;
  manifestDigest: string;
  name: string;
  description?: string;
  frontend: ThMiniAppFrontendArtifactRef;
  backend?: ThMiniAppBackendArtifactRef;
  metadata?: ThMiniAppRevisionMetadata;
};

export type ThMiniAppStorePreconditionInput = {
  requestId: string;
  requestFingerprint: string;
  miniAppId: string;
  version: string;
  packageDigest: string;
  expectedRevision?: number;
  overwriteLocalChanges: boolean;
};

export type ThMiniAppStoreCommitInput = ThMiniAppStorePreconditionInput & {
  projectDigest?: string;
  manifestDigest: string;
  name: string;
  description?: string;
  frontend: ThMiniAppFrontendArtifactRef;
  backend?: ThMiniAppBackendArtifactRef;
  metadata?: ThMiniAppRevisionMetadata;
};

export type ThMiniAppStoreInstallState = {
  app?: ThMiniAppRecord;
  origin?: ThMiniAppStoreOriginRecord;
};

export type ThMiniAppStoreCommitResult = {
  record: ThMiniAppRecord;
  created: boolean;
  replayed: boolean;
  changed: boolean;
};

export type ThMiniAppStoreInstallOperation =
  | { operation: "replay"; replay: ThMiniAppStoreCommitResult }
  | { operation: "install" | "update" | "noop"; state: ThMiniAppStoreInstallState };

export function thMiniAppStoreRequestFingerprint(command: ThMiniAppStoreInstallCommand): string {
  return crypto.createHash("sha256").update(JSON.stringify({
    miniAppId: command.entry.miniAppId,
    version: command.entry.version,
    packageDigest: command.entry.package.digest,
    packageSizeBytes: command.entry.package.sizeBytes,
    packageUrl: command.entry.package.url,
    expectedRevision: command.expectedRevision ?? null,
    overwriteLocalChanges: command.overwriteLocalChanges,
  })).digest("hex");
}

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
  const storeOrigin = row.store_mini_app_id
    ? {
      miniAppId: String(row.store_mini_app_id),
      version: String(row.store_version),
      packageDigest: String(row.store_package_digest),
      installedRevision: Number(row.store_installed_revision),
    }
    : undefined;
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
    retention: row.retention,
    hasProject: Boolean(row.project_digest),
    supportsTab: revisionSurfaces(row).includes("tab"),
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
    ...(storeOrigin ? { storeOrigin } : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  });
}

function revisionSurfaces(row: Row) {
  return z.array(ThMiniAppSurfaceSchema).min(1).max(2).parse(JSON.parse(String(row.surfaces_json ?? '["tab"]')));
}

function revisionMetadataFromRow(row: Row): ThMiniAppRevisionMetadata {
  return {
    surfaces: revisionSurfaces(row),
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
    const row = client.prepare("SELECT max_temporary_apps, temporary_idle_after_ms FROM na_th_mini_app_settings WHERE instance_id = ?")
      .get(instanceId) as Row | undefined;
    return ThMiniAppSettingsSchema.parse(row ? {
      maxTemporaryApps: Number(row.max_temporary_apps),
      temporaryIdleAfterMs: row.temporary_idle_after_ms === null ? null : Number(row.temporary_idle_after_ms),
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
    projectDigest?: string,
  ) => {
    const metadata = normalizeRevisionMetadata(metadataInput);
    client.prepare(`INSERT INTO na_th_mini_app_revisions
      (app_id, revision, manifest_digest, frontend_digest, frontend_size_bytes, frontend_file_count,
       backend_digest, backend_size_bytes, backend_file_count, surfaces_json, widget_json, agent_tools_json, created_at, project_digest)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        appId, revision, manifestDigest, frontend.digest, frontend.sizeBytes, frontend.fileCount,
        backend?.digest ?? null, backend?.sizeBytes ?? null, backend?.fileCount ?? null,
        JSON.stringify(metadata.surfaces), metadata.widget ? JSON.stringify(metadata.widget) : null,
        JSON.stringify(metadata.agentTools),
        timestamp,
        projectDigest ?? null,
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

  const storeError = (code: string, message: string, statusCode: number, details?: Record<string, unknown>) =>
    thMiniAppError(code, message, statusCode, details);

  const readStoreOrigin = (instanceId: string, miniAppId: string): ThMiniAppStoreOriginRecord | undefined => {
    const row = client.prepare(`SELECT mini_app_id, version, package_digest, installed_revision
      FROM na_th_mini_app_store_origins WHERE instance_id = ? AND mini_app_id = ?`).get(instanceId, miniAppId) as Row | undefined;
    if (!row) return undefined;
    return ThMiniAppStoreOriginRecordSchema.parse({
      miniAppId: String(row.mini_app_id),
      version: String(row.version),
      packageDigest: String(row.package_digest),
      installedRevision: Number(row.installed_revision),
    });
  };

  const readStoreInstallState = (instanceId: string, miniAppId: string): ThMiniAppStoreInstallState => {
    const row = client.prepare(`SELECT app_id, mini_app_id, version, package_digest, installed_revision
      FROM na_th_mini_app_store_origins WHERE instance_id = ? AND mini_app_id = ?`).get(instanceId, miniAppId) as Row | undefined;
    if (!row) return {};
    const origin = ThMiniAppStoreOriginRecordSchema.parse({
      miniAppId: String(row.mini_app_id),
      version: String(row.version),
      packageDigest: String(row.package_digest),
      installedRevision: Number(row.installed_revision),
    });
    const app = readRecord(instanceId, String(row.app_id));
    if (!app) {
      throw storeError("TH_MINI_APP_STORE_OPERATION_CONFLICT", "The installed store origin no longer matches an App record.", 409);
    }
    return { app, origin };
  };

  const normalizeStorePreconditionInput = (input: ThMiniAppStorePreconditionInput): ThMiniAppStorePreconditionInput => ({
    requestId: z.string().trim().min(1).max(160).parse(input.requestId),
    requestFingerprint: z.string().regex(/^[a-f0-9]{64}$/).parse(input.requestFingerprint),
    miniAppId: ThMiniAppIdSchema.parse(input.miniAppId),
    version: ThMiniAppSemVerSchema.parse(input.version),
    packageDigest: ThMiniAppDigestSchema.parse(input.packageDigest),
    ...(input.expectedRevision === undefined ? {} : { expectedRevision: z.number().int().positive().parse(input.expectedRevision) }),
    overwriteLocalChanges: Boolean(input.overwriteLocalChanges),
  });

  const assertStorePreconditions = (
    state: ThMiniAppStoreInstallState,
    input: ThMiniAppStorePreconditionInput,
  ): "install" | "update" | "noop" => {
    if (!state.app || !state.origin) {
      if (input.expectedRevision !== undefined) {
        throw storeError("TH_MINI_APP_STORE_OPERATION_CONFLICT", "This TH Mini App is not installed from the store; omit expectedRevision for the first installation.", 409);
      }
      return "install";
    }
    if (state.app.status === "archived") throw thMiniAppError("TH_MINI_APP_ARCHIVED", "Archived TH Mini Apps cannot accept a store update.", 409);
    if (input.expectedRevision === undefined) {
      throw storeError("TH_MINI_APP_STORE_OPERATION_CONFLICT", "An explicit expectedRevision is required to update an installed store TH Mini App.", 409);
    }
    if (state.app.revision !== input.expectedRevision) {
      throw thMiniAppError("TH_MINI_APP_REVISION_CONFLICT", "TH Mini App changed since the expected revision.", 409, {
        expectedRevision: input.expectedRevision,
        currentRevision: state.app.revision,
      });
    }
    const comparison = compareThMiniAppSemVer(input.version, state.origin.version);
    if (comparison < 0) {
      throw storeError("TH_MINI_APP_STORE_DOWNGRADE", "Store updates cannot downgrade a TH Mini App to a lower SemVer version.", 409, {
        installedVersion: state.origin.version,
        requestedVersion: input.version,
      });
    }
    if (comparison === 0 && (input.version !== state.origin.version || input.packageDigest !== state.origin.packageDigest)) {
      throw storeError("TH_MINI_APP_STORE_VERSION_CONFLICT", "The requested package conflicts with the installed version at the same SemVer precedence.", 409, {
        installedVersion: state.origin.version,
        requestedVersion: input.version,
      });
    }
    const locallyModified = state.app.revision !== state.origin.installedRevision;
    if (locallyModified && !input.overwriteLocalChanges) {
      throw storeError("TH_MINI_APP_STORE_LOCAL_MODIFICATIONS", "The installed TH Mini App has local modifications that require explicit overwrite confirmation.", 409, {
        currentRevision: state.app.revision,
        installedRevision: state.origin.installedRevision,
        miniAppId: state.origin.miniAppId,
      });
    }
    if (comparison === 0 && !locallyModified) return "noop";
    return "update";
  };

  const readStoreRequest = (instanceId: string, requestId: string, requestFingerprint: string): ThMiniAppStoreCommitResult | undefined => {
    const row = client.prepare(`SELECT request_fingerprint, result_json FROM na_th_mini_app_store_requests
      WHERE instance_id = ? AND request_id = ?`).get(instanceId, requestId) as Row | undefined;
    if (!row) return undefined;
    if (String(row.request_fingerprint) !== requestFingerprint) {
      throw storeError("TH_MINI_APP_STORE_OPERATION_CONFLICT", "This requestId was already used for a different store operation.", 409);
    }
    const stored = JSON.parse(String(row.result_json)) as { record?: unknown; created?: unknown };
    return {
      record: ThMiniAppRecordSchema.parse(stored.record),
      created: Boolean(stored.created),
      replayed: true,
      changed: false,
    };
  };

  const writeStoreRequest = (
    instanceId: string,
    input: ThMiniAppStorePreconditionInput,
    record: ThMiniAppRecord,
    created: boolean,
    timestamp: string,
  ) => {
    client.prepare(`INSERT INTO na_th_mini_app_store_requests
      (instance_id, request_id, request_fingerprint, mini_app_id, result_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(
      instanceId,
      input.requestId,
      input.requestFingerprint,
      input.miniAppId,
      JSON.stringify({ record, created }),
      timestamp,
    );
  };

  const upsertStoreOrigin = (
    appId: string,
    instanceId: string,
    input: ThMiniAppStorePreconditionInput,
    installedRevision: number,
    timestamp: string,
  ) => {
    client.prepare(`INSERT INTO na_th_mini_app_store_origins
      (app_id, instance_id, mini_app_id, version, package_digest, installed_revision, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(app_id) DO UPDATE SET
        version = excluded.version,
        package_digest = excluded.package_digest,
        installed_revision = excluded.installed_revision,
        updated_at = excluded.updated_at`).run(
      appId, instanceId, input.miniAppId, input.version, input.packageDigest, installedRevision, timestamp, timestamp,
    );
  };

  const deleteRecord = (record: ThMiniAppRecord, timestamp: string) => {
    client.prepare("DELETE FROM na_th_mini_apps WHERE id = ? AND instance_id = ?").run(record.id, record.instanceId);
    client.prepare("INSERT INTO na_th_mini_app_pending_cleanup (instance_id, app_id) VALUES (?, ?)").run(record.instanceId, record.id);
    insertEvent("deleted", record, record.stateRevision + 1, timestamp);
    return record;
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

    storeInstallReplay(instanceId: string, requestId: string, requestFingerprint: string) {
      return read(async () => {
        requireInstance(instanceId);
        return readStoreRequest(instanceId, requestId, requestFingerprint);
      });
    },

    storeOriginState(instanceId: string, miniAppId: string): Promise<ThMiniAppStoreInstallState> {
      return read(async () => {
        requireInstance(instanceId);
        return readStoreInstallState(instanceId, ThMiniAppIdSchema.parse(miniAppId));
      });
    },

    storeInstallOperation(instanceId: string, rawInput: ThMiniAppStorePreconditionInput): Promise<ThMiniAppStoreInstallOperation> {
      return read(async () => {
        requireInstance(instanceId);
        const input = normalizeStorePreconditionInput(rawInput);
        const replay = readStoreRequest(instanceId, input.requestId, input.requestFingerprint);
        if (replay) return { operation: "replay" as const, replay };
        const state = readStoreInstallState(instanceId, input.miniAppId);
        const operation = assertStorePreconditions(state, input);
        return { operation, state };
      });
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
          temporaryAppCount: apps.filter((app) => app.retention === "temporary").length,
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
          (instance_id, max_temporary_apps, temporary_idle_after_ms, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(instance_id) DO UPDATE SET
            max_temporary_apps = excluded.max_temporary_apps,
            temporary_idle_after_ms = excluded.temporary_idle_after_ms,
            updated_at = excluded.updated_at`)
          .run(instanceId, settings.maxTemporaryApps, settings.temporaryIdleAfterMs, timestamp);
        return settings;
      }));
    },

    storeInstallNoop(instanceId: string, rawInput: ThMiniAppStorePreconditionInput) {
      return mutate(async () => runImmediate(client, () => {
        requireInstance(instanceId);
        const input = normalizeStorePreconditionInput(rawInput);
        const replay = readStoreRequest(instanceId, input.requestId, input.requestFingerprint);
        if (replay) return replay;
        const state = readStoreInstallState(instanceId, input.miniAppId);
        const operation = assertStorePreconditions(state, input);
        if (operation !== "noop" || !state.app) {
          throw storeError("TH_MINI_APP_STORE_OPERATION_CONFLICT", "The store installation changed before the request could be recorded.", 409);
        }
        const timestamp = new Date().toISOString();
        writeStoreRequest(instanceId, input, state.app, false, timestamp);
        return { record: state.app, created: false, replayed: false, changed: false };
      }));
    },

    commitStoreInstall(instanceId: string, rawInput: ThMiniAppStoreCommitInput): Promise<ThMiniAppStoreCommitResult> {
      return mutate(async () => runImmediate(client, () => {
        requireInstance(instanceId);
        const input = normalizeStorePreconditionInput(rawInput);
        const replay = readStoreRequest(instanceId, input.requestId, input.requestFingerprint);
        if (replay) return replay;
        const state = readStoreInstallState(instanceId, input.miniAppId);
        const operation = assertStorePreconditions(state, input);
        const timestamp = new Date().toISOString();
        if (operation === "noop" && state.app) {
          writeStoreRequest(instanceId, input, state.app, false, timestamp);
          return { record: state.app, created: false, replayed: false, changed: false };
        }
        const manifestDigest = ThMiniAppRecordSchema.shape.manifestDigest.parse(rawInput.manifestDigest);
        const name = ThMiniAppRecordSchema.shape.name.parse(rawInput.name);
        const description = rawInput.description?.trim()
          ? ThMiniAppRecordSchema.shape.description.parse(rawInput.description)
          : undefined;
        const frontend = ThMiniAppFrontendArtifactRefSchema.parse(rawInput.frontend);
        const backend = rawInput.backend ? ThMiniAppBackendArtifactRefSchema.parse(rawInput.backend) : undefined;
        let record: ThMiniAppRecord;
        let created = false;
        if (operation === "install") {
          const id = createId("th_mini_app");
          client.prepare(`INSERT INTO na_th_mini_apps
            (id, instance_id, story_id, name, description, retention, revision, state_revision, status,
             idle_since_at, last_opened_at, archived_at, created_at, updated_at)
            VALUES (?, ?, NULL, ?, ?, 'saved', 1, 1, 'active', ?, NULL, NULL, ?, ?)`)
            .run(id, instanceId, name, description ?? null, timestamp, timestamp, timestamp);
          insertRevision(id, 1, manifestDigest, frontend, backend, rawInput.metadata, timestamp, rawInput.projectDigest);
          upsertStoreOrigin(id, instanceId, input, 1, timestamp);
          record = readRecord(instanceId, id)!;
          insertEvent("created", record, 1, timestamp);
          created = true;
        } else {
          const current = state.app;
          const origin = state.origin;
          if (!current || !origin) {
            throw storeError("TH_MINI_APP_STORE_OPERATION_CONFLICT", "The installed store origin was not available for update.", 409);
          }
          const revision = current.revision + 1;
          const stateRevision = current.stateRevision + 1;
          insertRevision(current.id, revision, manifestDigest, frontend, backend, rawInput.metadata, timestamp, rawInput.projectDigest);
          client.prepare("UPDATE na_th_mini_apps SET name = ?, description = ?, revision = ?, state_revision = ?, updated_at = ? WHERE id = ? AND instance_id = ?")
            .run(name, description ?? null, revision, stateRevision, timestamp, current.id, current.instanceId);
          upsertStoreOrigin(current.id, instanceId, input, revision, timestamp);
          record = readRecord(instanceId, current.id)!;
          insertEvent("updated", record, stateRevision, timestamp);
        }
        writeStoreRequest(instanceId, input, record, created, timestamp);
        return { record, created, replayed: false, changed: true };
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
        const id = createId("th_mini_app");
        client.prepare(`INSERT INTO na_th_mini_apps
          (id, instance_id, story_id, name, description, retention, revision, state_revision, status,
           idle_since_at, last_opened_at, archived_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 1, 1, 'active', ?, NULL, NULL, ?, ?)`)
          .run(id, instanceId, storyId ?? null, name, description ?? null, input.retention ?? "temporary", timestamp, timestamp, timestamp);
        insertRevision(id, 1, manifestDigest, frontend, backend, input.metadata, timestamp, input.projectDigest);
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
          && (client.prepare("SELECT project_digest FROM na_th_mini_app_revisions WHERE app_id = ? AND revision = ?")
            .get(appId, current.revision) as Row).project_digest === (input.projectDigest ?? null)
          && artifactRefsEqual(frontend, current.frontend)
          && artifactRefsEqual(backend, current.backend)
        ) return current;
        const revision = current.revision + 1;
        const stateRevision = current.stateRevision + 1;
        const timestamp = new Date().toISOString();
        insertRevision(current.id, revision, manifestDigest, frontend, backend, input.metadata, timestamp, input.projectDigest);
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
        const stateRevision = current.stateRevision + 1;
        client.prepare(`UPDATE na_th_mini_apps SET status = 'active', archived_at = NULL, idle_since_at = ?, state_revision = ?, updated_at = ?
          WHERE id = ? AND instance_id = ?`)
          .run(timestamp, stateRevision, timestamp, current.id, current.instanceId);
        const record = readRecord(current.instanceId, current.id)!;
        insertEvent("restored", record, stateRevision, timestamp);
        return record;
      }));
    },

    projectDigest(instanceId: string, appId: string, expectedRevision: number) {
      return read(async () => {
        const current = requireRecord(instanceId, appId);
        if (current.revision !== expectedRevision) throw thMiniAppError("TH_MINI_APP_REVISION_CONFLICT", "Project revision changed.", 409);
        const row = client.prepare("SELECT project_digest FROM na_th_mini_app_revisions WHERE app_id = ? AND revision = ?")
          .get(appId, expectedRevision) as Row;
        if (!row.project_digest) throw thMiniAppError("TH_MINI_APP_PROJECT_MISSING", "Project files are unavailable.", 404);
        return String(row.project_digest);
      });
    },

    lifecycle(instanceId: string, appId: string, input: ThMiniAppLifecycleInput) {
      return mutate(async () => runImmediate(client, () => {
        const current = requireRecord(instanceId, appId);
        if (current.revision !== input.expectedRevision) {
          throw thMiniAppError("TH_MINI_APP_REVISION_CONFLICT", "The project changed before the operation completed.", 409);
        }
        const timestamp = new Date().toISOString();
        if (input.action === "fork") {
          const id = createId("th_mini_app");
          client.prepare(`INSERT INTO na_th_mini_apps
            (id, instance_id, name, description, retention, revision, state_revision, status, idle_since_at, created_at, updated_at)
            VALUES (?, ?, ?, ?, 'saved', 1, 1, 'active', ?, ?, ?)`)
            .run(id, instanceId, `${current.name.slice(0, 112)} (copy)`, current.description ?? null, timestamp, timestamp, timestamp);
          const source = client.prepare("SELECT * FROM na_th_mini_app_revisions WHERE app_id = ? AND revision = ?")
            .get(appId, current.revision) as Row;
          insertRevision(id, 1, current.manifestDigest, current.frontend, current.backend, revisionMetadataFromRow(source), timestamp,
            source.project_digest ? String(source.project_digest) : undefined);
          const copy = requireRecord(instanceId, id);
          insertEvent("created", copy, 1, timestamp);
          return copy;
        }
        const retention = input.action === "save" ? "saved" : "temporary";
        if (current.retention === retention) return current;
        if (current.storeOrigin) throw thMiniAppError("TH_MINI_APP_STORE_INSTALLED", "Uninstall the store app instead.", 409);
        client.prepare(`UPDATE na_th_mini_apps SET retention = ?, state_revision = state_revision + 1,
          idle_since_at = ?, updated_at = ? WHERE instance_id = ? AND id = ?`)
          .run(retention, timestamp, timestamp, instanceId, appId);
        const record = requireRecord(instanceId, appId);
        insertEvent("updated", record, record.stateRevision, timestamp);
        return record;
      }));
    },

    delete(instanceId: string, appId: string) {
      return mutate(async () => runImmediate(client, () => {
        const current = requireRecord(instanceId, appId);
        return deleteRecord(current, new Date().toISOString());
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

    reconcileRetention(now = new Date().toISOString(), options: {
      instanceId?: string;
      clear?: boolean;
      busy?: (appId: string) => boolean;
    } = {}) {
      return mutate(async () => runImmediate(client, () => {
        const removed: ThMiniAppRecord[] = [];
        client.prepare("DELETE FROM na_th_mini_app_openings WHERE expires_at <= ?").run(now);
        const instances = options.instanceId ? [{ id: options.instanceId }] : client.prepare("SELECT id FROM na_instances").all() as Row[];
        for (const instance of instances) {
          const instanceId = String(instance.id);
          const settings = settingsFor(instanceId);
          const cutoff = settings.temporaryIdleAfterMs === null ? -Infinity : Date.parse(now) - settings.temporaryIdleAfterMs;
          const rows = client.prepare(`SELECT a.id, a.idle_since_at,
            EXISTS (SELECT 1 FROM na_th_mini_app_openings o WHERE o.app_id = a.id)
            OR EXISTS (SELECT 1 FROM na_th_mini_app_session_widgets w WHERE w.instance_id = a.instance_id AND w.app_id = a.id) AS opened
            FROM na_th_mini_apps a WHERE a.instance_id = ? AND a.retention = 'temporary'
            ORDER BY a.idle_since_at, a.id`).all(instanceId) as Row[];
          let excess = rows.length - settings.maxTemporaryApps;
          for (const row of rows) {
            if (!options.clear && excess <= 0 && Date.parse(String(row.idle_since_at)) > cutoff) break;
            const appId = String(row.id);
            if (row.opened || options.busy?.(appId)) continue;
            removed.push(deleteRecord(requireRecord(instanceId, appId), now));
            excess--;
          }
        }
        return removed;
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
        const events = [];
        for (const row of rows) {
          const payload = JSON.parse(String(row.payload_json));
          if (payload.app && (payload.app.supportsTab === undefined || payload.app.hasProject === undefined)) {
            return ThMiniAppEventsPageSchema.parse({ instanceId, revision: currentRevision, events: [], resetRequired: true });
          }
          events.push(ThMiniAppChangeEventSchema.parse({ ...payload, revision: Number(row.instance_revision) }));
        }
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

    pendingCleanup(instanceId: string) {
      return read(async () => {
        const rows = client.prepare(`SELECT app_id FROM na_th_mini_app_pending_cleanup
          WHERE instance_id = ? ORDER BY app_id LIMIT 1000`).all(instanceId) as Row[];
        return rows.map((row) => String(row.app_id));
      });
    },

    acknowledgeCleanup(instanceId: string, appIds: string[]) {
      return mutate(async () => runImmediate(client, () => {
        const remove = client.prepare("DELETE FROM na_th_mini_app_pending_cleanup WHERE instance_id = ? AND app_id = ?");
        for (const appId of appIds) remove.run(instanceId, appId);
      }));
    },

    liveArtifactDigests(instanceId: string) {
      return read(async () => {
        const rows = client.prepare(`SELECT DISTINCT r.manifest_digest, r.frontend_digest, r.backend_digest, r.project_digest
          FROM na_th_mini_app_revisions r
          JOIN na_th_mini_apps a ON a.id = r.app_id
          WHERE a.instance_id = ?`).all(instanceId) as Row[];
        const manifests = new Set<string>();
        const projects = new Set<string>();
        const frontend = new Set<string>();
        const backend = new Set<string>();
        for (const row of rows) {
          manifests.add(String(row.manifest_digest));
          if (row.project_digest) projects.add(String(row.project_digest));
          frontend.add(String(row.frontend_digest));
          if (row.backend_digest !== null && row.backend_digest !== undefined) backend.add(String(row.backend_digest));
        }
        return {
          manifestDigests: [...manifests].sort(),
          projectDigests: [...projects].sort(),
          frontendDigests: [...frontend].sort(),
          backendDigests: [...backend].sort(),
        };
      });
    },
  };
}

export type ThMiniAppRepository = ReturnType<typeof createThMiniAppRepository>;
