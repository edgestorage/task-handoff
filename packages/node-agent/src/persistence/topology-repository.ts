import type { DatabaseSync } from "node:sqlite";
import {
  CONTROL_PLANE_PROTOCOL_VERSION,
  ControlledInstanceSchema,
  safeParseStoredControlledInstance,
  NodeLocalFolderSchema,
  NodeRuntimeSchema,
  sanitizeStoredControlledInstance,
  sanitizeStoredNodeLocalFolder,
  type ControlledInstance,
  type NodeLocalFolder,
  type NodeRuntime,
} from "@task-handoff/protocol/control-plane";

import { registerAfterCommit } from "./transaction-journal.ts";

type Row = Record<string, unknown>;

const observationFields = [
  "health", "connectionStatus", "agentStatus", "targetStatus", "uiAccessStatus", "ready",
  "protocolVersion", "instanceVersion", "build", "runtimeVersion", "capabilities", "appInventory",
  "target", "access", "apps", "aiSessions", "triggers", "runtime", "workspace", "lastHeartbeatAt",
] as const satisfies readonly (keyof ControlledInstance)[];

function json(value: unknown) {
  return JSON.stringify(value ?? null);
}

function parseJson<T>(value: unknown): T {
  return JSON.parse(String(value)) as T;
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

export type InitializationMarker = {
  key: string;
  instanceId?: string;
  createdAt: string;
};

export class NodeIdentityRepository {
  private readonly client: DatabaseSync;
  constructor(client: DatabaseSync) { this.client = client; }

  get() {
    return this.client.prepare("SELECT node_id, created_at, updated_at FROM na_node_identity WHERE singleton_key = 1").get() as {
      node_id: string; created_at: string; updated_at: string;
    } | undefined;
  }

  ensure(nodeId: string, timestamp: string) {
    const current = this.get();
    if (current && current.node_id !== nodeId) {
      throw persistenceError("NODE_AGENT_IDENTITY_MISMATCH", `Stored node identity ${current.node_id} does not match ${nodeId}.`);
    }
    if (!current) {
      this.client.prepare("INSERT INTO na_node_identity (singleton_key, node_id, created_at, updated_at) VALUES (1, ?, ?, ?)").run(nodeId, timestamp, timestamp);
    }
    return this.get()!;
  }
}

export class InitializationMarkerRepository {
  private readonly client: DatabaseSync;
  constructor(client: DatabaseSync) { this.client = client; }

  get(key: string): InitializationMarker | undefined {
    const row = this.client.prepare("SELECT key, instance_id, created_at FROM na_initialization_markers WHERE key = ?").get(key) as Row | undefined;
    return row ? {
      key: String(row.key),
      ...(row.instance_id ? { instanceId: String(row.instance_id) } : {}),
      createdAt: String(row.created_at),
    } : undefined;
  }

  put(input: InitializationMarker): InitializationMarker {
    this.client.prepare(`INSERT INTO na_initialization_markers (key, instance_id, created_at)
      VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING`)
      .run(input.key, input.instanceId ?? null, input.createdAt);
    return this.get(input.key)!;
  }
}

export class LocalFolderRepository {
  private readonly client: DatabaseSync;
  constructor(client: DatabaseSync) { this.client = client; }

  list(): NodeLocalFolder[] {
    return (this.client.prepare("SELECT * FROM na_local_folders ORDER BY id").all() as Row[]).map(folderFromRow);
  }

  get(id: string): NodeLocalFolder | undefined {
    const row = this.client.prepare("SELECT * FROM na_local_folders WHERE id = ?").get(id) as Row | undefined;
    return row ? folderFromRow(row) : undefined;
  }

  put(input: NodeLocalFolder): NodeLocalFolder {
    const value = NodeLocalFolderSchema.parse(sanitizeStoredNodeLocalFolder(input));
    this.client.prepare(`INSERT INTO na_local_folders (id, node_id, name, path, labels_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET node_id=excluded.node_id, name=excluded.name, path=excluded.path,
        labels_json=excluded.labels_json, updated_at=excluded.updated_at`)
      .run(value.id, value.nodeId, value.name, value.path, json(value.labels), value.createdAt, value.updatedAt);
    return value;
  }

  delete(id: string) {
    return Number(this.client.prepare("DELETE FROM na_local_folders WHERE id = ?").run(id).changes) > 0;
  }
}

export class RuntimeRepository {
  private readonly client: DatabaseSync;
  constructor(client: DatabaseSync) { this.client = client; }

  list(): NodeRuntime[] {
    return (this.client.prepare("SELECT * FROM na_runtimes ORDER BY id").all() as Row[]).map(runtimeFromRow);
  }

  get(id: string): NodeRuntime | undefined {
    const row = this.client.prepare("SELECT * FROM na_runtimes WHERE id = ?").get(id) as Row | undefined;
    return row ? runtimeFromRow(row) : undefined;
  }

  put(input: NodeRuntime): NodeRuntime {
    const value = NodeRuntimeSchema.parse(input);
    this.client.prepare(`INSERT INTO na_runtimes (id, node_id, name, type, status, access_strategy, capabilities_json, labels_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET node_id=excluded.node_id, name=excluded.name, type=excluded.type,
        status=excluded.status, access_strategy=excluded.access_strategy, capabilities_json=excluded.capabilities_json,
        labels_json=excluded.labels_json, updated_at=excluded.updated_at`)
      .run(value.id, value.nodeId, value.name, value.type, value.status, value.accessStrategy, json(value.capabilities), json(value.labels), value.createdAt, value.updatedAt);
    return value;
  }

  delete(id: string) {
    try {
      return Number(this.client.prepare("DELETE FROM na_runtimes WHERE id = ?").run(id).changes) > 0;
    } catch (error) {
      if (String(error).includes("FOREIGN KEY constraint failed")) {
        throw persistenceError("NODE_RUNTIME_IN_USE", `Runtime ${id} is used by a controlled instance.`, 409);
      }
      throw error;
    }
  }
}

export class InstanceRepository {
  private readonly client: DatabaseSync;
  private cache?: {
    dataVersion: number;
    entries: Map<string, { value?: ControlledInstance; error?: Error }>;
  };
  constructor(client: DatabaseSync) { this.client = client; }

  afterCommit(callback: () => void) { registerAfterCommit(this.client, callback); }

  invalidate() {
    this.cache = undefined;
  }

  list(): ControlledInstance[] {
    return [...this.snapshot().entries.values()].flatMap((entry) => entry.value ? [structuredClone(entry.value)] : []);
  }

  get(id: string): ControlledInstance | undefined {
    const entry = this.snapshot().entries.get(id);
    if (!entry) return undefined;
    if (entry.error) throw entry.error;
    return structuredClone(entry.value!);
  }

  // Fleet reads and heartbeat fan-out repeatedly need the same persisted
  // snapshot. Sanitizing and Zod-parsing every instance on each call dominates
  // idle allocation, while the process is the only writer. Cache the parsed
  // projection and use SQLite's cross-connection data_version as the external
  // invalidation anchor; callers still receive independent mutable copies.
  private snapshot() {
    const dataVersion = Number((this.client.prepare("PRAGMA data_version").get() as { data_version?: number }).data_version || 0);
    // Reads inside an open transaction may include uncommitted writes. Do not
    // publish those rows into the cache, because a later rollback cannot be
    // observed through data_version on the same connection.
    const inTransaction = Boolean((this.client as DatabaseSync & { isTransaction?: boolean }).isTransaction);
    if (!inTransaction && this.cache?.dataVersion === dataVersion) return this.cache;
    const entries = new Map<string, { value?: ControlledInstance; error?: Error }>();
    const rows = this.client.prepare(`SELECT i.*, o.health, o.connection_status, o.ready, o.observed_json,
      o.last_heartbeat_at, o.updated_at AS observation_updated_at
      FROM na_instances i LEFT JOIN na_instance_observations o ON o.instance_id = i.id ORDER BY i.id`).all() as Row[];
    for (const row of rows) {
      const id = String(row.id);
      const parsed = instanceFromRow(this.client, row);
      if (parsed.success) {
        entries.set(id, { value: parsed.data });
      } else {
        const detail = parsed.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; ");
        entries.set(id, {
          error: Object.assign(
            new Error(`Stored instance ${id} is not compatible with protocol ${CONTROL_PLANE_PROTOCOL_VERSION}: ${detail}`),
            { statusCode: 409, code: "NODE_INSTANCE_PAYLOAD_INVALID" },
          ),
        });
      }
    }
    const snapshot = { dataVersion, entries };
    if (!inTransaction) this.cache = snapshot;
    return snapshot;
  }

  put(input: ControlledInstance): ControlledInstance {
    const parsed = ControlledInstanceSchema.parse(sanitizeStoredControlledInstance(input));
    return runImmediate(this.client, () => {
      const current = this.client.prepare("SELECT state_revision, registration_credential FROM na_instances WHERE id = ?").get(parsed.id) as Row | undefined;
      const stateRevision = Math.max(parsed.stateRevision || 0, Number(current?.state_revision) || 0) + 1;
      const registrationCredential = parsed.registrationToken || (current?.registration_credential as string | undefined);
      const desired = desiredProjection({ ...parsed, stateRevision });
      const observed = observationProjection(parsed);
      // This column is only a referential projection of the operator folder set;
      // the instance source itself stays authoritative in `desired_json`. A
      // node-agent-owned built-in project folder is derived and has no row here,
      // so only a real operator folder reference may be persisted — otherwise the
      // insert would break the foreign key that keeps folder deletion consistent.
      const requestedSourceFolderId = parsed.source.type === "local-folder" ? parsed.source.localFolderId : undefined;
      const sourceLocalFolderId = requestedSourceFolderId
        && this.client.prepare("SELECT 1 AS present FROM na_local_folders WHERE id = ?").get(requestedSourceFolderId)
        ? requestedSourceFolderId
        : undefined;
      this.client.prepare(`INSERT INTO na_instances
        (id, node_id, runtime_id, source_local_folder_id, name, status, state_revision, process_incarnation_id,
         registration_credential, desired_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET node_id=excluded.node_id, runtime_id=excluded.runtime_id,
          source_local_folder_id=excluded.source_local_folder_id, name=excluded.name, status=excluded.status,
          state_revision=excluded.state_revision, process_incarnation_id=excluded.process_incarnation_id,
          registration_credential=excluded.registration_credential, desired_json=excluded.desired_json,
          updated_at=excluded.updated_at`)
        .run(parsed.id, parsed.nodeId, parsed.runtimeId, sourceLocalFolderId ?? null, parsed.name, parsed.status, stateRevision,
          parsed.processIncarnationId ?? null, registrationCredential ?? null, json(desired), parsed.createdAt, parsed.updatedAt);
      this.client.prepare(`INSERT INTO na_instance_observations
        (instance_id, health, connection_status, ready, observed_json, last_heartbeat_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(instance_id) DO UPDATE SET health=excluded.health, connection_status=excluded.connection_status,
          ready=excluded.ready, observed_json=excluded.observed_json, last_heartbeat_at=excluded.last_heartbeat_at,
          updated_at=excluded.updated_at`)
        .run(parsed.id, parsed.health, parsed.connectionStatus, parsed.ready ? 1 : 0, json(observed), parsed.lastHeartbeatAt ?? null, parsed.updatedAt);
      this.invalidate();
      return this.get(parsed.id)!;
    });
  }

  putObservation(input: ControlledInstance): ControlledInstance {
    let parsed = ControlledInstanceSchema.parse(sanitizeStoredControlledInstance(input));
    return runImmediate(this.client, () => {
      const current = this.client.prepare("SELECT status, state_revision, registration_credential FROM na_instances WHERE id = ?").get(parsed.id) as Row | undefined;
      if (!current) throw persistenceError("NODE_INSTANCE_NOT_FOUND", `Instance ${parsed.id} was not found.`, 404);
      const intent = new InstanceOperationIntentRepository(this.client).get(parsed.id);
      if (intent && ["stop", "delete"].includes(intent.action)) {
        parsed = { ...parsed, status: intent.action === "delete" ? "deleting" : ["created", "provisioning", "stopped"].includes(String(current.status)) ? current.status as ControlledInstance["status"] : "stopping", ready: false };
      }
      const stateRevision = Math.max(parsed.stateRevision || 0, Number(current.state_revision) || 0) + 1;
      const registrationCredential = parsed.registrationToken || (current.registration_credential as string | undefined);
      this.client.prepare(`UPDATE na_instances SET status = ?, state_revision = ?, process_incarnation_id = ?,
        registration_credential = ?, updated_at = ? WHERE id = ?`)
        .run(parsed.status, stateRevision, parsed.processIncarnationId ?? null, registrationCredential ?? null, parsed.updatedAt, parsed.id);
      this.client.prepare(`INSERT INTO na_instance_observations
        (instance_id, health, connection_status, ready, observed_json, last_heartbeat_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(instance_id) DO UPDATE SET health=excluded.health, connection_status=excluded.connection_status,
          ready=excluded.ready, observed_json=excluded.observed_json, last_heartbeat_at=excluded.last_heartbeat_at,
          updated_at=excluded.updated_at`)
        .run(parsed.id, parsed.health, parsed.connectionStatus, parsed.ready ? 1 : 0, json(observationProjection(parsed)), parsed.lastHeartbeatAt ?? null, parsed.updatedAt);
      this.invalidate();
      return this.get(parsed.id)!;
    });
  }

  delete(id: string) {
    const deleted = Number(this.client.prepare("DELETE FROM na_instances WHERE id = ?").run(id).changes) > 0;
    if (deleted) this.invalidate();
    return deleted;
  }
}

/** The accepted user request survives observation changes and process crashes. */
export type InstanceOperationIntent = {
  action: "start" | "restart" | "stop";
  requestRevision: number;
} | {
  action: "delete";
  requestRevision: number;
  deleteVolumes: boolean;
};
export type InstanceOperationRequest = { action: "start" | "restart" | "stop" } | { action: "delete"; deleteVolumes: boolean };

export class InstanceOperationIntentRepository {
  private readonly client: DatabaseSync;
  constructor(client: DatabaseSync) { this.client = client; }

  get(instanceId: string): InstanceOperationIntent | undefined {
    const row = this.client.prepare("SELECT action, request_revision, delete_volumes FROM na_instance_operation_intents WHERE instance_id = ?").get(instanceId) as Row | undefined;
    if (!row) return undefined;
    // Explicit projection ignores future columns. Invalid required authority must
    // fail closed instead of falling back to a possibly stale observation.
    const action = row.action;
    const requestRevision = Number(row.request_revision);
    if (!Number.isSafeInteger(requestRevision) || requestRevision <= 0
      || !["start", "restart", "stop", "delete"].includes(String(action))) {
      throw persistenceError("INSTANCE_OPERATION_INTENT_INVALID", "Stored instance operation intent is invalid.");
    }
    if (action === "delete") {
      if (row.delete_volumes !== 0 && row.delete_volumes !== 1) throw persistenceError("INSTANCE_OPERATION_INTENT_INVALID", "Stored deletion policy is invalid.");
      return { action, requestRevision, deleteVolumes: row.delete_volumes === 1 };
    }
    return { action: action as "start" | "restart" | "stop", requestRevision };
  }

  put(instanceId: string, intent: InstanceOperationIntent) {
    this.client.prepare(`INSERT INTO na_instance_operation_intents (instance_id, action, request_revision, delete_volumes)
      VALUES (?, ?, ?, ?) ON CONFLICT(instance_id) DO UPDATE SET action=excluded.action,
      request_revision=excluded.request_revision, delete_volumes=excluded.delete_volumes`)
      .run(instanceId, intent.action, intent.requestRevision, intent.action === "delete" ? Number(intent.deleteVolumes) : null);
    return this.get(instanceId)!;
  }
}

export type RetainedClaim = {
  id: string; storageOwnerId: string; allocationId: string | null; claimUid: string;
  recovery: Pick<ControlledInstance, 'name' | 'runtimeId' | 'imageSelection' | 'imageSnapshot' | 'source'>;
  retainedAt: string; deleting: boolean;
};

export class KubernetesClaimRepository {
  private readonly client: DatabaseSync;
  constructor(client: DatabaseSync) { this.client = client; }

  reserve(instanceId: string, allocationId: string) {
    this.client.prepare("INSERT INTO na_kubernetes_claims (instance_id, allocation_id) VALUES (?, ?)").run(instanceId, allocationId);
  }

  get(instanceId: string) {
    return this.client.prepare("SELECT allocation_id AS allocationId, claim_uid AS claimUid, storage_owner_id AS storageOwnerId FROM na_kubernetes_claims WHERE instance_id = ?")
      .get(instanceId) as { allocationId: string | null; claimUid: string | null; storageOwnerId?: string | null } | undefined;
  }

  reservedOwner(id: string) {
    return Boolean(this.client.prepare(`SELECT 1 FROM na_retained_kubernetes_storage WHERE storage_owner_id = ?
      UNION ALL SELECT 1 FROM na_kubernetes_claims WHERE storage_owner_id = ?`).get(id, id));
  }

  retain(id: string, instance: ControlledInstance, retainedAt: string) {
    const record = this.get(instance.id);
    if (!record?.claimUid) throw persistenceError('KUBERNETES_STORAGE_MISSING', 'No verified PVC to retain.', 409);
    const { name, runtimeId, imageSelection, imageSnapshot, source } = instance;
    this.client.prepare(`INSERT INTO na_retained_kubernetes_storage
      (id, storage_owner_id, allocation_id, claim_uid, recovery_json, retained_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(id, record.storageOwnerId ?? instance.id, record.allocationId, record.claimUid,
        json({ name, runtimeId, imageSelection, imageSnapshot, source }), retainedAt);
  }

  retained(id?: string): RetainedClaim[] {
    const rows = this.client.prepare(`SELECT * FROM na_retained_kubernetes_storage ${id ? 'WHERE id = ?' : ''} ORDER BY retained_at DESC`).all(...(id ? [id] : []));
    return rows.map((row) => ({ id: String(row.id), storageOwnerId: String(row.storage_owner_id),
      allocationId: row.allocation_id == null ? null : String(row.allocation_id), claimUid: String(row.claim_uid),
      recovery: ControlledInstanceSchema.pick({ name: true, runtimeId: true, imageSelection: true, imageSnapshot: true, source: true }).parse(parseJson(row.recovery_json)),
      retainedAt: String(row.retained_at), deleting: Boolean(row.deleting) }));
  }

  trackedUids() {
    return new Set(this.client.prepare(`SELECT claim_uid FROM na_retained_kubernetes_storage UNION ALL
      SELECT claim_uid FROM na_kubernetes_claims WHERE storage_owner_id IS NOT NULL`).all().map((row) => String(row.claim_uid)));
  }

  restoredOwners() {
    const rows = this.client.prepare('SELECT instance_id, storage_owner_id FROM na_kubernetes_claims WHERE storage_owner_id IS NOT NULL').all();
    return new Map(rows.map((row) => [String(row.instance_id), String(row.storage_owner_id)]));
  }

  markDeleting(record: RetainedClaim) {
    if (!this.client.prepare('UPDATE na_retained_kubernetes_storage SET deleting = 1 WHERE id = ? AND claim_uid = ?').run(record.id, record.claimUid).changes) {
      throw persistenceError('STORAGE_UNAVAILABLE', 'Storage is no longer retained.', 409);
    }
  }

  release(record: RetainedClaim, restoredId?: string) {
    if (!this.client.prepare('DELETE FROM na_retained_kubernetes_storage WHERE id = ? AND claim_uid = ? AND deleting = ?')
      .run(record.id, record.claimUid, restoredId ? 0 : 1).changes) throw persistenceError('STORAGE_UNAVAILABLE', 'Storage is no longer available.', 409);
    if (restoredId && !this.client.prepare(`UPDATE na_kubernetes_claims SET storage_owner_id = ?, allocation_id = ?, claim_uid = ?
      WHERE instance_id = ? AND claim_uid IS NULL`).run(record.storageOwnerId, record.allocationId, record.claimUid, restoredId).changes) {
      throw persistenceError('STORAGE_UNAVAILABLE', 'Could not bind restored storage.', 409);
    }
  }

  bind(instanceId: string, uid: string) {
    this.client.prepare(`INSERT INTO na_kubernetes_claims (instance_id, claim_uid) VALUES (?, ?)
      ON CONFLICT(instance_id) DO UPDATE SET claim_uid = excluded.claim_uid WHERE claim_uid IS NULL`).run(instanceId, uid);
    if (this.get(instanceId)?.claimUid !== uid) {
      throw persistenceError("KUBERNETES_STORAGE_CHANGED", "The original instance volume has changed.", 409);
    }
  }
}

export class KubernetesProfileRepository {
  private readonly client: DatabaseSync;
  constructor(client: DatabaseSync) { this.client = client; }
  get(): { runtimeId: string; profile: unknown } | undefined {
    const row = this.client.prepare("SELECT runtime_id, profile_json FROM na_kubernetes_profile WHERE singleton_key = 1").get() as Row | undefined;
    return row ? { runtimeId: String(row.runtime_id), profile: parseJson(row.profile_json) } : undefined;
  }
  put(runtimeId: string, profile: unknown) {
    this.client.prepare(`INSERT INTO na_kubernetes_profile (singleton_key, runtime_id, profile_json) VALUES (1, ?, ?)
      ON CONFLICT(singleton_key) DO UPDATE SET profile_json=excluded.profile_json`).run(runtimeId, json(profile));
    if (this.get()?.runtimeId !== runtimeId) throw persistenceError("KUBERNETES_PROFILE_IDENTITY_MISMATCH", "Kubernetes profile identity cannot be replaced.");
  }
}

export function createTopologyRepositories(client: DatabaseSync) {
  return {
    nodeIdentity: new NodeIdentityRepository(client),
    initializationMarkers: new InitializationMarkerRepository(client),
    localFolders: new LocalFolderRepository(client),
    runtimes: new RuntimeRepository(client),
    instances: new InstanceRepository(client),
    instanceOperationIntents: new InstanceOperationIntentRepository(client),
    kubernetesProfile: new KubernetesProfileRepository(client),
    kubernetesClaims: new KubernetesClaimRepository(client),
  };
}

function desiredProjection(instance: ControlledInstance) {
  const result = { ...instance } as Record<string, unknown>;
  for (const field of observationFields) delete result[field];
  for (const field of ["id", "nodeId", "runtimeId", "name", "status", "stateRevision", "processIncarnationId", "registrationToken", "createdAt", "updatedAt"]) delete result[field];
  return result;
}

function observationProjection(instance: ControlledInstance) {
  return Object.fromEntries(observationFields.flatMap((field) => instance[field] === undefined ? [] : [[field, instance[field]]]));
}

function folderFromRow(row: Row): NodeLocalFolder {
  return NodeLocalFolderSchema.parse({
    id: row.id, nodeId: row.node_id, name: row.name, path: row.path,
    labels: parseJson(row.labels_json), createdAt: row.created_at, updatedAt: row.updated_at,
  });
}

function runtimeFromRow(row: Row): NodeRuntime {
  return NodeRuntimeSchema.parse({
    id: row.id, nodeId: row.node_id, name: row.name, type: row.type, status: row.status,
    accessStrategy: row.access_strategy, capabilities: parseJson(row.capabilities_json), labels: parseJson(row.labels_json),
    createdAt: row.created_at, updatedAt: row.updated_at,
  });
}

// Compatibility for v0.0.46: stored desired/observed JSON can contain legacy
// shapes or fields from a newer peer. Sanitize and validate exactly once at the
// persistence read boundary; callers receive an independent current-model value.
function instanceFromRow(client: DatabaseSync, row: Row) {
  const desired = parseJson<Record<string, unknown>>(row.desired_json);
  const observed = row.observed_json ? parseJson<Record<string, unknown>>(row.observed_json) : {};
  const assignment = client.prepare("SELECT * FROM na_instance_model_assignments WHERE instance_id = ?").get(String(row.id)) as Row | undefined;
  const modelEntityIds = assignment
    ? (client.prepare("SELECT model_id FROM na_instance_model_entities WHERE instance_id = ? ORDER BY display_order").all(String(row.id)) as Row[]).map((member) => String(member.model_id))
    : undefined;
  const modelSelection = assignment ? {
    modelEntityIds,
    ...(assignment.legacy_codex_model_id ? { codexModelHash: String(assignment.legacy_codex_model_id) } : {}),
    ...(assignment.legacy_claude_model_id ? { claudeModelHash: String(assignment.legacy_claude_model_id) } : {}),
    ...(assignment.legacy_opencode_model_id ? { opencodeModelHash: String(assignment.legacy_opencode_model_id) } : {}),
  } : desired.modelSelection;
  return safeParseStoredControlledInstance({
    ...desired,
    ...observed,
    modelSelection,
    id: row.id,
    nodeId: row.node_id,
    runtimeId: row.runtime_id,
    name: row.name,
    status: row.status,
    stateRevision: row.state_revision,
    processIncarnationId: row.process_incarnation_id || undefined,
    registrationToken: row.registration_credential || undefined,
    health: row.health || "unknown",
    connectionStatus: row.connection_status || "unknown",
    ready: Boolean(row.ready),
    lastHeartbeatAt: row.last_heartbeat_at || undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function persistenceError(code: string, message: string, statusCode = 409) {
  return Object.assign(new Error(message), { code, statusCode });
}
