import { StoredKubernetesProfileSchema, assertKubernetesProfileCompatible, type KubernetesProfile } from "./runtimes/kubernetes/profile.ts";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { AI_SESSION_DEFAULT_MAX_FILE_ATTACHMENT_BYTES, AI_SESSION_HISTORY_DEFAULT_LIMIT, AI_SESSION_NEXT_INPUT_SUGGESTION_DEFAULT_REASONING_EFFORT } from "@task-handoff/protocol/ai-sessions";
import {
  CONTROL_PLANE_PROTOCOL_VERSION,
  ControlledInstanceHeartbeatSchema,
  ControlledInstanceRegisterSchema,
  ControlledInstanceSchema,
  InstanceImageSnapshotSchema,
  NodeLocalFolderSchema,
  NodeRuntimeSchema,
  NodeSchema,
  ProjectSchema,
  ProjectSourceSchema,
  isManagedWorkspace,
  instanceProjectFolderSource,
  supportsRuntimeWorkspace,
  projectSourceWithoutLegacyGitSecretId,
  WorkspacePolicySchema,
  sanitizeStoredControlledInstance,
  sanitizeStoredNodeLocalFolder,
  supportsGitCliCredentialBroker,
  type ControlledInstance,
  type ControlledInstanceHeartbeat,
  type ControlledInstanceRegister,
  type Node,
  type NodeLocalFolder,
  type NodeRuntime,
  type Project,
} from "@task-handoff/protocol/control-plane";
import { createId, createSecret } from "@task-handoff/runtime-shared/persistence/store";
import type { NodeAgentStorePaths } from "./persistence/paths.ts";
import { createNodeAgentRepository, type NodeAgentRepository } from "./persistence/repository.ts";
import { openNodeAgentDatabaseSync } from "./persistence/database.ts";
import type {
  InstanceRepository,
  LocalFolderRepository,
  InitializationMarkerRepository,
  RuntimeRepository,
} from "./persistence/topology-repository.ts";
import {
  CreateLocalFolderSchema,
  UpdateLocalFolderSchema,
  CreateNodeInstanceSchema,
  CreateNodeRuntimeSchema,
  UpdateNodeRuntimeSchema,
} from "./schemas.ts";
import { NodeModelRegistry } from "./models/registry.ts";
import { NodeModelRelaySwitch } from "./models/relay-settings.ts";
import { NodeUpdateJobs } from "./updates.ts";
import { EnvironmentTemplateStore } from "./environment-templates/store.ts";
import { InstancePrivateConfigStore } from "./instances/private-config-store.ts";
import { assertCodexBuiltinProviderTransition, usesInstanceCodexHome } from "./instances/codex-builtin-provider.ts";
import { NodeGitCredentialStore } from "./git-credentials/store.ts";
import {
  desiredControlledInstanceVersion,
  runtimeVersionStateForActual,
  runtimeVersionStateForReport,
} from "./runtime-version-state.ts";
import { reduceInstanceLifecycle, type InstanceLifecycleEvent } from "./instance-lifecycle-state.ts";
import type { ExecutorContext } from "./runtimes/docker.ts";
import type { RuntimeAdapter } from "./runtimes/adapters.ts";
import { normalizeRuntimeCapabilities, projectRuntimeWorkspaces, runtimeRequiresImage, runtimeUsesManagedArtifacts } from "./runtime-capabilities.ts";
import { assertWslDeletionAllowed } from "./runtimes/wsl-deletion.ts";
import { managedLocalWorkspacePath } from "./runtimes/managed-local-workspace.ts";
import type { ConfigSyncRequest } from "@task-handoff/protocol/config-sync";
import { bootstrapExternalListener, createRuntimeSettingsFile, wslRuntimePublishEnabled } from "./runtime-settings.ts";
import { requireBrowsableFolderPath } from "./folders.ts";
import type { BuiltinProjectFolderProjection } from "./builtin-projects/catalog.ts";
import { nowIso as now } from "@task-handoff/core/core/time";
import type { GitWorkspaceProvisioningInput } from "@task-handoff/protocol/managed-git-credentials";
import { resolveGitCredential } from "@task-handoff/protocol/managed-git-credentials";
import { normalizeWslRuntimeCapabilities } from "@task-handoff/protocol/control-plane";
import { fileAccessScopeRuntimeEnvironment, thMiniAppDebugRuntimeEnvironment, thMiniAppsRuntimeEnvironment } from "./runtimes/runtime-feature-environment.ts";
import {
  DEFAULT_WORKSPACE_INSTANCE_INITIALIZATION_KEY,
  defaultWorkspaceInstanceName,
} from "./default-workspace.ts";

const BUILTIN_LOCAL_RUNTIME_ID = "runtime_local_host";
const BUILTIN_WSL_RUNTIME_ID = "runtime_wsl_host";
const BUILTIN_RUNTIME_LABEL = "task-handoff.node-agent.builtin";

export type DefaultWorkspaceInstanceInitializationResult = {
  status: "created" | "existing-local-runtime" | "already-initialized";
  instanceId?: string;
};

function userRuntimeLabels(labels: Record<string, string> | undefined) {
  const sanitized = { ...labels };
  delete sanitized[BUILTIN_RUNTIME_LABEL];
  return sanitized;
}

function workspacePolicyForSource(source: Project["source"]) {
  if (source.type === "local-folder") {
    return WorkspacePolicySchema.parse({ mode: "local-bind", path: "/workspace", readOnly: false });
  }
  return WorkspacePolicySchema.parse({ mode: "git-clone", path: "/workspace", readOnly: false });
}

function mergeReportedWorkspace(
  current: ControlledInstance["workspace"],
  reported: ControlledInstance["workspace"] | undefined,
  source: ControlledInstance["source"],
) {
  if (!reported) return current;
  const mode = current.mode ?? reported.mode ?? (source.type === "local-folder" ? "local-bind" : "git-clone");
  return {
    ...reported,
    mode,
    ...(mode === "persistent-volume" && current.path ? { path: current.path } : {}),
    ...(current.gitProvisioning ? { gitProvisioning: current.gitProvisioning } : {}),
  };
}

function projectForInstance(instance: ControlledInstance): Project {
  const source = ProjectSourceSchema.parse(instance.source);
  const projectId = instance.runtime.kind === "local" ? `project_${instance.id}` :
    instance.projectId ||
    (source.type === "local-folder" ? source.localFolderId : undefined) ||
    (source.type === "git-repository" ? source.repositoryId : undefined) ||
    (source.type === "git-template" ? source.templateId : undefined) ||
    `project_${instance.id}`;
  return ProjectSchema.parse({
    id: projectId,
    name: typeof instance.sourceSnapshot.name === "string" ? instance.sourceSnapshot.name : instance.name,
    source,
    defaultImageSelection: instance.imageSelection,
    defaultNodeId: instance.nodeId,
    workspacePolicy: isManagedWorkspace(instance)
      ? WorkspacePolicySchema.parse({ mode: "persistent-volume", path: instance.workspace.path })
      : workspacePolicyForSource(source),
    labels: {},
    createdAt: instance.createdAt,
    updatedAt: instance.updatedAt,
  });
}

function throwForbidden(code: string, message: string): never {
  throw Object.assign(new Error(message), { statusCode: 403, code });
}

function throwConflict(code: string, message: string): never {
  throw Object.assign(new Error(message), { statusCode: 409, code });
}

function verifyProcessIncarnation(instance: ControlledInstance, report: "register" | "heartbeat", processIncarnationId: string | undefined) {
  const local = instance.runtime.kind === "local";
  if (!local && (report === "register" || !processIncarnationId)) return;
  const awaitingRegistration = local && report === "heartbeat" && instance.status === "registering" && !instance.processIncarnationId;
  if (!awaitingRegistration && (!instance.processIncarnationId || instance.processIncarnationId === processIncarnationId)) return;
  throwConflict(
    "INSTANCE_PROCESS_INCARNATION_MISMATCH",
    `Instance ${instance.id} report belongs to an obsolete controlled-instance process.`,
  );
}

function warnProtocolVersion(protocolVersion: string, peer: string) {
  if (protocolVersion === CONTROL_PLANE_PROTOCOL_VERSION) return;
  console.warn(JSON.stringify({
    message: "protocol version mismatch",
    peer,
    expectedProtocolVersion: CONTROL_PLANE_PROTOCOL_VERSION,
    actualProtocolVersion: protocolVersion || "missing",
    errorCode: "PROTOCOL_VERSION_MISMATCH",
  }));
}

// capability 默认值的唯一真源见 ./runtime-capabilities.ts（refactor-runtime-adapter-registry D4）。
export { runtimeRequiresImage, runtimeUsesManagedArtifacts } from "./runtime-capabilities.ts";

export function localRuntimeCapabilities(capabilities: Record<string, unknown> = {}) {
  return normalizeRuntimeCapabilities("local", capabilities);
}

function comparableLocalFolderPath(folderPath: string) {
  const resolved = path.resolve(folderPath);
  // Windows paths are case-insensitive; the stored spelling can still differ
  // when a user types a path instead of choosing it from the folder tree.
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function defaultAccessStrategyForRuntime(type: NodeRuntime["type"]) {
  return type === "docker" ? "direct-port" as const : "node-proxy" as const;
}

export class ControlledInstanceCollection {
  private onStored?: (instance: ControlledInstance) => void;
  private readonly records: InstanceRepository;

  constructor(records: InstanceRepository) {
    this.records = records;
  }

  init() {}

  setOnStored(listener: (instance: ControlledInstance) => void) {
    this.onStored = listener;
  }

  put(record: ControlledInstance) {
    // The repository owns the persistence-boundary sanitize/validate step.
    // Re-parsing here only duplicates the same in-memory model on every write.
    const hydrated = this.records.put(record);
    this.records.afterCommit(() => this.onStored?.(hydrated));
    return hydrated;
  }

  putObservation(record: ControlledInstance) {
    const hydrated = this.records.putObservation(record);
    this.records.afterCommit(() => this.onStored?.(hydrated));
    return hydrated;
  }

  get(id: string) {
    return this.records.get(id);
  }

  list() {
    return this.records.list();
  }

  delete(id: string) {
    return this.records.delete(id);
  }
}

export class NodeAgentState {
  readonly nodeId: string;
  readonly paths: NodeAgentStorePaths;
  readonly persistence: NodeAgentRepository;
  readonly initializationMarkers: InitializationMarkerRepository;
  readonly localFolders: LocalFolderRepository;
  readonly nodeRuntimes: RuntimeRepository;
  readonly controlledInstances: ControlledInstanceCollection;
  readonly environmentTemplates: EnvironmentTemplateStore;
  readonly instancePrivateConfigs: InstancePrivateConfigStore;
  readonly modelRegistry: NodeModelRegistry;
  readonly modelRelaySwitch: NodeModelRelaySwitch;
  readonly gitCredentials: NodeGitCredentialStore;
  readonly updateJobs: NodeUpdateJobs;
  readonly node: Node;
  private listenerPort: number;
  private readonly platform: NodeJS.Platform;
  private readonly containerUrlOverride?: string;
  private builtinFolders?: BuiltinProjectFolderProjection;
  private readonly hostRuntimesEnabled: boolean;

  constructor(paths: NodeAgentStorePaths, nodeId: string, endpoint: string | undefined, containerUrl: string | undefined, listenerPort: number, platform: NodeJS.Platform, repository?: NodeAgentRepository, hostRuntimesEnabled = true) {
    this.hostRuntimesEnabled = hostRuntimesEnabled;
    this.paths = paths;
    this.nodeId = nodeId;
    this.platform = platform;
    const persistence = repository || createNodeAgentRepository(openNodeAgentDatabaseSync(paths));
    this.persistence = persistence;
    persistence.topology.nodeIdentity.ensure(nodeId, now());
    this.initializationMarkers = persistence.topology.initializationMarkers;
    this.localFolders = persistence.topology.localFolders;
    this.nodeRuntimes = persistence.topology.runtimes;
    this.instancePrivateConfigs = new InstancePrivateConfigStore(paths);
    this.controlledInstances = new ControlledInstanceCollection(persistence.topology.instances);
    this.environmentTemplates = new EnvironmentTemplateStore(paths);
    this.gitCredentials = new NodeGitCredentialStore(paths, { repository: persistence.git });
    this.modelRelaySwitch = new NodeModelRelaySwitch();
    this.modelRegistry = new NodeModelRegistry(paths, nodeId, {
      has: (id) => Boolean(this.controlledInstances.get(id)),
      list: () => this.listInstances(),
      require: (id) => this.requireInstance(id),
      put: (instance) => this.controlledInstances.put(instance),
    }, persistence.model, {
      enabled: () => this.modelRelaySwitch.enabled(),
      unknownModelPolicy: () => this.modelRelaySwitch.unknownModelPolicy(),
      // Relay routes must be reachable from inside the instance: Docker
      // containers use the host-gateway alias, local runtimes use loopback.
      originFor: (instance) => instance.runtime.kind === "docker" || this.requireRuntime(instance.runtimeId).type === "kubernetes"
        ? this.containerUrl
        : `http://127.0.0.1:${this.listenerPort}`,
    });
    this.updateJobs = new NodeUpdateJobs(paths);
    this.listenerPort = listenerPort;
    this.containerUrlOverride = containerUrl;
    const timestamp = now();
    this.node = NodeSchema.parse({
      id: nodeId,
      // The machine hostname is the node's default display name; control planes
      // that already named this node (join invite or explicit user input) win
      // in their own records.
      name: NodeSchema.shape.name.safeParse(os.hostname()).data || nodeId,
      connectionMode: "direct-http",
      endpoint,
      controlEndpoint: endpoint,
      containerEndpoint: this.hostRuntimesEnabled ? this.containerUrl : undefined,
      publicWebBase: endpoint ? endpoint.replace(/:\d+$/, "") : undefined,
      status: "online",
      health: "ok",
      capabilities: {},
      labels: {},
      createdAt: timestamp,
      updatedAt: timestamp,
    });
  }

  init() {
    for (const folder of this.localFolders.list()) this.localFolders.put(folder);
    this.instancePrivateConfigs.init();
    this.controlledInstances.init();
    this.environmentTemplates.init();
    this.gitCredentials.init();
    this.modelRegistry.init();
    this.updateJobs.init();
    this.updateJobs.reconcileServerUpdates(desiredControlledInstanceVersion(), { processStarted: true });
    if (this.hostRuntimesEnabled) {
    if (!this.nodeRuntimes.get("runtime_local_docker")) {
      const timestamp = now();
      this.nodeRuntimes.put(
        NodeRuntimeSchema.parse({
          id: "runtime_local_docker",
          nodeId: this.nodeId,
          name: "Local Docker",
          type: "docker",
          status: "unknown",
          accessStrategy: "direct-port",
          capabilities: {},
          labels: {},
          createdAt: timestamp,
          updatedAt: timestamp,
        }),
      );
    }
    const currentLocalRuntime = this.nodeRuntimes.get(BUILTIN_LOCAL_RUNTIME_ID);
    const localRuntimeTimestamp = now();
    this.nodeRuntimes.put(NodeRuntimeSchema.parse({
      id: BUILTIN_LOCAL_RUNTIME_ID,
      nodeId: this.nodeId,
      name: "Local Runtime",
      type: "local",
      status: currentLocalRuntime?.status || "unknown",
      accessStrategy: "node-proxy",
      capabilities: localRuntimeCapabilities(currentLocalRuntime?.capabilities),
      labels: { ...currentLocalRuntime?.labels, [BUILTIN_RUNTIME_LABEL]: "true" },
      createdAt: currentLocalRuntime?.createdAt || localRuntimeTimestamp,
      updatedAt: currentLocalRuntime?.updatedAt || localRuntimeTimestamp,
    }));
    // D14：`wsl` runtime 只在 win32 且节点级开关显式开启时发布；开关关闭时不新建记录（错峰升级安全），
    // 但已存在的记录保留（存量只读，不被静默删除）。
    const existingWslRuntime = this.nodeRuntimes.get(BUILTIN_WSL_RUNTIME_ID);
    const wslSettings = createRuntimeSettingsFile(this.paths, bootstrapExternalListener("127.0.0.1", this.listenerPort)).get();
    if (this.platform === "win32" && wslRuntimePublishEnabled(wslSettings)) {
      const timestamp = now();
      this.nodeRuntimes.put(NodeRuntimeSchema.parse({
        id: BUILTIN_WSL_RUNTIME_ID,
        nodeId: this.nodeId,
        name: "WSL",
        type: "wsl",
        status: existingWslRuntime?.status || "unknown",
        accessStrategy: "node-proxy",
        capabilities: normalizeWslRuntimeCapabilities(existingWslRuntime?.capabilities),
        labels: { ...existingWslRuntime?.labels, [BUILTIN_RUNTIME_LABEL]: "true" },
        createdAt: existingWslRuntime?.createdAt || timestamp,
        updatedAt: timestamp,
      }));
    }
    } else {
      // A cluster deployment has no host Docker/Local process authority. Keep
      // historical records visible for diagnosis instead of deleting them.
      for (const runtime of this.nodeRuntimes.list()) {
        if (runtime.type !== "kubernetes") this.nodeRuntimes.put({ ...runtime, status: "offline", updatedAt: now() });
      }
    }
    for (const runtime of this.nodeRuntimes.list()) {
      if (runtime.nodeId !== this.nodeId) {
        this.nodeRuntimes.put(NodeRuntimeSchema.parse({ ...runtime, nodeId: this.nodeId, updatedAt: now() }));
      }
    }
    for (const folder of this.localFolders.list()) {
      if (folder.nodeId !== this.nodeId) {
        this.localFolders.put(NodeLocalFolderSchema.parse({ ...folder, nodeId: this.nodeId, updatedAt: now() }));
      }
    }
    this.normalizeInstanceRuntimeVersions();
  }

  /**
   * Ensures the first default workspace instance exactly once. The durable
   * initialization row records that seeding was attempted, so deleting the
   * instance never makes it reappear on a later Node Agent restart.
   */
  ensureDefaultWorkspaceInstance(): DefaultWorkspaceInstanceInitializationResult {
    return this.persistence.transactionSync(() => {
      const initialized = this.initializationMarkers.get(DEFAULT_WORKSPACE_INSTANCE_INITIALIZATION_KEY);
      if (initialized) {
        return {
          status: "already-initialized" as const,
          ...(initialized.instanceId ? { instanceId: initialized.instanceId } : {}),
        };
      }

      const existingLocalInstance = this.listInstances().find((instance) => (
        this.requireRuntime(instance.runtimeId).type === "local"
      ));
      if (existingLocalInstance) {
        this.initializationMarkers.put({
          key: DEFAULT_WORKSPACE_INSTANCE_INITIALIZATION_KEY,
          instanceId: existingLocalInstance.id,
          createdAt: now(),
        });
        return {
          status: "existing-local-runtime" as const,
          instanceId: existingLocalInstance.id,
        };
      }

      const instance = this.createInstance({
        runtimeId: BUILTIN_LOCAL_RUNTIME_ID,
        name: defaultWorkspaceInstanceName(this.node.name),
        source: { type: "managed" },
        sourceSnapshot: {},
        modelSelection: {},
      });
      this.requestInstanceOperation(instance.id, { action: "start" });
      this.initializationMarkers.put({
        key: DEFAULT_WORKSPACE_INSTANCE_INITIALIZATION_KEY,
        instanceId: instance.id,
        createdAt: now(),
      });
      return {
        status: "created" as const,
        instanceId: instance.id,
      };
    });
  }

  private normalizeInstanceRuntimeVersions() {
    for (const instance of this.controlledInstances.list()) {
      const actualVersion = instance.build?.packageVersion || instance.instanceVersion;
      const derived = runtimeVersionStateForActual(actualVersion);
      const managedArtifacts = runtimeUsesManagedArtifacts(this.requireRuntime(instance.runtimeId));
      const stopped = ["created", "stopped", "failed"].includes(instance.status);
      const previous = managedArtifacts && instance.runtimeVersion?.desiredVersion === derived.desiredVersion ? instance.runtimeVersion : undefined;
      const runtimeVersion = !managedArtifacts
        ? derived
        : derived.phase === "matched"
        ? (stopped ? derived : { ...derived, phase: "verifying" as const, matchedAt: undefined })
        : {
            ...derived,
            phase: "pending" as const,
            attempt: previous?.attempt || 0,
            lastAttemptAt: previous?.lastAttemptAt,
            error: previous?.error || derived.error,
          };
      this.controlledInstances.put(ControlledInstanceSchema.parse({
        ...instance,
        ready: false,
        runtimeVersion,
        updatedAt: now(),
      }));
    }
  }

  get localNodeAgentUrl() {
    return `http://127.0.0.1:${this.listenerPort}`;
  }

  get currentListenerPort() {
    return this.listenerPort;
  }

  get containerUrl() {
    return this.containerUrlOverride || `http://host.docker.internal:${this.listenerPort}`;
  }

  setListenerPort(port: number) {
    this.listenerPort = port;
    this.node.containerEndpoint = this.hostRuntimesEnabled ? this.containerUrl : undefined;
    this.node.updatedAt = now();
  }

  runningInstanceCount() {
    const inactive = new Set<ControlledInstance["status"]>(["created", "stopped", "failed"]);
    return this.listInstances().filter((instance) => !inactive.has(instance.status)).length;
  }

  createLocalFolder(input: z.infer<typeof CreateLocalFolderSchema>) {
    const timestamp = now();
    const folderPath = requireBrowsableFolderPath(input.path);
    const existingFolder = this.localFolderAtPath(folderPath);
    if (existingFolder) throw this.localFolderAlreadyExistsError(existingFolder);
    const folder = NodeLocalFolderSchema.parse({
      ...input,
      name: input.name.trim() || path.basename(folderPath),
      path: folderPath,
      id: input.id || createId("folder"),
      nodeId: this.nodeId,
      labels: input.labels || {},
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    try {
      return this.localFolders.put(folder);
    } catch (error) {
      // A concurrent create can pass the read above and lose the race at the
      // SQLite uniqueness boundary. Preserve the same business error instead of
      // leaking a driver-level 500.
      const raced = this.localFolderAtPath(folderPath);
      if (raced) throw this.localFolderAlreadyExistsError(raced);
      throw error;
    }
  }

  private localFolderAtPath(folderPath: string) {
    const comparablePath = comparableLocalFolderPath(folderPath);
    return this.listLocalFolders().find((folder) => comparableLocalFolderPath(folder.path) === comparablePath);
  }

  private localFolderAlreadyExistsError(folder: NodeLocalFolder) {
    return Object.assign(
      new Error(`Project ${folder.path} already exists on this node.`),
      {
        statusCode: 409,
        code: "NODE_LOCAL_FOLDER_ALREADY_EXISTS",
        details: { folderId: folder.id },
      },
    );
  }

  /**
   * Attaches the node-agent-owned built-in project projection. It is derived from
   * the shipped catalog plus the on-disk materialization markers, so it is
   * attached once at startup and never persists anything of its own.
   */
  attachBuiltinProjectFolders(projection: BuiltinProjectFolderProjection) {
    this.builtinFolders = projection;
  }

  /** Operator folders plus the built-in project folders this node offers. */
  listLocalFolders() {
    return [...this.localFolders.list(), ...(this.builtinFolders?.list() || [])];
  }

  /**
   * Resolves any folder id an instance may use as its cwd. Operator folders come
   * from the database; built-in project folders are projected from the shipped
   * catalog and the materialization marker on disk.
   */
  resolveLocalFolder(id: string) {
    return this.localFolders.get(id) || this.builtinFolders?.get(id);
  }

  configSyncRoot(instance: ControlledInstance, expected?: ConfigSyncRequest["expectedPrimaryFolder"]) {
    if (this.requireRuntime(instance.runtimeId).type !== "local") {
      throwForbidden("CONFIG_SYNC_LOCAL_ONLY", "Only local instances can request a host project directory.");
    }
    const source = instanceProjectFolderSource(instance);
    if (!source?.path || source.path === managedLocalWorkspacePath(this.paths, instance.id)) {
      throwConflict("CONFIG_SYNC_PRIMARY_FOLDER_REQUIRED", "Choose a primary folder in instance settings before syncing configuration.");
    }
    if (expected && (expected.path !== source.path || expected.localFolderId !== source.localFolderId)) {
      throwConflict("CONFIG_SYNC_PRIMARY_FOLDER_CHANGED", "The primary folder changed. Reopen configuration sync.");
    }
    if (source.localFolderId) {
      const folder = this.resolveLocalFolder(source.localFolderId);
      if (!folder || folder.nodeId !== this.nodeId || folder.path !== source.path) {
        throwConflict("CONFIG_SYNC_PRIMARY_FOLDER_UNAVAILABLE", "The primary folder is unavailable. Choose another folder in instance settings.");
      }
    }
    return source.path;
  }

  primaryFolderPatch(instance: ControlledInstance, folderId: string | null) {
    if (this.requireRuntime(instance.runtimeId).type !== "local") {
      throwConflict("INSTANCE_PRIMARY_FOLDER_UNSUPPORTED", "Only local instances can change their primary folder.");
    }
    const folder = folderId === null ? undefined : this.resolveLocalFolder(folderId);
    if (folderId !== null && (!folder || folder.nodeId !== this.nodeId)) {
      throw Object.assign(new Error(`Project ${folderId} was not found on this node.`), {
        statusCode: 404, code: "NODE_LOCAL_FOLDER_NOT_FOUND",
      });
    }
    return {
      projectId: undefined,
      source: folder
        ? { type: "local-folder" as const, localFolderId: folder.id, path: folder.path }
        : { type: "local-folder" as const, path: managedLocalWorkspacePath(this.paths, instance.id) },
      sourceSnapshot: folder ? { ...folder } : {},
    };
  }

  updateLocalFolder(id: string, input: z.infer<typeof UpdateLocalFolderSchema>) {
    const folder = this.localFolders.get(id);
    if (!folder) {
      throw this.builtinFolderReadOnlyError(id, "renamed");
    }
    return this.localFolders.put(NodeLocalFolderSchema.parse({
      ...folder,
      name: input.name.trim() || path.basename(folder.path),
      updatedAt: now(),
    }));
  }

  deleteLocalFolder(id: string) {
    if (this.localFolders.get(id)) return this.persistence.transactionSync(() => {
      for (const instance of this.listInstances()) {
        if (instance.runtime.kind !== "local" || instance.source.type !== "local-folder" || instance.source.localFolderId !== id) continue;
        this.controlledInstances.put(ControlledInstanceSchema.parse({
          ...instance, ...this.primaryFolderPatch(instance, null), updatedAt: now(),
        }));
      }
      return this.localFolders.delete(id);
    });
    if (this.builtinFolders?.owns(id)) throw this.builtinFolderReadOnlyError(id, "removed");
    return false;
  }

  private builtinFolderReadOnlyError(id: string, action: string) {
    if (this.builtinFolders?.owns(id)) {
      return Object.assign(
        new Error(`Built-in project folder ${id} is owned by the node agent and cannot be ${action}.`),
        { statusCode: 409, code: "NODE_LOCAL_FOLDER_BUILTIN_READONLY" },
      );
    }
    return Object.assign(
      new Error(`Local folder ${id} was not found.`),
      { statusCode: 404, code: "NODE_LOCAL_FOLDER_NOT_FOUND" },
    );
  }

  createRuntime(input: z.infer<typeof CreateNodeRuntimeSchema>) {
    if (input.type === "kubernetes") throw Object.assign(new Error("Kubernetes runtime is managed by the private deployment profile."), { code: "KUBERNETES_RUNTIME_PROFILE_REQUIRED", statusCode: 409 });
    if (input.type === "local") {
      const error = new Error("Local Runtime is built in and cannot be added manually.");
      Object.assign(error, { statusCode: 409, code: "LOCAL_RUNTIME_BUILTIN" });
      throw error;
    }
    const timestamp = now();
    const runtime = NodeRuntimeSchema.parse({
      ...input,
      id: input.id || createId("runtime"),
      nodeId: this.nodeId,
      accessStrategy: input.accessStrategy || defaultAccessStrategyForRuntime(input.type),
      capabilities: input.capabilities || {},
      labels: userRuntimeLabels(input.labels),
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    return this.nodeRuntimes.put(runtime);
  }

  updateRuntime(id: string, input: z.infer<typeof UpdateNodeRuntimeSchema>) {
    const current = this.requireRuntime(id);
    if (current.labels[BUILTIN_RUNTIME_LABEL] === "true") {
      const error = new Error(`Built-in runtime ${id} cannot be modified.`);
      Object.assign(error, { statusCode: 400, code: "NODE_RUNTIME_BUILTIN" });
      throw error;
    }
    if (current.type === "local" || input.type === "local") {
      const error = new Error("Local Runtime is built in and cannot be configured manually.");
      Object.assign(error, { statusCode: 409, code: "LOCAL_RUNTIME_BUILTIN" });
      throw error;
    }
    const updated = NodeRuntimeSchema.parse({
      ...current,
      ...input,
      id: current.id,
      nodeId: this.nodeId,
      accessStrategy: input.accessStrategy || current.accessStrategy,
      capabilities: input.capabilities || current.capabilities,
      labels: input.labels ? userRuntimeLabels(input.labels) : current.labels,
      createdAt: current.createdAt,
      updatedAt: now(),
    });
    return this.nodeRuntimes.put(updated);
  }

  deleteRuntime(id: string) {
    const runtime = this.requireRuntime(id);
    if (runtime.labels[BUILTIN_RUNTIME_LABEL] === "true") {
      const error = new Error(`Built-in runtime ${id} cannot be deleted.`);
      Object.assign(error, { statusCode: 400, code: "NODE_RUNTIME_BUILTIN" });
      throw error;
    }
    const references = this.listInstances().filter((instance) => instance.runtimeId === id);
    if (references.length) {
      const error = new Error(`Runtime ${id} is used by ${references.length} instance${references.length === 1 ? "" : "s"}.`);
      Object.assign(error, { statusCode: 409, code: "NODE_RUNTIME_IN_USE" });
      throw error;
    }
    return this.nodeRuntimes.delete(id);
  }

  recordRuntimeProbe(id: string, patch: Partial<NodeRuntime>) {
    const runtime = this.requireRuntime(id);
    const updated = NodeRuntimeSchema.parse({
      ...runtime,
      ...patch,
      id: runtime.id,
      nodeId: this.nodeId,
      accessStrategy: patch.accessStrategy || runtime.accessStrategy,
      capabilities: patch.capabilities || runtime.capabilities,
      labels: patch.labels || runtime.labels,
      createdAt: runtime.createdAt,
      updatedAt: now(),
    });
    return this.nodeRuntimes.put(updated);
  }

  checkRuntime(id: string, adapter: RuntimeAdapter) {
    if (!adapter.check) return this.recordRuntimeProbe(id, { status: "unknown" });
    const runtime = this.requireRuntime(id);
    return Promise.resolve(adapter.check(runtime)).then((patch) => this.recordRuntimeProbe(id, patch));
  }

  requireRuntime(id: string) {
    const runtime = this.nodeRuntimes.get(id);
    if (!runtime) {
      const error = new Error(`Node runtime ${id} was not found.`);
      Object.assign(error, { statusCode: 404, code: "NODE_RUNTIME_NOT_FOUND" });
      throw error;
    }
    return runtime;
  }

  requireInstance(id: string) {
    const instance = this.controlledInstances.get(id);
    if (!instance) {
      const error = new Error(`Instance ${id} was not found on node ${this.nodeId}.`);
      Object.assign(error, { statusCode: 404, code: "NODE_INSTANCE_NOT_FOUND" });
      throw error;
    }
    return instance;
  }

  configureKubernetesRuntime(profile: KubernetesProfile, agentClaimUid: string) {
    const runtime = this.persistence.transactionSync(() => {
      const existing = this.persistence.topology.kubernetesProfile.get();
      const saved = existing && StoredKubernetesProfileSchema.parse(existing.profile);
      if (saved) assertKubernetesProfileCompatible(saved, profile);
      if (!agentClaimUid || (saved?.agentClaimUid !== undefined && saved.agentClaimUid !== agentClaimUid)) {
        throw Object.assign(new Error('The Node Agent PVC identity changed. Restore the original volume before recovery.'), {
          code: 'KUBERNETES_STORAGE_CHANGED', statusCode: 409,
        });
      }
      const id = existing?.runtimeId ?? createId("runtime");
      const previous = this.nodeRuntimes.get(id);
      const runtime = this.nodeRuntimes.put(NodeRuntimeSchema.parse({
        id, nodeId: this.nodeId, name: "Kubernetes", type: "kubernetes", status: "unknown", accessStrategy: "node-proxy",
        capabilities: { requiresImage: true, artifactKind: "managed", isolation: "container", supportsControlledInstanceApi: true },
        labels: {}, createdAt: previous?.createdAt ?? now(), updatedAt: now(),
      }));
      this.persistence.topology.kubernetesProfile.put(id, { ...profile, agentClaimUid });
      return runtime;
    });
    // Kubernetes endpoint authority belongs to this Agent process. A persisted
    // reachable target describes the previous Agent's pod snapshot and must not
    // authorize proxy or background sync until the new adapter verifies the
    // current Service, pod generation, and ready endpoint.
    const observedAt = now();
    for (const instance of this.controlledInstances.list()) {
      if (instance.runtimeId !== runtime.id || instance.runtime.kind !== "kubernetes"
        || (instance.targetStatus === "unknown" && instance.uiAccessStatus === "unknown" && instance.target.status === "unknown")) continue;
      this.controlledInstances.putObservation(ControlledInstanceSchema.parse({
        ...instance,
        targetStatus: "unknown",
        uiAccessStatus: "unknown",
        target: { ...instance.target, status: "unknown" },
        updatedAt: observedAt,
      }));
    }
    return runtime;
  }

  instanceOperationIntent(id: string) {
    return this.persistence.topology.instanceOperationIntents.get(id);
  }

  requestInstanceOperation(id: string, request: import("./persistence/topology-repository.ts").InstanceOperationRequest) {
    return this.persistence.transactionSync(() => {
      const current = this.requireInstance(id);
      if (request.action === "delete" && this.requireRuntime(current.runtimeId).type === "wsl") {
        assertWslDeletionAllowed(request.deleteVolumes);
      }
      const next = request.action === "start"
        ? reduceInstanceLifecycle(current, { type: "start-requested" })
        : request.action === "stop"
          ? reduceInstanceLifecycle(current, { type: "stop-requested" })
          : request.action === "delete"
            ? ControlledInstanceSchema.parse({ ...current, status: "deleting", ready: false, updatedAt: now() })
            : this.requireRuntime(current.runtimeId).type === "kubernetes"
              ? reduceInstanceLifecycle(current, { type: "restart-requested" })
              : current;
      const stored = this.controlledInstances.put(next);
      this.persistence.topology.instanceOperationIntents.put(id, { ...request, requestRevision: stored.stateRevision });
      return stored;
    });
  }

  applyInstanceLifecycle(id: string, event: InstanceLifecycleEvent) {
    const current = this.requireInstance(id);
    const intent = this.instanceOperationIntent(id);
    if (intent && ["stop", "delete"].includes(intent.action)
      && !["stop-requested", "stop-completed", "stop-failed"].includes(event.type)) return current;
    return this.controlledInstances.put(reduceInstanceLifecycle(current, event));
  }

  listInstances() {
    return this.controlledInstances.list();
  }

  resolvedAssignedModelEnvironment(instanceId: string) {
    return this.modelRegistry.resolvedEnvironment(instanceId);
  }

  materializeInstancePrivateConfig(
    instance: ControlledInstance,
    modelEnvironment: Record<string, string> = this.resolvedAssignedModelEnvironment(instance.id),
  ) {
    return this.instancePrivateConfigs.materialize(
      instance.id,
      instance.registrationToken,
      {
        ...modelEnvironment,
        ...fileAccessScopeRuntimeEnvironment(),
        ...thMiniAppsRuntimeEnvironment(),
        ...thMiniAppDebugRuntimeEnvironment(),
        TASK_HANDOFF_RUNTIME_KIND: this.requireRuntime(instance.runtimeId).type,
      },
      this.modelRegistry.privateCatalog(instance.id),
      instance.config.codexSettings,
      instance.config.aiSessionNextInputSuggestionEnabled,
      instance.config.aiSessionNextInputSuggestionReasoningEffort,
      instance.config.aiSessionNextInputSuggestionModelSelection,
      instance.config.fileAccessScope,
      usesInstanceCodexHome(this.requireRuntime(instance.runtimeId).type, instance.config),
      instance.config.openCodeBriefToolUpdates,
    );
  }

  createInstance(input: z.infer<typeof CreateNodeInstanceSchema>, projectRuntime: (runtime: NodeRuntime) => NodeRuntime = projectRuntimeWorkspaces) {
    const runtime = this.requireRuntime(input.runtimeId);
    const timestamp = now();
    const id = input.id || createId("inst");
    assertCodexBuiltinProviderTransition({
      paths: this.paths,
      runtimeType: runtime.type,
      instanceId: id,
      next: {
        codexConfigEnabled: input.config?.codexConfigEnabled,
        codexHomeMode: input.config?.codexHomeMode,
      },
    });
    if (!supportsRuntimeWorkspace(projectRuntime(runtime), input.source.type)) {
      throw Object.assign(new Error(`Unsupported workspace for ${runtime.name}.`), { code: "CAPABILITY_UNAVAILABLE", statusCode: 409 });
    }
    const managed = input.source.type === "managed";
    // Compatibility for v0.0.74: source is required in instance snapshots. Only workspace.mode owns storage semantics.
    const source = managed
      ? ProjectSourceSchema.parse({ type: "local-folder", path: runtime.type === "local" ? managedLocalWorkspacePath(this.paths, id) : "/workspace" })
      : projectSourceWithoutLegacyGitSecretId(input.source);
    const environmentSource = input.environmentSource || (input.imageSelection ? { type: "image" as const, imageSelection: input.imageSelection } : undefined);
    if (environmentSource?.type === "template" && runtime.type !== "docker") {
      const error = new Error(`Runtime ${runtime.name} does not support environment templates.`);
      Object.assign(error, { statusCode: 409, code: "ENVIRONMENT_TEMPLATE_RUNTIME_UNSUPPORTED" });
      throw error;
    }
    const environmentTemplate = environmentSource?.type === "template" ? this.environmentTemplates.get(environmentSource.environmentTemplateId) : undefined;
    if (environmentSource?.type === "template" && (!environmentTemplate || environmentTemplate.status !== "ready")) {
      const error = new Error(`Environment template ${environmentSource.environmentTemplateId} is not ready on node ${this.nodeId}.`);
      Object.assign(error, { statusCode: environmentTemplate ? 409 : 404, code: environmentTemplate ? "ENVIRONMENT_TEMPLATE_NOT_READY" : "ENVIRONMENT_TEMPLATE_NOT_FOUND" });
      throw error;
    }
    if (environmentTemplate && environmentTemplate.nodeId !== this.nodeId) {
      const error = new Error(`Environment template ${environmentTemplate.id} belongs to node ${environmentTemplate.nodeId}, not ${this.nodeId}.`);
      Object.assign(error, { statusCode: 409, code: "ENVIRONMENT_TEMPLATE_NODE_MISMATCH" });
      throw error;
    }
    if (runtimeRequiresImage(runtime) && (!environmentSource || (environmentSource.type === "image" && !input.image))) {
      const error = new Error(`Runtime ${runtime.name} requires an image.`);
      Object.assign(error, { statusCode: 400, code: "NODE_RUNTIME_IMAGE_REQUIRED" });
      throw error;
    }
    if (runtime.type === "local" && source.type !== "local-folder") {
      const error = new Error("Localhost runtime currently supports local folder sources only.");
      Object.assign(error, { statusCode: 400, code: "LOCAL_RUNTIME_REQUIRES_LOCAL_FOLDER" });
      throw error;
    }
    if (runtime.type === "local" && this.listInstances().some((instance) => this.requireRuntime(instance.runtimeId).type === "local")) {
      const error = new Error("A localhost instance already exists on this node.");
      Object.assign(error, { statusCode: 409, code: "LOCAL_RUNTIME_INSTANCE_EXISTS" });
      throw error;
    }
    const imageSnapshot = environmentTemplate
      ? InstanceImageSnapshotSchema.parse({
          id: environmentTemplate.id,
          origin: "custom",
          name: environmentTemplate.name,
          repository: "task-handoff/environment-template",
          tag: environmentTemplate.id.toLowerCase().replace(/[^a-z0-9_.-]/g, "-"),
          requestedReference: environmentTemplate.internalTag,
          resolvedDigest: environmentTemplate.imageId,
          resolvedReference: environmentTemplate.internalTag,
          downloadSizeBytes: environmentTemplate.sizeBytes || undefined,
          pullPolicy: "if-not-present",
          capabilities: [],
          optionalApps: [],
          defaultEnv: {},
          labels: {},
          createdAt: environmentTemplate.createdAt,
          updatedAt: environmentTemplate.updatedAt,
        })
      : input.image ? InstanceImageSnapshotSchema.parse(input.image) : undefined;
    const workspacePath = runtime.type === "local" ? managedLocalWorkspacePath(this.paths, id) : undefined;
    const workspacePolicy = workspacePolicyForSource(source);
    const instance = ControlledInstanceSchema.parse({
      id,
      name: input.name || `instance-${id.replace(/^inst_?/, "").slice(0, 6)}`,
      source,
      sourceSnapshot: input.sourceSnapshot || {},
      modelSelection: input.modelSelection,
      projectId: input.projectId,
      nodeId: this.nodeId,
      runtimeId: runtime.id,
      imageSelection: environmentSource?.type === "image" ? environmentSource.imageSelection : undefined,
      environmentSource,
      environmentTemplateOrigin: environmentTemplate ? {
        templateId: environmentTemplate.id,
        nodeId: environmentTemplate.nodeId,
        imageId: environmentTemplate.imageId,
        name: environmentTemplate.name,
        platform: environmentTemplate.platform,
        architecture: environmentTemplate.architecture,
      } : undefined,
      imageSnapshot,
      imageProvisioning: imageSnapshot && runtime.type === "docker" && environmentSource?.type !== "template" ? {
        phase: "checking-image",
        requestedReference: imageSnapshot.requestedReference,
        generation: 0,
        startedAt: timestamp,
        updatedAt: timestamp,
      } : undefined,
      status: imageSnapshot && runtime.type === "docker" && environmentSource?.type !== "template" ? "provisioning" : "created",
      health: "unknown",
      connectionStatus: "unknown",
      agentStatus: "unknown",
      targetStatus: "unknown",
      uiAccessStatus: "unknown",
      controlMode: "controlled",
      ready: false,
      runtimeVersion: runtimeVersionStateForActual(),
      capabilities: {},
      config: {
        autoImportAgentConfigs: input.config?.autoImportAgentConfigs ?? true,
        codexConfigEnabled: input.config?.codexConfigEnabled ?? true,
        codexHomeMode: input.config?.codexHomeMode ?? (runtime.type === "local" ? "taskhandoff" : "default"),
        defaultCodexPermissionMode: input.config?.defaultCodexPermissionMode ?? (runtime.type === "docker" ? "full-access" : "ask"),
        ...(input.config?.codexSettings ? { codexSettings: input.config.codexSettings } : {}),
        openCodeBriefToolUpdates: input.config?.openCodeBriefToolUpdates,
        aiSessionHistoryLimit: input.config?.aiSessionHistoryLimit ?? AI_SESSION_HISTORY_DEFAULT_LIMIT,
        aiSessionAttachmentRetentionDays: input.config?.aiSessionAttachmentRetentionDays ?? 30,
        aiSessionMaxFileAttachmentBytes: input.config?.aiSessionMaxFileAttachmentBytes ?? AI_SESSION_DEFAULT_MAX_FILE_ATTACHMENT_BYTES,
        aiSessionNextInputSuggestionEnabled: input.config?.aiSessionNextInputSuggestionEnabled ?? false,
        aiSessionNextInputSuggestionReasoningEffort: input.config?.aiSessionNextInputSuggestionReasoningEffort ?? AI_SESSION_NEXT_INPUT_SUGGESTION_DEFAULT_REASONING_EFFORT,
        fileAccessScope: input.config?.fileAccessScope ?? { mode: "unrestricted" },
        ...(input.config?.aiSessionNextInputSuggestionModelSelection
          ? { aiSessionNextInputSuggestionModelSelection: input.config.aiSessionNextInputSuggestionModelSelection }
          : {}),
      },
      // Git workspaces on Docker are materialized by the asynchronous
      // provisioning controller, so the record starts in the pending phase.
      workspace: managed || runtime.type === "local"
        ? { mode: "persistent-volume", status: "unknown", path: workspacePath ?? "/workspace" }
        : source.type === "local-folder"
          ? { status: "unknown" }
          : {
              mode: "git-clone",
              status: "pending",
              path: workspacePolicy.path,
              gitProvisioning: {
                phase: "pending",
                remoteUrl: source.url,
                generation: 0,
                startedAt: timestamp,
                updatedAt: timestamp,
              },
            },
      target: { strategy: "node-proxy", status: "unknown" },
      runtime: runtime.type === "kubernetes" ? { kind: "kubernetes", labels: {} } : runtime.type === "local"
        ? { kind: "local", workspacePath, labels: { "task-handoff.runtime-kind": "local" } }
        : { labels: {} },
      registrationToken: createSecret(),
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const stored = this.persistence.transactionSync(() => {
      if (this.controlledInstances.get(id) || this.persistence.topology.kubernetesClaims.reservedOwner(id)) {
        throw Object.assign(new Error(`Instance ${id} already exists.`), { statusCode: 409, code: "INSTANCE_ALREADY_EXISTS" });
      }
      let committed = this.controlledInstances.put(instance);
      if (runtime.type === "kubernetes") this.persistence.topology.kubernetesClaims.reserve(id, createId("alloc"));
      const modelSelection = input.modelSelection;
      if (modelSelection && Object.values(modelSelection).some((value) => Array.isArray(value) ? value.length > 0 : Boolean(value))) {
        committed = this.modelRegistry.assign(id, {
          modelSelection,
          modelEntityIds: modelSelection.modelEntityIds,
          codexModelHash: modelSelection.codexModelHash,
          claudeModelHash: modelSelection.claudeModelHash,
          opencodeModelHash: modelSelection.opencodeModelHash,
        }).instance;
      }
      if (input.gitWorkspaceProvisioning?.credentials.every((credential) => credential.retention === "operation-only")) {
        if (runtime.type === "kubernetes") this.persistence.topology.instances.afterCommit(() => this.gitCredentials.putEphemeralWorkspaceProvisioning(input.gitWorkspaceProvisioning));
        else this.gitCredentials.putWorkspaceProvisioning(input.gitWorkspaceProvisioning);
      }
      this.persistence.topology.instanceOperationIntents.put(id, { action: "stop", requestRevision: committed.stateRevision });
      return committed;
    });
    this.persistence.topology.instances.afterCommit(() => this.materializeInstancePrivateConfig(stored));
    return stored;
  }

  removeInstance(id: string, retain: boolean) {
    return this.persistence.transactionSync(() => {
      const instance = this.requireInstance(id);
      if (retain && instance.runtime.kind === 'kubernetes') {
        this.persistence.topology.kubernetesClaims.retain(createId('storage'), instance, now());
      }
      return this.controlledInstances.delete(id);
    });
  }

  restoreClaim(record: import('./persistence/topology-repository.ts').RetainedClaim) {
    const { runtimeId, name, source, imageSelection, imageSnapshot } = record.recovery;
    if (record.deleting || this.requireRuntime(runtimeId).type !== 'kubernetes') {
      throw Object.assign(new Error('Storage is not available for recovery.'), { statusCode: 409, code: 'STORAGE_UNAVAILABLE' });
    }
    return this.persistence.transactionSync(() => {
      const instance = this.createInstance(CreateNodeInstanceSchema.parse({ runtimeId, name, imageSelection, image: imageSnapshot,
        source: source.type === 'local-folder' ? { type: 'managed' } : source, modelSelection: {}, config: { autoImportAgentConfigs: false } }));
      this.persistence.topology.kubernetesClaims.release(record, instance.id);
      return instance.id;
    });
  }

  takeGitWorkspaceProvisioning(instanceId: string) {
    const pending = this.gitCredentials.getWorkspaceProvisioning(instanceId);
    this.gitCredentials.removeWorkspaceProvisioning(instanceId);
    return pending;
  }

  setGitWorkspaceProvisioning(input: GitWorkspaceProvisioningInput) {
    const instance = this.requireInstance(input.instanceId);
    if (instance.source.type === "local-folder" || instance.source.url !== input.remoteUrl) {
      throw Object.assign(new Error(`Git provisioning does not match instance ${instance.id}.`), {
        code: "GIT_WORKSPACE_PROVISIONING_INSTANCE_MISMATCH",
        statusCode: 409,
      });
    }
    if (this.requireRuntime(instance.runtimeId).type === "kubernetes") {
      if (instance.workspace.gitProvisioning?.phase !== 'ready') this.gitCredentials.putEphemeralWorkspaceProvisioning(input);
    }
    else this.gitCredentials.putWorkspaceProvisioning(input);
  }

  private gitWorkspaceProvisioningFor(instance: ControlledInstance): GitWorkspaceProvisioningInput | undefined {
    if (instance.source.type === "local-folder") return undefined;
    const pending = this.gitCredentials.getWorkspaceProvisioning(instance.id);
    if (pending) return pending;
    const authorization = this.gitCredentials.getAuthorizationSet(instance.id);
    const payloads = authorization.credentialIds.flatMap((id) => {
      const payload = this.gitCredentials.getPayload(id);
      return payload ? [payload] : [];
    });
    const candidates = payloads.map((item) => ({
      id: item.credential.id,
      kind: item.credential.kind,
      scope: item.credential.scope,
      status: item.credential.status,
      pinnedKnownHosts: item.secret.kind === "ssh-key" && Boolean(item.secret.pinnedKnownHosts.trim()),
    }));
    const match = resolveGitCredential(instance.source.url, candidates);
    if (match.status === "ambiguous" || match.status === "missing-host-key") {
      throw Object.assign(new Error(`Git credential resolution failed for instance ${instance.id}: ${match.status}.`), {
        code: `GIT_CREDENTIAL_${match.status.replace(/-/g, "_").toUpperCase()}`,
        statusCode: 409,
      });
    }
    return {
      operationId: `gitop_${instance.id}_${instance.stateRevision}`,
      instanceId: instance.id,
      remoteUrl: instance.source.url,
      ref: instance.source.ref,
      clone: instance.source.clone,
      credentials: payloads.map((item, index) => ({
        operationId: `gitcredop_${instance.id}_${instance.stateRevision}_${index}`,
        retention: "instance-retained" as const,
        payload: item,
      })),
    };
  }

  discardGitWorkspaceProvisioning(instanceId: string) {
    return this.gitCredentials.discardPendingWorkspaceProvisioning(instanceId);
  }

  gitWorkspaceProvisioningStatus(instanceId: string) {
    return this.gitCredentials.workspaceProvisioningStatus(instanceId);
  }

  registerInstance(id: string, input: ControlledInstanceRegister, token?: string) {
    const parsed = ControlledInstanceRegisterSchema.parse(input);
    const timestamp = now();
    const existing = this.controlledInstances.get(id);
    if (!existing) {
      const error = new Error(`Instance ${id} was not found on node ${this.nodeId}.`);
      Object.assign(error, { statusCode: 404, code: "NODE_INSTANCE_NOT_FOUND" });
      throw error;
    }
    this.validateInstanceReport(existing, parsed, token);
    verifyProcessIncarnation(existing, "register", parsed.processIncarnationId);
    if (parsed.processIncarnationId && parsed.processIncarnationId === existing.processIncarnationId) {
      return existing;
    }
    warnProtocolVersion(parsed.protocolVersion, `Instance ${id}`);
    const actualVersion = parsed.build?.packageVersion || parsed.instanceVersion;
    const managedArtifacts = runtimeUsesManagedArtifacts(this.requireRuntime(existing.runtimeId));
    const runtimeVersion = runtimeVersionStateForReport(existing, actualVersion, managedArtifacts);
    const updated = ControlledInstanceSchema.parse({
      ...existing,
      status: "registered",
      health: actualVersion === desiredControlledInstanceVersion() ? "ok" : "degraded",
      // Managed releases require inspection before they are ready. A Local
      // Runtime process is the controlled instance bundled with this program.
      ready: !managedArtifacts && actualVersion === desiredControlledInstanceVersion(),
      connectionStatus: "online",
      agentStatus: "online",
      targetStatus: existing.targetStatus,
      uiAccessStatus: existing.uiAccessStatus,
      controlMode: parsed.controlMode,
      protocolVersion: parsed.protocolVersion,
      instanceVersion: parsed.instanceVersion,
      build: parsed.build,
      runtimeVersion,
      processIncarnationId: parsed.processIncarnationId || existing.processIncarnationId,
      capabilities: parsed.capabilities,
      appInventory: parsed.appInventory,
      // The Kubernetes init container prepares the workspace before the process
      // starts, so the adapter owns its observed status. Other runtimes consume
      // the process report while preserving node-owned routing and Git state.
      workspace: existing.runtime.kind === "kubernetes"
        ? existing.workspace
        : mergeReportedWorkspace(existing.workspace, parsed.workspace, existing.source),
      target: existing.target,
      registrationToken: existing.registrationToken || parsed.registrationToken,
      lastHeartbeatAt: timestamp,
      updatedAt: timestamp,
    });
    return this.controlledInstances.putObservation(updated);
  }

  heartbeatInstance(id: string, input: ControlledInstanceHeartbeat, token?: string) {
    const current = this.requireInstance(id);
    this.validateInstanceToken(current, token);
    const parsed = ControlledInstanceHeartbeatSchema.parse(input);
    const {
      aiSessionsStreamId: _aiSessionsStreamId,
      aiSessionsRevision: _aiSessionsRevision,
      ...heartbeat
    } = parsed;
    verifyProcessIncarnation(current, "heartbeat", parsed.processIncarnationId);
    // Until the replacement registers, heartbeats still belong to the process
    // the Kubernetes restart is retiring. Registration owns the handover.
    if (current.runtime.kind === "kubernetes" && ["stopping", "starting"].includes(current.status)
      && this.instanceOperationIntent(id)?.action === "restart") return current;
    warnProtocolVersion(parsed.protocolVersion, `Instance ${id}`);
    const timestamp = now();
    const target = current.target;
    const targetStatus = current.targetStatus;
    const actualVersion = parsed.build?.packageVersion || current.build?.packageVersion || current.instanceVersion;
    const managedArtifacts = runtimeUsesManagedArtifacts(this.requireRuntime(current.runtimeId));
    const runtimeVersion = runtimeVersionStateForReport(current, actualVersion, managedArtifacts);
    const reportedHealth = parsed.health || current.health;
    const authoritativeReady = (parsed.status || current.status) === "running" && reportedHealth !== "failed";
    const updated = ControlledInstanceSchema.parse({
      ...current,
      ...heartbeat,
      // Kubernetes workspace observations belong to the adapter. Other runtimes
      // consume the process report while preserving node-owned routing and Git state.
      ...(current.runtime.kind === "kubernetes"
        ? { workspace: current.workspace }
        : parsed.workspace
          ? { workspace: mergeReportedWorkspace(current.workspace, parsed.workspace, current.source) }
          : {}),
      target,
      ready: authoritativeReady,
      health: reportedHealth,
      runtimeVersion,
      processIncarnationId: parsed.processIncarnationId || current.processIncarnationId,
      agentStatus: "online",
      targetStatus,
      uiAccessStatus: targetStatus,
      connectionStatus: "online",
      build: parsed.build || current.build,
      lastHeartbeatAt: timestamp,
      updatedAt: timestamp,
    });
    return this.controlledInstances.putObservation(updated);
  }

  private validateInstanceReport(existing: ControlledInstance, input: ControlledInstanceRegister, token?: string) {
    this.validateInstanceToken(existing, token || input.registrationToken);
    if (input.instanceId && input.instanceId !== existing.id) {
      throwForbidden("INSTANCE_ID_MISMATCH", `Instance ${input.instanceId} cannot register as ${existing.id}.`);
    }
    if (input.nodeId && input.nodeId !== this.nodeId) {
      throwForbidden("INSTANCE_NODE_MISMATCH", `Instance ${existing.id} belongs to node ${this.nodeId}.`);
    }
    if (input.runtimeId && input.runtimeId !== existing.runtimeId) {
      throwForbidden("INSTANCE_RUNTIME_MISMATCH", `Instance ${existing.id} belongs to runtime ${existing.runtimeId}.`);
    }
    const expectedImageIds = [
      existing.imageSelection?.imageId,
      existing.imageSnapshot?.id,
      existing.environmentTemplateOrigin?.imageId,
    ].filter((imageId): imageId is string => Boolean(imageId));
    if (input.imageSelection && !expectedImageIds.includes(input.imageSelection.imageId)) {
      throwForbidden("INSTANCE_IMAGE_MISMATCH", `Instance ${existing.id} belongs to image ${expectedImageIds[0] ?? "unknown"}.`);
    }
  }

  private validateInstanceToken(instance: ControlledInstance, token?: string) {
    if (!instance.registrationToken || token !== instance.registrationToken) {
      throwForbidden("INSTANCE_REGISTRATION_TOKEN_INVALID", `Invalid registration token for instance ${instance.id}.`);
    }
  }

  authenticateInstance(instanceId: string, token?: string) {
    const instance = this.requireInstance(instanceId);
    this.validateInstanceToken(instance, token);
    return instance;
  }

  context(instance: ControlledInstance, modelEnv: Record<string, string> = this.resolvedAssignedModelEnvironment(instance.id)): ExecutorContext {
    const effectiveModelEnv = modelEnv;
    const image = instance.imageSnapshot || InstanceImageSnapshotSchema.parse({ id: "img_localhost", origin: "custom", name: "Localhost", repository: "localhost", tag: "local", requestedReference: "localhost:local", pullPolicy: "if-not-present", capabilities: [], optionalApps: [], defaultEnv: {}, labels: {}, createdAt: instance.createdAt, updatedAt: instance.updatedAt });
    const privateConfig = this.materializeInstancePrivateConfig(instance, effectiveModelEnv);
    const gitWorkspaceProvisioning = this.gitWorkspaceProvisioningFor(instance);
    return {
      project: projectForInstance(instance),
      image,
      node: this.node,
      runtime: this.requireRuntime(instance.runtimeId),
      instance,
      operationIntent: this.instanceOperationIntent(instance.id),
      onLocalProcessSpawned: () => this.applyInstanceLifecycle(instance.id, { type: "local-process-spawned" }),
      nodeAgentUrl: this.containerUrl,
      modelEnv: effectiveModelEnv,
      privateConfigPath: this.instancePrivateConfigs.filePath(privateConfig.instanceId),
      ...(gitWorkspaceProvisioning ? {
        gitWorkspaceProvisioning,
        completeGitWorkspaceProvisioning: () => this.gitCredentials.completeWorkspaceProvisioning(instance.id, gitWorkspaceProvisioning.operationId),
      } : {}),
    };
  }
}
