import { instanceFolderAccess, instanceLivenessAt, instanceProjectFolderSource, isManagedWorkspace, projectInstanceConnectionStatus } from "@task-handoff/protocol/control-plane";
import type { NotificationPolicyMutation, NodeNotificationQuery } from "@task-handoff/protocol/node-notifications";
import { DesktopTurnSettingsService } from "../remote-desktop/turn-settings.ts";
import { BrowserPolicyStore } from "../instances/browser-policy.ts";
import type { DesktopManagedOperation } from "@task-handoff/runtime-shared/remote-desktop-managed";
import {
  CONTROL_PLANE_PROTOCOL_VERSION,
  CLOUD_ACCOUNT_NODE_HANDLE_LABEL,
  CLOUD_RELAY_CLAIM_DISABLED_LABEL,
  AppManagementJobResponseSchema,
  AppManagementUpdateCheckResponseSchema,
  AppManagementSnapshotSchema,
  AppInstallEnvironmentSchema,
  AppInstallEnvironmentTestResponseSchema,
  AppInstallEnvironmentUpdateResponseSchema,
  AppInstallSourceUpdateSchema,
  ControlledInstanceSchema,
  controlledInstanceAcceptsTraffic,
  CustomImageProfileSchema,
  InstanceDeleteInputSchema,
  LEGACY_MARKET_IMAGE_IDS,
  NodeImageAvailabilitySchema,
  NodeFolderTreeEntrySchema,
  NodeFolderPlaceSchema,
  sanitizeStoredImageProfile,
  sanitizeStoredProject,
  supportsAiSessionFileSizeLimitSettings,
  supportsAiSessionPersistenceSettings,
  supportsAiSessionTerminalSnapshot,
  supportsAppSessionTerminalInput,
  supportsAiSessionNextInputSuggestion,
  supportsAiSessionNextInputSuggestionModelSelection,
  supportsAiSessionNextInputSuggestionReasoningEffort,
  supportsControlledInstanceCodexManagedSettings,
  supportsControlledInstanceAppVersionSelection,
  supportsControlledInstanceThMiniApps,
  supportsGitCredentialProxy,
  supportsNodeFolderPlaces,
  nodeAgentCapabilitiesFromPublicNode,
  supportsNodeFolderPages,
  type NodeFolderPageQuery,
  type NodeFolderPage,
  supportsNodeRuntimeOperation,
  type NodeAgentKubernetesOperation,
  supportsNodeLocalFolderNameUpdate,
  supportsNodeLocalInstancePrimaryFolder,
  supportsNodeAiSessionFileAttachmentLimit,
  supportsNodeAiSessionNextInputSuggestion,
  supportsNodeAiSessionNextInputSuggestionModelSelection,
  supportsNodeAiSessionNextInputSuggestionReasoningEffort,
  supportsNodeCodexManagedSettings,
  supportsNodeOpenCodeBriefToolUpdates,
  supportsNodeBuiltInAgentToolSettings,
  BuiltInAgentToolSettingsPatchSchema,
  supportsNodeManagedGitCredentialRegistry,
  supportsNodeGitCredentialRuntimeBroker,
  supportsNodeThMiniAppStoreInstall,
  NodeSchema,
  PendingRouteSchema,
  ProjectSchema,
  type ChatGatewayMessage,
  type ChatBridgeConfig,
  type ChatSessionBinding,
  type ControlledInstance,
  type ControlledInstanceHeartbeat,
  type InstanceAppInventorySnapshot,
  type InstanceLifecycleSnapshot,
  type InstanceLifecycleHeartbeat,
  type CustomImageProfile,
  type ModelConfig,
  type Node,
  type NodeLocalFolder,
  type NodeRuntime,
  type PendingRoute,
  type Project,
  type UpdateCheckRequest,
  type ApplyUpdateRequest,
  type AppManagementOperationRequest,
} from "@task-handoff/protocol/control-plane";
import {
  ThMiniAppAgentToolCatalogSchema,
  ThMiniAppAgentInvocationClaimInputSchema,
  ThMiniAppAgentInvocationClaimSchema,
  ThMiniAppAgentInvocationListSchema,
  ThMiniAppAgentInvocationResultAcceptedSchema,
  ThMiniAppAgentInvocationResultInputSchema,
  ThMiniAppSessionWidgetDismissInputSchema,
  ThMiniAppSessionWidgetSnapshotSchema,
  ThMiniAppSessionWidgetChangeSchema,
  ThMiniAppWidgetEligibilitySchema,
  type ThMiniAppAgentInvocationClaimInput,
  type ThMiniAppAgentInvocationResultInput,
  type ThMiniAppSessionWidgetDismissInput,
} from "@task-handoff/protocol/th-mini-app-widget";
import { parseResponse } from "@task-handoff/protocol/response-validation";
import { AppProfileListSchema, AppProfileSchema } from "@task-handoff/protocol/app-profiles";
import { CustomAppCatalogSchema, projectInstanceAppCatalog, type CustomAppCatalogUpdateInput } from "@task-handoff/protocol/app-catalog";
import {
  ConfigSyncBatchResultSchema,
  ConfigSyncProgramSchema,
  ConfigSyncRequestSchema,
  ConfigSyncStateSchema,
  type ConfigSyncRequest,
} from "@task-handoff/protocol/config-sync";
import {
  AiSessionDeltaResponseSchema,
  AiSessionsStateSchema,
  AiSessionTerminalSnapshotSchema,
  AiSessionTranscriptSchema,
  type AiSessionCommandInput,
  type AiSessionDeltaResponse,
  type AiSessionCreateInput,
  type AiSessionForkInput,
  type AiSessionSideChatCreateInput,
  type AiSessionRenameInput,
  type AiSessionSetColorTagInput,
  type AiSessionSetPinnedInput,
  type AiSessionTagColor,
  type AiSessionMessageAttachment,
  type AiSessionMessageAttachmentRef,
  type AiSessionPermissionMode,
  type AiSessionReference,
  type AiSessionMentionSpan,
  type AiSessionResumeInput,
  type AiSessionSendMode,
  type AiSessionsSnapshot,
} from "@task-handoff/protocol/ai-sessions";
import { AppSessionDeltaResponseSchema, AppSessionLogsSchema, AppSessionsStateSchema, AppTerminalInputResultSchema, emptyAppSessionsSnapshot, type AppSessionDeltaResponse, type AppSessionsSnapshot, type AppTerminalInput } from "@task-handoff/protocol/app-sessions";
import type { ControlPlaneTriggerMutationFailure } from "@task-handoff/protocol/triggers";
import {
  RepositoryBranchesSchema,
  RepositoryCreateWorktreeResultSchema,
  RepositoryMoveWorktreePreflightSchema,
  RepositoryMoveWorktreeResultSchema,
  RepositoryRemoveWorktreeResultSchema,
  RepositoryWorktreesSchema,
  type AiSessionCreationMentionFileSearchInput,
  type RepositoryAiSessionGitSelection,
  type RepositoryCreateWorktreeRequest,
  type RepositoryMoveWorktreePreflightRequest,
  type RepositoryMoveWorktreeRequest,
  type RepositoryRemoveWorktreeRequest,
} from "@task-handoff/protocol/repository";
import { StorySchema } from "@task-handoff/protocol/stories";
import {
  ThMiniAppBridgeCancelResultSchema,
  ThMiniAppBridgeCatalogResultSchema,
  ThMiniAppBridgeCloseResultSchema,
  ThMiniAppBridgeInvokeResultSchema,
  ThMiniAppBridgeSessionCreateInputSchema,
  ThMiniAppBridgeSessionSchema,
  ThMiniAppCreateInputSchema,
  ThMiniAppLifecycleInputSchema,
  ThMiniAppEntryDocumentInputSchema,
  ThMiniAppEventsPageSchema,
  ThMiniAppFrontendDeliverySchema,
  ThMiniAppOpenInputSchema,
  ThMiniAppOpeningLeaseSchema,
  ThMiniAppRecordSchema,
  ThMiniAppSettingsSchema,
  ThMiniAppSettingsUpdateInputSchema,
  ThMiniAppSnapshotSchema,
  ThMiniAppUpdateInputSchema,
  assertSafeThMiniAppRelativePath,
  type ThMiniAppCreateInput,
  type ThMiniAppEntryDocumentInput,
  type ThMiniAppBridgeCancelInput,
  type ThMiniAppBridgeCancelResult,
  type ThMiniAppBridgeCatalogResult,
  type ThMiniAppBridgeInvokeInput,
  type ThMiniAppBridgeInvokeResult,
  type ThMiniAppBridgeSessionCreateInput,
  type ThMiniAppBridgeSession,
  type ThMiniAppFrontendFileExpectation,
  type ThMiniAppOpeningLease,
  type ThMiniAppUpdateInput,
  type ThMiniAppSettingsUpdateInput,
  type ThMiniAppOpenInput,
} from "@task-handoff/protocol/th-mini-apps";
import {
  ThMiniAppBridgeBindingSchema,
  ThMiniAppBridgeSessionCreatedSchema,
  type ThMiniAppBridgeBinding,
} from "@task-handoff/protocol/th-mini-app-internal";
import {
  ThMiniAppDebugClaimInputSchema,
  ThMiniAppDebugClaimResultSchema,
  ThMiniAppDebugDenyResultSchema,
  ThMiniAppDebugHostRequestInputSchema,
  ThMiniAppDebugRequestSnapshotSchema,
  ThMiniAppDebugRequestSchema,
  ThMiniAppDebugSessionActivateInputSchema,
  ThMiniAppDebugSessionReadySchema,
  TH_MINI_APP_DEBUG_CONTROL_PLANE_HEADER,
} from "@task-handoff/protocol/th-mini-app-debug";
import {
  ThMiniAppCatalogSourceCreateInputSchema,
  ThMiniAppCatalogSourceUpdateInputSchema,
  ThMiniAppStoreInstallInputSchema,
  ThMiniAppStoreInstallResultSchema,
  type ThMiniAppCatalogChangedEvent,
  type ThMiniAppCatalogSourceCreateInput,
  type ThMiniAppCatalogSourceUpdateInput,
  type ThMiniAppStoreInstallInput,
  type ThMiniAppStoreInstallResult,
} from "@task-handoff/protocol/th-mini-app-catalog";
import {
  ThMiniAppStoreInstallCommandSchema,
  type ThMiniAppStoreInstallCommand,
} from "@task-handoff/protocol/th-mini-app-store-internal";
import { AiSessionActionService } from "../sessions/ai-session-actions.ts";
import {
  assertAiSessionReferenceTargets,
  buildControlPlaneAiSessionMentionCandidates,
  mergeAiSessionResourceMentionCatalog,
} from "../sessions/ai-session-resource-mentions.ts";
import { clientRequestTraceId, type RequestTimingDiagnostics } from "@task-handoff/runtime-shared/http/server-timing";
export { assertAiSessionRuntimePathSupport } from "../sessions/ai-session-actions.ts";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import writeFileAtomic from "write-file-atomic";
import { z } from "zod";
import type { CommandRunner } from "@task-handoff/runtime-shared/process/command-runner";
import { ControlPlaneNodeAgentClient, type NodeAgentTransport, type NodeAgentWebSocket } from "../nodes/client.ts";
import { ControlPlaneNodeAgentGateway } from "../nodes/gateway.ts";
import type { ControlPlaneNodeFleetUpdatedEvent } from "@task-handoff/protocol/control-plane-directory";
import { createDirectNodeAgentTransport } from "../nodes/direct-transport.ts";
import { NodeAgentTransportResolver } from "../nodes/transport-resolver.ts";
import { ControlPlaneProxyNodeAgentTransport } from "../nodes/control-plane-proxy-transport.ts";
import { ControlPlaneProxyPrivateStore, controlPlaneProxyPrivateStorePaths } from "../nodes/control-plane-proxy-private-store.ts";
import { ControlPlaneProxyLifecycle } from "../nodes/proxy-lifecycle.ts";
import { NodeConnectionManager } from "../nodes/connection-manager.ts";
import { NodeJoinService } from "../nodes/join-service.ts";
import { NodeInstallClaims } from "../nodes/install-claims.ts";
import { ControlPlaneModelService } from "../models/service.ts";
import { ControlPlaneModelRepository } from "../models/repository.ts";
import { ControlledInstanceGateway, hasInstanceProxyEndpoint, isInstanceProxyOnline } from "../instances/gateway.ts";
import { InstanceBoardReader } from "../instances/board-reader.ts";
import { ControlledInstanceCreator } from "../instances/creator.ts";
import { ControlPlaneTriggerService, type ControlPlaneTriggerEvent } from "../triggers/service.ts";
import {
  ThMiniAppCatalogService,
  type ThMiniAppCatalogMutationResult,
} from "../th-mini-app-store/service.ts";
import { ControlPlaneCatalogService } from "../catalog/service.ts";
import { EmbeddedMarketCatalogProvider, MarketCatalogService, embeddedMarketCatalogSnapshot } from "../catalog/market.ts";
import {
  RemoteMarketCatalogProvider,
  loadCachedMarketCatalogSnapshot,
} from "../catalog/remote-market.ts";
import { ControlPlaneGitCredentialService } from "../git-credentials/service.ts";
import { ControlPlaneGitRepository } from "../git-credentials/repository.ts";
import { AppAccessService, type AppAccessMode } from "../instances/app-access-service.ts";
import { ChatActionTokenService, type ChatActionToken } from "../chat/action-token-service.ts";
import { ChatBridgeService } from "../chat/bridges/service.ts";
import { ControlPlaneChatRepository, ControlPlaneChatStore } from "../chat/bridges/repository.ts";
import { ChatSessionService } from "../chat/sessions/service.ts";
import { ControlPlaneChatSessionRuntime } from "../chat/sessions/runtime.ts";
import {
  ConfigSyncPreferenceRecordSchema,
  defaultConfigSyncPreferences,
  normalizeConfigSyncWorkspaceFolder,
  sanitizeStoredConfigSyncPreferenceRecord,
  type ConfigSyncPreferenceRecord,
} from "../instances/config-sync.ts";
import { relativeNodePathSegments, resolveNodePath } from "../nodes/path.ts";
import { supportsNodeRetainedStorage, supportsNodeUpdateObservation } from "@task-handoff/protocol/node-agent-capabilities";
import { publicInstance, publicInstanceWithAccess, publicNode, publicNodeAgentCapabilities, publicProject, workspacePolicyForSource } from "../public-records.ts";
import { controlPlaneDiagnosticLogsEnabled, errorDiagnostic, errorMessage, now, throwNotFound } from "./helpers.ts";
import {
  CreateNodeControlPlaneConnectionInputSchema,
  ControlPlaneSettingsSchema,
  sanitizeStoredControlPlaneSettings,
  UpdateInstanceInputSchema,
  UpdateNodeInputSchema,
  type ControlPlaneSettings,
  type UpdateInstanceInput,
  type UpdateNodeInput,
} from "./inputs.ts";
import type { ControlPlaneStorePaths } from "../persistence/paths.ts";
import { ControlPlanePersistenceMaintenance } from "../persistence/maintenance.ts";
import { JsonCollection, JsonFile, createId } from "@task-handoff/runtime-shared/persistence/store";
import type { ControlPlaneProxyError, ProxyTargetEvent, ProxyTargetSnapshot } from "@task-handoff/protocol/control-plane-proxy";
import type { NodeConnectionRuntime } from "../nodes/connection-runtime.ts";
import {
  ControlPlaneNodeRepository,
  ControlPlaneNodeStore,
  ControlPlanePairingRevokeRepository,
  ControlPlanePairingRevokeStore,
  type ControlPlaneNodeStorage,
  type ControlPlanePairingRevokeStorage,
} from "../nodes/repository.ts";
import type { ControlPlaneDatabase } from "../persistence/database/index.ts";
import type { SecretEnvelopeService } from "../persistence/secret-envelope.ts";

export function parseInstanceAppManagementSnapshot(value: unknown) {
  try {
    return parseResponse(AppManagementSnapshotSchema, value);
  } catch (error) {
    if (error instanceof z.ZodError) {
      const unsupported = new Error("This controlled instance does not support managed app operations.");
      Object.assign(unsupported, { statusCode: 409, code: "INSTANCE_APP_MANAGEMENT_UNSUPPORTED" });
      throw unsupported;
    }
    throw error;
  }
}

/** 实例自定义目录的公开投影只保留 schemaVersion 与 items，实例文件路径留在实例边界内。 */
function parseCustomAppCatalog(value: unknown) {
  const record = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return CustomAppCatalogSchema.parse({
    schemaVersion: record.schemaVersion ?? 1,
    items: record.items ?? [],
  });
}

type FetchImpl = typeof fetch;
type ServiceLogger = {
  info?: (data: unknown, message?: string) => void;
  warn?: (data: unknown, message?: string) => void;
  error?: (data: unknown, message?: string) => void;
};
const CONTROL_PLANE_LOCAL_NODE_LABEL = "task-handoff.control-plane.local";
const CONTROL_PLANE_BUILTIN_NODE_LABEL = "task-handoff.control-plane.builtin";
// Capability documents are cached on the node record. Direct-http nodes never
// deliver the capabilities-changed tunnel event, so model writes revalidate
// the document on demand: explicit operations force a probe, background
// convergence respects this TTL.
const NODE_CAPABILITY_REFRESH_TTL_MS = 10 * 60_000;

export type ControlPlaneServiceOptions = {
  fetchImpl?: FetchImpl;
  dockerCommandRunner?: CommandRunner;
  nodeAgentTransport?: NodeAgentTransport;
  logger?: ServiceLogger;
  nodeConnectionRuntime?: NodeConnectionRuntime;
  onFleetStateChanged?: (state: ControlPlaneNodeFleetUpdatedEvent) => void;
  onThMiniAppCatalogChanged?: (event: ThMiniAppCatalogChangedEvent) => void;
  database?: ControlPlaneDatabase;
  secrets?: SecretEnvelopeService;
  marketCatalog?: {
    url?: string;
    publicKey?: string;
    keyId?: string;
    allowedRepositoryPrefixes?: string[];
    cachePath?: string;
    refreshIntervalMs?: number;
  };
};

function isControlPlaneLocalNode(node: Node) {
  return node.labels[CONTROL_PLANE_LOCAL_NODE_LABEL] === "true";
}

function isControlPlaneBuiltinNode(node: Node) {
  return node.labels[CONTROL_PLANE_BUILTIN_NODE_LABEL] === "true";
}

/** The stored pairing of a cloud-relay node, if the first claim already pinned one. */
function cloudRelayPairingOf(node: Node): { keyId: string; secret: string } | undefined {
  if (node.auth.mode !== "paired-hmac" || !node.auth.keyId || !node.auth.secret) return undefined;
  return { keyId: node.auth.keyId, secret: node.auth.secret };
}

function nodeAgentCapabilityDocument(node: Node) {
  const agent = node.capabilities.agent;
  return agent && typeof agent === "object" && !Array.isArray(agent)
    ? (agent as { capabilities?: unknown }).capabilities
    : undefined;
}

function jsonRequestInit(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

/**
 * Node-agent routes stay relative to the transport's `/api/node-agent`
 * prefix. Prefixing the path here doubles it (`fetchDirectNodeAgentEndpoint`
 * also adds the segment) and turns every th-mini-app call into a remote 404.
 */
export function thMiniAppNodeAgentRoute(instanceId: string, suffix: string) {
  return `/instances/${encodeURIComponent(instanceId)}/th-mini-apps${suffix}`;
}

export class ControlPlaneService {
  private readonly projects: JsonCollection<Project>;
  private readonly modelService: ControlPlaneModelService;
  private readonly images: JsonCollection<CustomImageProfile>;
  readonly nodes: ControlPlaneNodeStorage;
  private readonly nodeStore: ControlPlaneNodeStore;
  private readonly pendingPairingRevokes: ControlPlanePairingRevokeStorage;
  private readonly pairingRevokeStore: ControlPlanePairingRevokeStore;
  private readonly chatStore: ControlPlaneChatStore;
  private readonly nodeJoinService: NodeJoinService;
  readonly nodeInstallClaims: NodeInstallClaims;
  private readonly configSyncPreferences: JsonCollection<ConfigSyncPreferenceRecord>;
  private readonly settings: JsonFile<ControlPlaneSettings>;
  readonly paths: ControlPlaneStorePaths;
  private readonly fetchImpl: FetchImpl;
  private readonly dockerCommandRunner: CommandRunner | undefined;
  private readonly logger: ServiceLogger | undefined;
  private diagnosticLogsState: boolean;
  private readonly nodeConnectionRuntime: NodeConnectionRuntime | undefined;
  private readonly appAccessService: AppAccessService;
  private readonly persistenceMaintenance: ControlPlanePersistenceMaintenance;
  private readonly chatActionTokenService = new ChatActionTokenService();
  private readonly nodeAgentTransportResolver: NodeAgentTransportResolver;
  readonly proxyPrivateStore: ControlPlaneProxyPrivateStore;
  private readonly proxyLifecycle: ControlPlaneProxyLifecycle;
  private readonly nodeConnectionManager: NodeConnectionManager;
  private readonly nodeAgentGateway: ControlPlaneNodeAgentGateway;
  private readonly nodeCapabilityCheckedAt = new Map<string, number>();
  private readonly nodeCapabilityRefreshes = new Map<string, Promise<Node>>();
  private readonly controlPlanePairingIdentityBindings = new Map<string, Promise<void>>();
  private readonly controlledInstanceGateway: ControlledInstanceGateway;
  private readonly aiSessionActionService: AiSessionActionService;
  private readonly controlledInstanceCreator: ControlledInstanceCreator;
  private readonly instanceBoardReader = new InstanceBoardReader();
  private readonly controlPlaneTriggerService: ControlPlaneTriggerService;
  private readonly catalogService: ControlPlaneCatalogService;
  private readonly thMiniAppStoreCatalog: ThMiniAppCatalogService;
  private readonly marketCatalogService: MarketCatalogService;
  private readonly marketCatalogRemote: RemoteMarketCatalogProvider | undefined;
  private marketCatalogRefreshTimer: NodeJS.Timeout | undefined;
  readonly desktopTurn: DesktopTurnSettingsService;
  readonly browserPolicy: BrowserPolicyStore;
  readonly notificationReads: ControlPlaneDatabase["notificationReads"];
  notificationDevices?: import("../notifications/devices.ts").ControlPlaneNotificationDevices;
  readonly gitCredentials: ControlPlaneGitCredentialService;
  private readonly chatBridgeService: ChatBridgeService;
  private readonly chatSessionService: ChatSessionService;
  private readonly chatSessionRuntime: ControlPlaneChatSessionRuntime;
  private aiSessionSnapshotProvider: ((options?: { refresh?: boolean }) => Promise<{ updatedAt: string; instances: Array<{ instanceId: string; streamId: string; aiSessions: AiSessionsSnapshot; revision: number; lastEventAt: string }> }>) | undefined;
  private appSessionSnapshotProvider: ((options?: { refresh?: boolean }) => Promise<{ updatedAt: string; instances: Array<{ instanceId: string; streamId: string; appSessions: AppSessionsSnapshot; revision: number; lastEventAt: string }> }>) | undefined;
  private readonly thMiniAppBridgeSessions = new Map<string, {
    instanceId: string;
    session: ThMiniAppBridgeSession;
    binding: ThMiniAppBridgeBinding;
    expiresAtMs: number;
  }>();
  private readonly thMiniAppFrontendRuntimeSessions = new Map<string, {
    instanceId: string;
    appId: string;
    leaseId: string;
    revision: number;
    frontendDigest: string;
    entryPath: string;
    hasBackend: boolean;
    appName: string;
    entryDocumentAuthorized: boolean;
    bridge?: { session: ThMiniAppBridgeSession; handshakeNonce: string };
    bridgeTransport: "message-port" | "electron-debug";
    expiresAtMs: number;
  }>();

  constructor(paths: ControlPlaneStorePaths, options: ControlPlaneServiceOptions = {}) {
    if (!options.database || !options.secrets) throw new Error("Control Plane database and secret envelope service are required.");
    this.desktopTurn = new DesktopTurnSettingsService(options.database.desktopTurn, options.secrets);
    this.browserPolicy = new BrowserPolicyStore(options.database.browserPolicy);
    this.notificationReads = options.database.notificationReads;
    this.paths = paths;
    this.fetchImpl = options.fetchImpl || fetch;
    this.dockerCommandRunner = options.dockerCommandRunner;
    this.nodeConnectionRuntime = options.nodeConnectionRuntime;
    this.persistenceMaintenance = new ControlPlanePersistenceMaintenance(paths, {
      logger: (message, details) => this.logWarn(details, message),
    });
    const storeOptions = <T,>(schema: z.ZodType<T>) => ({
      schema,
      logger: (message: string, details: Record<string, unknown>) => this.logWarn(details, message),
    });
    this.proxyPrivateStore = new ControlPlaneProxyPrivateStore(
      controlPlaneProxyPrivateStorePaths(paths.dataDir),
      (message, details) => this.logWarn(details, message),
    );
    const directNodeAgentTransport = createDirectNodeAgentTransport(this.fetchImpl);
    this.nodeAgentTransportResolver = new NodeAgentTransportResolver({
      direct: {
        ...directNodeAgentTransport,
        request: (node, route, init) => this.observeDirectNodeAgentRequest(directNodeAgentTransport.request, node, route, init),
      },
      tunnel: options.nodeAgentTransport,
      proxy: new ControlPlaneProxyNodeAgentTransport({
        credentialForNode: (node) => this.proxyPrivateStore.nodeCredential(node.id),
        fetchImpl: this.fetchImpl,
      }),
    });
    const diagnosticLogsDefault = controlPlaneDiagnosticLogsEnabled();
    this.diagnosticLogsState = diagnosticLogsDefault;
    this.settings = new JsonFile(paths.settingsPath, () => ControlPlaneSettingsSchema.parse({ diagnosticLogs: diagnosticLogsDefault }), {
      ...storeOptions(ControlPlaneSettingsSchema),
      sanitize: (value) => sanitizeStoredControlPlaneSettings(value, { diagnosticLogs: diagnosticLogsDefault }),
    });
    this.logger = options.logger ? {
      info: (data, message) => { if (this.diagnosticLogsEnabled()) options.logger?.info?.(data, message); },
      warn: (data, message) => { if (this.diagnosticLogsEnabled()) options.logger?.warn?.(data, message); },
      error: (data, message) => { if (this.diagnosticLogsEnabled()) options.logger?.error?.(data, message); },
    } : undefined;
    const nodeAgentClient = new ControlPlaneNodeAgentClient({
      request: (node, route, init) => this.resolveNodeAgentTransport(node).request(node, route, init),
      logger: this.logger,
    });
    this.nodeAgentGateway = new ControlPlaneNodeAgentGateway(nodeAgentClient, {
      onFleetStateChanged: options.onFleetStateChanged,
    });
    this.controlledInstanceGateway = new ControlledInstanceGateway({
      requireNode: (nodeId) => this.requireNode(nodeId),
      nodeAgentTransport: (node) => this.nodeAgentTransportResolver.resolve(node),
      controlPlaneId: () => this.proxyPrivateStore.controlPlaneId(),
    });
    this.thMiniAppStoreCatalog = new ThMiniAppCatalogService({
      repository: options.database.thMiniAppCatalog,
      fetchImpl: this.fetchImpl,
      onCatalogChanged: options.onThMiniAppCatalogChanged,
    });
    this.aiSessionActionService = new AiSessionActionService({
      requireInstance: (instanceId) => this.requireControlledInstance(instanceId, true) as Promise<ControlledInstance>,
      request: (instance, route, init, onTiming) => this.instanceRequest(instance, route, init, onTiming),
      requireRuntime: (nodeId, runtimeId) => this.requireNodeRuntimeOnNode(nodeId, runtimeId),
      syncInstanceModels: (instanceId) => this.syncInstanceModels(instanceId),
      controlPlaneId: () => this.proxyPrivateStore.controlPlaneId(),
      prepareInstanceForControlPlane: (instance) => this.ensureControlPlanePairingIdentity(instance),
    });
    this.projects = new JsonCollection(paths.projectsDir, { ...storeOptions(ProjectSchema), sanitize: sanitizeStoredProject });
    this.modelService = new ControlPlaneModelService({
      repository: new ControlPlaneModelRepository(options.database, options.secrets),
      gateway: this.nodeAgentGateway,
      listNodes: () => this.listNodes(),
      requireNode: (id) => this.requireNode(id),
      fetchImpl: this.fetchImpl,
      ensureNodeCapabilities: (node, refreshOptions) => this.ensureNodeCapabilities(node, refreshOptions),
      listInstances: () => this.listCachedNodeInstances(),
    });
    this.images = new JsonCollection(paths.imagesDir, {
      ...storeOptions(CustomImageProfileSchema),
      sanitize: (value) => sanitizeStoredImageProfile(value, (warning) => this.logWarn(warning, "legacy image profile field was migrated")),
    });
    this.nodeStore = new ControlPlaneNodeStore(new ControlPlaneNodeRepository(options.database, options.secrets), {
      commitPairing: (node, revokeId) => options.database!.transaction(async (database) => {
        const stored = await new ControlPlaneNodeRepository(database, options.secrets!).put(node);
        await database.pairingRevocations.delete(revokeId);
        return stored;
      }),
    });
    this.nodes = this.nodeStore;
    this.nodeInstallClaims = new NodeInstallClaims({
      nodes: this.nodeStore,
      database: options.database,
      origin: () => this.getSettings().publicBaseUrl,
    });
    this.pairingRevokeStore = new ControlPlanePairingRevokeStore(new ControlPlanePairingRevokeRepository(options.database, options.secrets));
    this.pendingPairingRevokes = this.pairingRevokeStore;
    this.proxyLifecycle = new ControlPlaneProxyLifecycle({
      nodes: this.nodes,
      privateStore: this.proxyPrivateStore,
      fetchImpl: this.fetchImpl,
      requireNode: (id) => this.requireNode(id),
      deleteNode: (id) => this.deleteNode(id),
    });
    this.nodeConnectionManager = new NodeConnectionManager({
      nodes: this.nodes,
      pendingPairingRevokes: this.pendingPairingRevokes,
      fetchImpl: this.fetchImpl,
      controlPlaneId: () => this.proxyPrivateStore.controlPlaneId(),
      localNodeLabel: CONTROL_PLANE_LOCAL_NODE_LABEL,
      builtinNodeLabel: CONTROL_PLANE_BUILTIN_NODE_LABEL,
      info: (data, message) => this.logInfo(data, message),
      warn: (data, message) => this.logWarn(data, message),
    });
    this.chatStore = new ControlPlaneChatStore(new ControlPlaneChatRepository(options.database, options.secrets));
    this.nodeJoinService = new NodeJoinService({
      nodes: this.nodes,
    });
    this.configSyncPreferences = new JsonCollection(path.join(paths.dataDir, "config-sync-preferences"), {
      ...storeOptions(ConfigSyncPreferenceRecordSchema),
      sanitize: sanitizeStoredConfigSyncPreferenceRecord,
    });
    const marketCachePath = options.marketCatalog?.cachePath ?? paths.marketCachePath;
    this.marketCatalogRemote = options.marketCatalog?.url
      && options.marketCatalog.publicKey?.trim()
      ? new RemoteMarketCatalogProvider({
        url: options.marketCatalog.url,
        publicKey: options.marketCatalog.publicKey,
        keyId: options.marketCatalog.keyId,
        allowedRepositoryPrefixes: options.marketCatalog.allowedRepositoryPrefixes,
        cachePath: marketCachePath,
        fetchImpl: this.fetchImpl,
        log: (message, details) => this.logWarn(details, message),
      })
      : undefined;
    if (options.marketCatalog?.url && !options.marketCatalog.publicKey?.trim()) {
      this.logWarn({ url: options.marketCatalog.url }, "remote market catalog requires a signing public key; using the bundled market");
    }
    this.marketCatalogService = new MarketCatalogService(
      loadCachedMarketCatalogSnapshot(marketCachePath) ?? embeddedMarketCatalogSnapshot(),
    );
    const refreshIntervalMs = options.marketCatalog?.refreshIntervalMs ?? 0;
    if (this.marketCatalogRemote && refreshIntervalMs > 0) {
      this.marketCatalogRefreshTimer = setInterval(() => { void this.refreshMarketCatalog(); }, refreshIntervalMs);
      this.marketCatalogRefreshTimer.unref();
      void this.refreshMarketCatalog();
    }
    this.gitCredentials = new ControlPlaneGitCredentialService(new ControlPlaneGitRepository(options.database, options.secrets), {
      repositoryReferences: (credentialId) => this.projects.list().flatMap((project) => {
        const source = project.source;
        return source.type !== "local-folder" && source.auth.secretId === credentialId
          ? [{ id: project.id, name: project.name, url: source.url, authType: source.auth.type as "ssh-key" | "https-token" }]
          : [];
      }),
    });
    this.catalogService = new ControlPlaneCatalogService({
      projects: this.projects,
      images: this.images,
      market: this.marketCatalogService,
      settings: this.settings,
      defaultNodeId: () => this.defaultNodeId(),
      requireGitCredential: (id) => this.gitCredentials.requirePublic(id),
    });
    this.controlledInstanceCreator = new ControlledInstanceCreator({
      gateway: this.nodeAgentGateway,
      defaultNodeId: () => this.defaultNodeId(),
      requireProject: (id) => this.requireProject(id),
      requireNode: (id) => this.requireNode(id),
      requireRuntime: (nodeId, runtimeId) => this.requireNodeRuntimeOnNode(nodeId, runtimeId),
      requireLocalFolder: (node, folderId) => this.requireNodeLocalFolder(node, folderId),
      resolveImageSelection: (selection) => this.catalogService.resolveImageSelection(selection),
      prepareModels: (node, selection) => this.modelService.prepareAssignment(node, selection),
      gitCredentials: this.gitCredentials,
    });
    this.controlPlaneTriggerService = new ControlPlaneTriggerService({
      triggers: options.database.triggerTemplates,
      database: options.database,
      listInstances: () => this.listCachedNodeInstances(),
      listAiSessions: (options) => this.listAiSessions(options),
      listMutationInstances: (options) => this.listTriggerMutationInstances(options),
      requireInstance: async (instanceId) => this.requireControlledInstance(instanceId, true) as Promise<ControlledInstance>,
      refreshInstance: async (instanceId) => this.requireControlledInstance(instanceId, true, true) as Promise<ControlledInstance>,
      instanceRequest: (instance, route, init) => this.instanceRequest(instance, route, init),
    });
    this.appAccessService = new AppAccessService({
      requireInstance: async (instanceId) => this.requireControlledInstance(instanceId, true) as Promise<ControlledInstance>,
      listAppSessions: () => this.listAppSessions(),
    });
    this.chatBridgeService = new ChatBridgeService({
      store: this.chatStore,
    });
    this.chatSessionService = new ChatSessionService({
      store: this.chatStore,
    });
    this.chatSessionRuntime = new ControlPlaneChatSessionRuntime({
      upsertChatSession: (input) => this.upsertChatSession(input),
      boardAsync: () => this.boardAsync(),
      listAiSessions: (options) => this.listAiSessions(options),
      listAppSessions: (options) => this.listAppSessions(options),
      listNodeInstances: () => this.listBootstrapNodeInstances(),
      listPendingRoutes: () => this.listPendingRoutes(),
      pendingDecisionCallbackData: (routeId, decision) => this.pendingDecisionCallbackData(routeId, decision),
      createChatActionToken: (input) => this.createChatActionToken(input),
      createAppAccessToken: (input) => this.createAppAccessToken(input),
      controlPlanePublicBaseUrl: () => this.getSettings().publicBaseUrl || process.env.TASK_HANDOFF_CONTROL_PLANE_URL || process.env.TASK_HANDOFF_PUBLIC_BASE || process.env.TASK_HANDOFF_CONTROL_PLANE_PUBLIC_URL,
      requireControlledInstance: (id, includeSecret) => this.requireControlledInstance(id, includeSecret),
      requireProject: (id) => this.requireProject(id),
      getProject: (id) => this.catalogService.getProject(id),
      listProjects: () => this.catalogService.listProjects(),
      resolveAiSessionApproval: (instanceId, sessionId, decision) => this.resolveAiSessionApproval(instanceId, sessionId, decision),
      sendAiSessionMessage: (instanceId, sessionId, message, mode, attachments) => this.sendAiSessionMessage(instanceId, sessionId, message, mode, attachments),
      interruptAiSession: (instanceId, sessionId) => this.interruptAiSession(instanceId, sessionId),
      launchAppSession: (instanceId, appId, options) => this.launchAppSession(instanceId, appId, options),
    });
  }

  private logInfo(data: Record<string, unknown>, message: string) {
    this.logger?.info?.(data, message);
  }

  private logWarn(data: Record<string, unknown>, message: string) {
    this.logger?.warn?.(data, message);
  }

  private logError(data: Record<string, unknown>, message: string) {
    this.logger?.error?.(data, message);
  }

  setNodeAgentTransport(transport: NodeAgentTransport) {
    this.nodeAgentTransportResolver.setTunnel(transport);
  }

  setCloudRelayNodeAgentTransport(transport: NodeAgentTransport) {
    this.nodeAgentTransportResolver.setCloudRelay(transport);
  }

  /** The local record for an account-bound node, matched by its opaque cloud handle. */
  findCloudRelayNode(nodeHandle: string) {
    return this.listNodes().find((node) => node.connectionPath.kind === "cloud-relay" && node.connectionPath.nodeHandle === nodeHandle);
  }

  /**
   * Cloud-relay nodes this Control Plane should reclaim after a fresh
   * Coordinator connection. The opt-out label is persisted by an explicit
   * unbind so restart recovery cannot undo that operator decision.
   */
  listCloudRelayNodesToClaim() {
    return this.listNodes().flatMap((node) => node.connectionPath.kind === "cloud-relay"
      && node.connectionEnabled !== false
      && node.labels[CLOUD_RELAY_CLAIM_DISABLED_LABEL] !== "true"
      ? [{ nodeHandle: node.connectionPath.nodeHandle }]
      : []);
  }

  isCloudRelayNodeClaimEnabled(nodeHandle: string) {
    const node = this.findCloudRelayNode(nodeHandle);
    return !node || (node.connectionEnabled !== false && node.labels[CLOUD_RELAY_CLAIM_DISABLED_LABEL] !== "true");
  }

  async setCloudRelayNodeClaimEnabled(nodeHandle: string, enabled: boolean) {
    const node = this.findCloudRelayNode(nodeHandle);
    if (!node) return false;
    const disabled = node.labels[CLOUD_RELAY_CLAIM_DISABLED_LABEL] === "true";
    if (enabled === !disabled) return true;
    const labels = { ...node.labels };
    if (enabled) delete labels[CLOUD_RELAY_CLAIM_DISABLED_LABEL];
    else labels[CLOUD_RELAY_CLAIM_DISABLED_LABEL] = "true";
    await this.nodes.put(NodeSchema.parse({ ...node, labels, updatedAt: now() }));
    return true;
  }

  /** The locally managed node already linked to an account handle, if any. */
  findNodeByCloudAccountHandle(nodeHandle: string) {
    return this.listNodes().find((node) => node.labels[CLOUD_ACCOUNT_NODE_HANDLE_LABEL] === nodeHandle);
  }

  /**
   * Records that a locally managed node was published to the cloud account.
   * This is metadata only: connectionMode, connectionPath and auth stay
   * untouched so the Control Plane keeps using its original transport.
   */
  async linkNodeToCloudAccount(id: string, nodeHandle: string) {
    const current = this.requireNode(id);
    const updated = NodeSchema.parse({
      ...current,
      labels: { ...current.labels, [CLOUD_ACCOUNT_NODE_HANDLE_LABEL]: nodeHandle },
      updatedAt: now(),
    });
    const node = await this.nodes.put(updated);
    const duplicateNodeIds = this.listNodes()
      .filter((candidate) => candidate.id !== id
        && candidate.connectionPath.kind === "cloud-relay"
        && candidate.connectionPath.nodeHandle === nodeHandle)
      .map((candidate) => candidate.id);
    return { node, duplicateNodeIds };
  }

  /**
   * Creates the local `cloud-relay` record on first claim. The node agent's
   * signed handshake identity is the record identity, so resources written by
   * the agent need no node-id projection on the Control Plane.
   */
  async ensureCloudRelayNode(input: { nodeHandle: string; nodeId: string; displayName?: string }) {
    const nodeId = input.nodeId.trim();
    const linked = this.findNodeByCloudAccountHandle(input.nodeHandle);
    if (linked) {
      if (linked.id !== nodeId) throw cloudRelayNodeIdentityMismatch(input.nodeHandle, linked.id, nodeId);
      return { nodeId: linked.id, preserveLocalConnection: true as const };
    }
    const existing = this.findCloudRelayNode(input.nodeHandle);
    if (existing) {
      if (existing.id !== nodeId) throw cloudRelayNodeIdentityMismatch(input.nodeHandle, existing.id, nodeId);
      return { nodeId: existing.id, pairing: cloudRelayPairingOf(existing) };
    }
    const sameMachine = this.nodes.get(nodeId);
    if (sameMachine) {
      const linkedHandle = sameMachine.labels[CLOUD_ACCOUNT_NODE_HANDLE_LABEL];
      if (linkedHandle && linkedHandle !== input.nodeHandle) throw cloudRelayNodeIdentityMismatch(input.nodeHandle, sameMachine.id, nodeId);
      if (sameMachine.connectionPath.kind === "cloud-relay") throw cloudRelayNodeIdentityMismatch(input.nodeHandle, sameMachine.id, nodeId);
      // The same machine is already managed over its original transport. Link
      // the cloud handle as metadata and keep that transport authoritative.
      await this.linkNodeToCloudAccount(sameMachine.id, input.nodeHandle);
      return { nodeId: sameMachine.id, preserveLocalConnection: true as const };
    }
    const timestamp = now();
    const node = NodeSchema.parse({
      id: nodeId,
      name: input.displayName || input.nodeHandle,
      connectionMode: "cloud-relay",
      connectionPath: { kind: "cloud-relay", nodeHandle: input.nodeHandle },
      connectionEnabled: true,
      auth: { mode: "paired-hmac", pairing: { status: "pending" } },
      status: "unknown",
      health: "unknown",
      capabilities: {},
      labels: {},
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    await this.nodes.put(node);
    return { nodeId: node.id };
  }

  /** Pins or rotates the pairing the node must prove on every reconnect. */
  async saveCloudRelayNodePairing(nodeId: string, pairing: { keyId: string; secret: string }) {
    const current = this.requireNode(nodeId);
    const updated = NodeSchema.parse({
      ...current,
      auth: {
        mode: "paired-hmac",
        keyId: pairing.keyId,
        secret: pairing.secret,
        pairedAt: now(),
        pairing: { status: "paired" },
      },
      updatedAt: now(),
    });
    return await this.nodes.put(updated);
  }

  /** Cancelling enrollment removes only a node that has never completed pairing. */
  async deletePendingCloudRelayNode(nodeHandle: string) {
    const node = this.findCloudRelayNode(nodeHandle);
    if (!node || cloudRelayPairingOf(node)) return false;
    return await this.deleteNode(node.id);
  }

  /** Channel connectivity projects onto the same node status the UI already renders. */
  async setCloudRelayNodeConnection(nodeId: string, connected: boolean, reason?: string) {
    const current = this.nodes.get(nodeId);
    // A channel can close after the operator removed its local node. There is
    // no state left to project in that case, and treating the stale callback
    // as an error would crash the Control Plane.
    if (!current) return undefined;
    const timestamp = now();
    const updated = NodeSchema.parse({
      ...current,
      status: connected ? "online" : "offline",
      health: connected ? "ok" : current.health === "ok" ? "unknown" : current.health,
      lastSeenAt: connected ? timestamp : current.lastSeenAt,
      ...(connected ? {} : reason ? { labels: { ...current.labels, cloudRelayLastError: reason.slice(0, 200) } } : {}),
      updatedAt: timestamp,
    });
    return await this.nodes.put(updated);
  }

  resolveNodeAgentTransport(node: Node) {
    return this.nodeAgentTransportResolver.resolve(node);
  }

  setAiSessionSnapshotProvider(provider: (options?: { refresh?: boolean }) => Promise<{ updatedAt: string; instances: Array<{ instanceId: string; streamId: string; aiSessions: AiSessionsSnapshot; revision: number; lastEventAt: string }> }>) {
    this.aiSessionSnapshotProvider = provider;
  }

  setAiSessionInstanceSnapshotProvider(provider: (instanceId: string) => AiSessionsSnapshot | undefined) {
    this.nodeAgentGateway.setAiSessionSnapshotProvider(provider);
  }

  async listAiSessions(options: { refresh?: boolean } = {}) {
    return this.aiSessionSnapshotProvider ? this.aiSessionSnapshotProvider(options) : this.bootstrapAiSessionsFromInstances();
  }

  setAppSessionSnapshotProvider(provider: (options?: { refresh?: boolean }) => Promise<{ updatedAt: string; instances: Array<{ instanceId: string; streamId: string; appSessions: AppSessionsSnapshot; revision: number; lastEventAt: string }> }>) {
    this.appSessionSnapshotProvider = provider;
  }

  async listAppSessions(options: { refresh?: boolean } = {}) {
    return this.appSessionSnapshotProvider ? this.appSessionSnapshotProvider(options) : this.bootstrapAppSessionsFromInstances();
  }

  listInstanceGitCredentialAssignments(instanceId: string) {
    return this.gitCredentials.listAssignments(instanceId);
  }

  async updateGitCredential(id: string, input: unknown) {
    const credential = await this.gitCredentials.update(id, input);
    const payload = await this.gitCredentials.payload(id, { allowDisabled: true });
    const deployedNodes = new Set<string>();
    for (const existing of this.gitCredentials.listAssignments().filter((assignment) => assignment.credentialId === id)) {
      let assignment = await this.gitCredentials.authorize(existing.instanceId, id, { allowDisabled: true });
      try {
        const instance = await this.requireControlledInstance(existing.instanceId, true) as ControlledInstance;
        const node = this.requireNode(instance.nodeId);
        const agent = node.capabilities.agent;
        const capabilities = agent && typeof agent === "object" && !Array.isArray(agent)
          ? (agent as Record<string, unknown>).capabilities
          : undefined;
        if (!supportsNodeManagedGitCredentialRegistry(capabilities) || !supportsNodeGitCredentialRuntimeBroker(capabilities) || !supportsGitCredentialProxy(instance.capabilities)) {
          throw new Error("Managed Git credential synchronization is unsupported by the target.");
        }
        if (!deployedNodes.has(node.id)) {
          await this.nodeAgentGateway.deployGitCredential(node, payload);
          deployedNodes.add(node.id);
        }
        await this.nodeAgentGateway.replaceGitCredentialAuthorizations(node, this.gitCredentials.desiredAuthorizationSet(existing.instanceId));
        assignment = await this.gitCredentials.markAssignmentStatus(existing.instanceId, id, "synced");
      } catch (error) {
        assignment = await this.gitCredentials.markAssignmentStatus(existing.instanceId, id, "deferred");
        this.logWarn({ instanceId: existing.instanceId, credentialId: id, credentialRevision: credential.revision, assignmentRevision: assignment.assignmentRevision, error: error instanceof Error ? error.message : String(error) }, "Git credential revision sync deferred");
      }
    }
    return credential;
  }

  async authorizeInstanceGitCredential(instanceId: string, credentialId: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    const node = this.requireNode(instance.nodeId);
    if (!supportsGitCredentialProxy(instance.capabilities)) {
      throw Object.assign(new Error(`Instance ${instance.id} does not support managed Git CLI credentials.`), {
        code: "GIT_CREDENTIAL_INSTANCE_UNSUPPORTED",
        statusCode: 409,
      });
    }
    const agent = node.capabilities.agent;
    const capabilities = agent && typeof agent === "object" && !Array.isArray(agent)
      ? (agent as Record<string, unknown>).capabilities
      : undefined;
    if (!supportsNodeManagedGitCredentialRegistry(capabilities) || !supportsNodeGitCredentialRuntimeBroker(capabilities)) {
      throw Object.assign(new Error(`Node ${node.id} does not support managed Git credentials.`), {
        code: "GIT_CREDENTIAL_NODE_UNSUPPORTED",
        statusCode: 409,
      });
    }
    const payload = await this.gitCredentials.payload(credentialId);
    await this.nodeAgentGateway.deployGitCredential(node, payload);
    let assignment = await this.gitCredentials.authorize(instanceId, credentialId);
    try {
      await this.nodeAgentGateway.replaceGitCredentialAuthorizations(node, this.gitCredentials.desiredAuthorizationSet(instanceId));
      assignment = await this.gitCredentials.markAssignmentStatus(instanceId, credentialId, "synced");
    } catch (error) {
      assignment = await this.gitCredentials.markAssignmentStatus(instanceId, credentialId, "deferred");
      this.logWarn({ instanceId, credentialId, error: error instanceof Error ? error.message : String(error) }, "Git credential assignment sync deferred");
    }
    return assignment;
  }

  async revokeInstanceGitCredential(instanceId: string, credentialId: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    const node = this.requireNode(instance.nodeId);
    const current = this.gitCredentials.listAssignments(instanceId).find((item) => item.credentialId === credentialId);
    if (!current) return false;
    await this.gitCredentials.markAssignmentStatus(instanceId, credentialId, "revoking");
    try {
      await this.nodeAgentGateway.replaceGitCredentialAuthorizations(node, this.gitCredentials.desiredAuthorizationSet(instanceId));
      await this.gitCredentials.revoke(instanceId, credentialId);
      const cachedInstances = await this.listCachedNodeInstances();
      const stillReferencedOnNode = this.gitCredentials.listAssignments().some((item) => {
        if (item.credentialId !== credentialId) return false;
        const assigned = cachedInstances.find((candidate) => candidate.id === item.instanceId);
        return assigned?.nodeId === node.id;
      });
      if (!stillReferencedOnNode) await this.nodeAgentGateway.removeGitCredential(node, credentialId).catch(() => undefined);
      return true;
    } catch (error) {
      this.logWarn({ instanceId, credentialId, error: error instanceof Error ? error.message : String(error) }, "Git credential revocation deferred");
      return false;
    }
  }

  async init() {
    this.runPersistenceMaintenance();
    this.projects.init();
    this.images.init();
    await this.nodeStore.init();
    await this.pairingRevokeStore.init();
    await this.modelService.init();
    await this.chatStore.init();
    await this.gitCredentials.init();
    await this.desktopTurn.init();
    await this.browserPolicy.init();
    this.proxyPrivateStore.init();
    this.proxyPrivateStore.gcNodeCredentials((credential) => {
      const node = this.nodes.get(credential.nodeId);
      return node?.connectionMode === "control-plane-proxy"
        && node.connectionPath.kind === "control-plane-proxy"
        && node.connectionPath.proxyBindingId === credential.proxyBindingId
        && node.connectionPath.targetNodeId === credential.targetNodeId;
    });
    this.settings.init();
    const normalizedSettings = this.settings.put(this.settings.get());
    this.diagnosticLogsState = normalizedSettings.diagnosticLogs;
    this.migrateLegacyImageCatalog();
    this.seedDefaults();
    this.refreshCachedNodeInstances();
    const nodes = this.listNodes().map((node) => this.projectNodeConnection(node));
    void this.nodeAgentGateway.refreshFleetRuntimes(nodes).catch((error) => {
      this.logWarn({ error: errorMessage(error) }, "control plane runtime directory warmup failed");
    });
    void this.nodeAgentGateway.refreshFleetModels(nodes).catch((error) => {
      this.logWarn({ error: errorMessage(error) }, "control plane model directory warmup failed");
    });
  }

  runPersistenceMaintenance() {
    try {
      return this.persistenceMaintenance.run();
    } catch (error) {
      this.logWarn({ error: error instanceof Error ? error.message : String(error) }, "control-plane persistence maintenance failed");
      return [];
    }
  }

  private migrateLegacyImageCatalog() {
    const legacyIds = Object.keys(LEGACY_MARKET_IMAGE_IDS);
    const legacyFiles = [] as Array<{ id: string; filePath: string; record: unknown }>;
    for (const legacyId of legacyIds) {
      const filePath = this.images.filePath(legacyId);
      if (!fs.existsSync(filePath)) continue;
      try {
        legacyFiles.push({ id: legacyId, filePath, record: JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown });
      } catch (error) {
        this.writeMarketMigrationState("failed", { code: "LEGACY_IMAGE_BACKUP_READ_FAILED", legacyId, error: errorMessage(error) });
        this.logWarn({ legacyId, error: errorMessage(error) }, "legacy embedded image migration was not applied");
        return;
      }
    }
    if (!legacyFiles.length) return;

    const projectFiles = fs.readdirSync(this.paths.projectsDir)
      .filter((name) => name.endsWith(".json"))
      .sort()
      .map((name) => path.join(this.paths.projectsDir, name));
    const projects = [] as Array<{ filePath: string; raw: unknown; migrated: Project }>;
    for (const filePath of projectFiles) {
      try {
        const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
        const migrated = ProjectSchema.parse(sanitizeStoredProject(raw));
        projects.push({ filePath, raw, migrated });
      } catch (error) {
        this.writeMarketMigrationState("failed", { code: "PROJECT_REFERENCE_VALIDATION_FAILED", filePath, error: errorMessage(error) });
        this.logWarn({ filePath, error: errorMessage(error) }, "legacy embedded image migration was not applied");
        return;
      }
    }

    const unresolved = projects.find(({ migrated }) => {
      const selectedId = migrated.defaultImageSelection?.imageId;
      return selectedId ? legacyIds.includes(selectedId) : false;
    });
    if (unresolved) {
      this.writeMarketMigrationState("failed", { code: "PROJECT_REFERENCE_MIGRATION_INCOMPLETE", filePath: unresolved.filePath });
      return;
    }

    fs.mkdirSync(this.paths.marketDir, { recursive: true });
    writeFileAtomic.sync(this.paths.marketMigrationBackupPath, `${JSON.stringify({
      version: CONTROL_PLANE_PROTOCOL_VERSION,
      createdAt: now(),
      images: legacyFiles.map(({ id, record }) => ({ id, record })),
      projects: projects.map(({ filePath, raw }) => ({ file: path.basename(filePath), record: raw })),
    }, null, 2)}\n`, { encoding: "utf8" });

    for (const { migrated } of projects) this.projects.put(migrated);
    for (const { id } of legacyFiles) {
      this.images.delete(id);
      this.logWarn({ legacyId: id, marketId: LEGACY_MARKET_IMAGE_IDS[id] }, "embedded image profile migrated to Market");
    }
    this.writeMarketMigrationState("complete", {
      code: "LEGACY_IMAGE_MIGRATION_COMPLETE",
      migratedImageIds: legacyFiles.map(({ id }) => id),
      backupPath: this.paths.marketMigrationBackupPath,
    });
  }

  private writeMarketMigrationState(status: "complete" | "failed", details: Record<string, unknown>) {
    fs.mkdirSync(this.paths.marketDir, { recursive: true });
    writeFileAtomic.sync(this.paths.marketStatePath, `${JSON.stringify({ status, updatedAt: now(), ...details }, null, 2)}\n`, { encoding: "utf8" });
  }

  getSettings() {
    return this.catalogService.getSettings();
  }

  diagnosticLogsEnabled() {
    return this.diagnosticLogsState;
  }

  updateSettings(input: unknown) {
    const settings = this.catalogService.updateSettings(input);
    this.diagnosticLogsState = settings.diagnosticLogs;
    return settings;
  }

  seedDefaults() {
    return this.catalogService.seedDefaults();
  }

  listProjects() {
    return this.catalogService.listProjects();
  }

  private defaultNodeId() {
    return this.nodes.list().find(isControlPlaneLocalNode)?.id || this.nodes.list()[0]?.id;
  }

  async syncLocalNodeConnection() {
    const node = await this.nodeConnectionManager.syncLocal();
    this.nodeConnectionRuntime?.observedReachable(node);
    return this.projectNodeConnection(node);
  }

  async recoverPendingPairingRevokes() {
    await this.nodeConnectionManager.recoverPendingPairingRevokes();
    await this.reconcileGitCredentialAssignments();
  }

  private async reconcileGitCredentialAssignments() {
    const assignments = this.gitCredentials.listAssignments().filter((assignment) => assignment.status !== "synced");
    for (const assignment of assignments) {
      try {
        const instance = await this.requireControlledInstance(assignment.instanceId, true) as ControlledInstance;
        const node = this.requireNode(instance.nodeId);
        if (assignment.status === "revoking") {
          await this.nodeAgentGateway.replaceGitCredentialAuthorizations(node, this.gitCredentials.desiredAuthorizationSet(assignment.instanceId));
          await this.gitCredentials.revoke(assignment.instanceId, assignment.credentialId);
          continue;
        }
        const payload = await this.gitCredentials.payload(assignment.credentialId, { allowDisabled: true });
        await this.nodeAgentGateway.deployGitCredential(node, payload);
        await this.nodeAgentGateway.replaceGitCredentialAuthorizations(node, this.gitCredentials.desiredAuthorizationSet(assignment.instanceId));
        await this.gitCredentials.markAssignmentStatus(assignment.instanceId, assignment.credentialId, "synced");
      } catch (error) {
        this.logWarn({ instanceId: assignment.instanceId, credentialId: assignment.credentialId, assignmentRevision: assignment.assignmentRevision, error: error instanceof Error ? error.message : String(error) }, "Git credential assignment convergence deferred");
      }
    }
  }

  listModels() {
    return this.modelService.list();
  }

  listFederatedModels(signal?: AbortSignal, progressive = false) {
    return this.modelService.listFederated(signal, progressive);
  }

  createModel(input: unknown) {
    return this.modelService.create(input);
  }

  copyModel(id: string, input: unknown) {
    return this.modelService.copy(id, input);
  }

  updateModel(id: string, input: unknown) {
    return this.modelService.update(id, input);
  }

  syncModel(id: string) {
    return this.modelService.sync(id);
  }

  mergeModel(id: string, input: unknown) {
    return this.modelService.merge(id, input);
  }

  deleteModel(id: string) {
    return this.modelService.delete(id);
  }

  reorderModels(ids: string[]) {
    return this.modelService.reorder(ids);
  }

  createNodeModel(nodeId: string, input: unknown) {
    return this.modelService.createOnNode(nodeId, input);
  }

  updateNodeModel(nodeId: string, modelId: string, input: unknown) {
    return this.modelService.updateOnNode(nodeId, modelId, input);
  }

  deleteNodeModel(nodeId: string, modelId: string) {
    return this.modelService.deleteOnNode(nodeId, modelId);
  }

  discoverModels(input: unknown) {
    return this.modelService.discover(input);
  }

  testModel(input: unknown) {
    return this.modelService.test(input);
  }

  discoverNodeModels(nodeId: string, input: unknown) {
    return this.modelService.discoverOnNode(nodeId, input);
  }

  testNodeModel(nodeId: string, input: unknown) {
    return this.modelService.testOnNode(nodeId, input);
  }

  createProject(input: unknown) {
    return this.catalogService.createProject(input);
  }

  updateProject(id: string, input: unknown) {
    return this.catalogService.updateProject(id, input);
  }

  deleteProject(id: string) {
    return this.catalogService.deleteProject(id);
  }

  listImages() {
    return this.catalogService.listImages();
  }

  getMarketCatalog() {
    return this.catalogService.getMarketCatalog();
  }

  async refreshMarketCatalog() {
    if (this.marketCatalogRemote) {
      const result = await this.marketCatalogService.refresh(this.marketCatalogRemote);
      if (!result.accepted) {
        this.logWarn(
          { error: result.error instanceof Error ? result.error.message : String(result.error) },
          "market catalog refresh failed; keeping the previous snapshot",
        );
      }
      return this.getMarketCatalog();
    }
    await this.marketCatalogService.refresh(new EmbeddedMarketCatalogProvider());
    return this.getMarketCatalog();
  }

  listImageOptions() {
    return this.catalogService.listImageOptions();
  }

  createImage(input: unknown) {
    return this.catalogService.createImage(input);
  }

  async listNodeDockerImages(nodeId: string) {
    const node = this.requireNode(nodeId);
    return this.nodeAgentGateway.listDockerImages(node);
  }

  async listNodeImageAvailability(nodeId: string) {
    const node = this.requireNode(nodeId);
    const agent = node.capabilities.agent && typeof node.capabilities.agent === "object"
      ? node.capabilities.agent as Record<string, unknown>
      : {};
    const platform = {
      os: typeof agent.platform === "string" ? agent.platform : undefined,
      architecture: typeof agent.arch === "string" ? (agent.arch === "x64" ? "amd64" : agent.arch) : undefined,
    };
    const images = this.catalogService.listImageOptions(platform);
    try {
      const localImages = await this.nodeAgentGateway.listDockerImages(node);
      return images.map((image) => {
        const localImage = localImages.find((local) => local.reference === image.reference
          || (image.digest ? local.repoDigests.some((digest) => digest.endsWith(`@${image.digest}`)) : false)
          || local.repoDigests.includes(image.reference));
        return NodeImageAvailabilitySchema.parse({
          image,
          status: localImage ? "available" : "pull-required",
          localImage,
          localSizeBytes: localImage?.sizeBytes,
          downloadSizeBytes: localImage ? undefined : image.downloadSizeBytes,
          unpackedSizeBytes: localImage ? undefined : image.unpackedSizeBytes,
        });
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return images.map((image) => NodeImageAvailabilitySchema.parse({ image, status: "unknown", error: message }));
    }
  }

  async listNodeLocalFolders(nodeId: string, signal?: AbortSignal) {
    const node = this.requireNode(nodeId);
    return this.nodeAgentGateway.listLocalFolders(node, { signal });
  }

  async listNodeFolderTree(nodeId: string, input: { path?: string; depth?: number } = {}) {
    const node = this.requireNode(nodeId);
    return this.nodeAgentGateway.listFolderTree(node, input);
  }

  async listNodeFolderPage(nodeId: string, input: NodeFolderPageQuery): Promise<NodeFolderPage> {
    const node = this.requireNode(nodeId);
    if (supportsNodeFolderPages(nodeAgentCapabilitiesFromPublicNode(node.capabilities))) {
      return this.nodeAgentGateway.listFolderPage(node, input);
    }
    // Compatibility for v0.0.79: the bounded tree cannot report truncation or search later pages.
    const [root] = await this.nodeAgentGateway.listFolderTree(node, { path: input.path, depth: 1 });
    if (!root) throw Object.assign(new Error("Directory not found"), { statusCode: 404, code: "NODE_FOLDER_PATH_NOT_FOUND" });
    const search = input.search?.toLowerCase();
    return {
      path: root.path,
      entries: root.children.filter(({ name }) => !search || name.toLowerCase().includes(search)).map(({ name, path }) => ({ name, path })),
      limited: true,
    };
  }

  async listNodeFolderPlaces(nodeId: string) {
    const node = this.requireNode(nodeId);
    const agentCapabilities = nodeAgentCapabilitiesFromPublicNode(node.capabilities);
    if (!supportsNodeFolderPlaces(agentCapabilities)) {
      // Compatibility for v0.0.21: missing capability means the node-agent exposes roots only.
      const roots = await this.nodeAgentGateway.listFolderTree(node, { depth: 0 });
      return roots.map((entry) => NodeFolderPlaceSchema.parse({ kind: "root", name: entry.name, path: entry.path }));
    }
    try {
      return await this.nodeAgentGateway.listFolderPlaces(node);
    } catch (error) {
      const statusCode = error && typeof error === "object" ? (error as { statusCode?: unknown }).statusCode : undefined;
      if (statusCode !== 404) throw error;
      // Compatibility for v0.0.21: tolerate stale capability projections during rolling upgrades.
      const roots = await this.nodeAgentGateway.listFolderTree(node, { depth: 0 });
      return roots.map((entry) => NodeFolderPlaceSchema.parse({ kind: "root", name: entry.name, path: entry.path }));
    }
  }

  async createNodeLocalFolder(nodeId: string, input: unknown) {
    const node = this.requireNode(nodeId);
    return this.nodeAgentGateway.createLocalFolder(node, input);
  }

  async updateNodeLocalFolder(nodeId: string, folderId: string, input: unknown) {
    const node = this.requireNode(nodeId);
    const agentCapabilities = nodeAgentCapabilityDocument(node);
    if (!supportsNodeLocalFolderNameUpdate(agentCapabilities)) {
      // Compatibility for v0.0.21: older node-agents do not expose local-folder display-name updates.
      const error = new Error(`Node ${node.id} does not support local folder name updates.`);
      throw Object.assign(error, { statusCode: 409, code: "NODE_LOCAL_FOLDER_NAME_UPDATE_UNSUPPORTED" });
    }
    return this.nodeAgentGateway.updateLocalFolder(node, folderId, input);
  }

  async deleteNodeLocalFolder(nodeId: string, folderId: string) {
    const node = this.requireNode(nodeId);
    return this.nodeAgentGateway.deleteLocalFolder(node, folderId);
  }

  async checkNode(id: string) {
    const node = this.requireNode(id);
    try {
      const { node: updated, agent } = await this.probeNodeCapabilities(node);
      return {
        id: updated.id,
        status: "online",
        checkedAt: now(),
        agent,
      };
    } catch (error) {
      const updated = NodeSchema.parse({
        ...node,
        status: "offline",
        health: "failed",
        updatedAt: now(),
      });
      this.observeNode(updated);
      this.nodeConnectionRuntime?.observedFailure(updated, errorMessage(error));
      return {
        id: node.id,
        status: "offline",
        checkedAt: now(),
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** Probe a node's health document and persist the authoritative capabilities. */
  private async probeNodeCapabilities(node: Node) {
    const data = await this.nodeAgentGateway.health(node);
    const record = data && typeof data === "object" ? data as Record<string, unknown> : {};
    const agentNodeId = typeof record.nodeId === "string" && record.nodeId.trim() ? record.nodeId.trim() : node.id;
    if (node.connectionPath.kind === "cloud-relay" && agentNodeId !== node.id) {
      throw Object.assign(new Error(`Node agent ${node.id} reported a different identity (${agentNodeId}).`), {
        statusCode: 502,
        code: "NODE_AGENT_ID_MISMATCH",
      });
    }
    const identityNodeId = agentNodeId;
    const updated = NodeSchema.parse({
      ...node,
      id: identityNodeId,
      status: "online",
      health: "ok",
      capabilities: typeof data === "object" && data ? { ...node.capabilities, agent: publicNodeAgentCapabilities(data) } : node.capabilities,
      lastSeenAt: now(),
      updatedAt: now(),
    });
    if (identityNodeId !== node.id) {
      await this.nodes.delete(node.id);
    }
    this.observeNode(updated);
    this.nodeConnectionRuntime?.observedReachable(updated);
    this.nodeCapabilityCheckedAt.set(updated.id, Date.now());
    return { node: updated, agent: data };
  }

  /**
   * Revalidate a node's cached capability document before writes that branch
   * on it. Refresh happens when the document is missing, when the cache entry
   * expired, or when the caller forces it for an explicit operation; failures
   * fall back to the cached node so callers can still attempt the write.
   */
  async ensureNodeCapabilities(node: Node, options: { force?: boolean } = {}): Promise<Node> {
    if (this.nodeCapabilityDocumentIsFresh(node, options.force === true)) return node;
    const pending = this.nodeCapabilityRefreshes.get(node.id);
    if (pending) return pending;
    const refresh = this.probeNodeCapabilities(node)
      .then(({ node: updated }) => updated)
      .catch(() => node)
      .finally(() => {
        this.nodeCapabilityRefreshes.delete(node.id);
      });
    this.nodeCapabilityRefreshes.set(node.id, refresh);
    return refresh;
  }

  /**
   * Refresh a node's capability document from its own /health response.
   * Presence fields (status/health/lastSeenAt) belong to each connection
   * channel, so this probe only replaces capabilities.agent; proxied nodes in
   * particular keep the presence delivered by the proxy state stream. Returns
   * undefined when the cached document is still fresh or the response carries
   * no capability document.
   */
  async refreshNodeCapabilityDocument(id: string): Promise<Node | undefined> {
    const node = this.requireNode(id);
    if (this.nodeCapabilityDocumentIsFresh(node, false)) return undefined;
    const data = await this.nodeAgentGateway.health(node);
    const agent = publicNodeAgentCapabilities(data);
    if (!agent) return undefined;
    const current = this.requireNode(id);
    const updated = NodeSchema.parse({
      ...current,
      capabilities: { ...current.capabilities, agent },
    });
    this.nodeCapabilityCheckedAt.set(id, Date.now());
    return this.observeNode(updated);
  }

  /** Capability-gated reads: refresh when stale, fall back to the cache on probe failure. */
  private async nodeWithFreshCapabilityDocument(id: string): Promise<Node> {
    const node = this.requireNode(id);
    if (this.nodeCapabilityDocumentIsFresh(node, false)) return node;
    try {
      return (await this.refreshNodeCapabilityDocument(id)) ?? node;
    } catch {
      return node;
    }
  }

  private nodeCapabilityDocumentIsFresh(node: Node, force: boolean) {
    const checkedAt = this.nodeCapabilityCheckedAt.get(node.id) || 0;
    return nodeAgentCapabilityDocument(node) !== undefined
      && !force
      && Date.now() - checkedAt < NODE_CAPABILITY_REFRESH_TTL_MS;
  }

  async checkNodeUpdate(id: string, input: UpdateCheckRequest) {
    return this.nodeAgentGateway.checkUpdate(this.requireNode(id), input);
  }

  async observeNodeUpdateRelease(id: string, channel: UpdateCheckRequest["channel"]) {
    const node = await this.nodeWithFreshCapabilityDocument(id);
    return supportsNodeUpdateObservation(nodeAgentCapabilityDocument(node))
      ? this.nodeAgentGateway.observeUpdateRelease(node, { channel })
      : null;
  }

  async readNodeUpdateObservation(id: string, channel: UpdateCheckRequest["channel"]) {
    const node = this.requireNode(id);
    return supportsNodeUpdateObservation(nodeAgentCapabilityDocument(node))
      ? this.nodeAgentGateway.readUpdateObservation(node, channel)
      : null;
  }

  nodeUpdateObservationSupported(id: string) {
    const node = this.nodes.get(id);
    return Boolean(node && supportsNodeUpdateObservation(nodeAgentCapabilityDocument(node)));
  }

  async applyNodeUpdate(id: string, input: ApplyUpdateRequest) {
    return this.nodeAgentGateway.applyUpdate(this.requireNode(id), input);
  }

  async listNodeUpdateJobs(id: string) {
    return this.nodeAgentGateway.listUpdateJobs(this.requireNode(id));
  }

  async getLocalNodeExternalListener(id: string) {
    return this.nodeAgentGateway.getExternalListener(this.requireLocalListenerNode(id));
  }

  async updateLocalNodeExternalListener(id: string, input: unknown) {
    return this.nodeAgentGateway.updateExternalListener(this.requireLocalListenerNode(id), input);
  }

  /**
   * Node relay settings use the standard node management channel for every
   * node, unlike the external listener which is bound to the local IPC node.
   * Both routes revalidate the capability document first: a proxied node's
   * cached document can be empty after the control plane restarts, and the
   * switch must follow the node agent's own /health instead of a stale relay
   * projection.
   */
  async getNodeModelRelay(id: string) {
    const node = await this.nodeWithFreshCapabilityDocument(id);
    return this.nodeAgentGateway.getModelRelay(node);
  }

  async notificationPage(nodeId: string, instanceId: string, query: NodeNotificationQuery) {
    return this.nodeAgentGateway.notificationPage(await this.nodeWithFreshCapabilityDocument(nodeId), instanceId, query);
  }

  async notificationDevice(authority: import("../notifications/devices.ts").Authority, device: import("@task-handoff/protocol/node-notifications").NotificationDeviceRequest["device"]) {
    if (!this.notificationDevices) throw Object.assign(new Error("Push unavailable"), { statusCode: 503 });
    return this.notificationDevices.handle(authority, device);
  }

  async getNodeNotificationPolicy(id: string) {
    return this.nodeAgentGateway.getNotificationPolicy(await this.nodeWithFreshCapabilityDocument(id));
  }

  async updateNodeNotificationPolicy(id: string, input: NotificationPolicyMutation) {
    return this.nodeAgentGateway.updateNotificationPolicy(await this.nodeWithFreshCapabilityDocument(id), input);
  }

  async updateNodeModelRelay(id: string, input: unknown) {
    const node = await this.nodeWithFreshCapabilityDocument(id);
    return this.nodeAgentGateway.updateModelRelay(node, input);
  }

  async createNodePairingInvite(id: string, input: unknown = {}) {
    const node = this.requireNode(id);
    return this.nodeAgentGateway.createPairingInvite(node, input);
  }

  private requireLocalListenerNode(id: string) {
    const node = this.requireNode(id);
    if (!isControlPlaneBuiltinNode(node) || !isControlPlaneLocalNode(node)) {
      const error = new Error("Node agent TCP listener settings are available only for the built-in local node.");
      Object.assign(error, { statusCode: 403, code: "LOCAL_NODE_LISTENER_ONLY" });
      throw error;
    }
    return node;
  }

  createNodeJoinInvite(input: unknown = {}) {
    return this.nodeJoinService.createInvite(input);
  }

  getNodeJoinInviteStatus(id: string) {
    return this.nodeJoinService.status(id);
  }

  completeNodeJoin(input: unknown) {
    return this.nodeJoinService.complete(input);
  }

  async connectNodeToControlPlane(id: string, input: unknown) {
    const node = this.requireNode(id);
    const parsedInput = CreateNodeControlPlaneConnectionInputSchema.parse(input);
    return this.nodeAgentGateway.createControlPlaneConnection(node, parsedInput);
  }

  async bindNodeCloudRelay(id: string, input: unknown) {
    const node = this.requireNode(id);
    return this.nodeAgentGateway.bindNodeCloudRelay(node, input);
  }

  async getNodeCloudRelayStatus(id: string, includeAccount = false) {
    const node = this.requireNode(id);
    return this.nodeAgentGateway.cloudRelayStatus(node, includeAccount);
  }

  async listNodeControlPlanePairings(id: string) {
    const node = this.requireNode(id);
    return this.nodeAgentGateway.listControlPlanePairings(node);
  }

  async listNodeControlPlaneTrust(id: string) {
    const node = this.requireNode(id);
    return this.nodeAgentGateway.listControlPlaneTrust(node);
  }

  async decideNodeControlPlaneTrust(id: string, requestId: string, input: unknown) {
    const node = this.requireNode(id);
    return this.nodeAgentGateway.decideControlPlaneTrust(node, requestId, input);
  }

  async revokeNodeControlPlaneTrust(id: string, pinId: string, input: unknown) {
    const node = this.requireNode(id);
    return this.nodeAgentGateway.revokeControlPlaneTrust(node, pinId, input);
  }

  async retryNodeControlPlaneTrust(id: string, requestId: string, input: unknown = {}) {
    const node = this.requireNode(id);
    return this.nodeAgentGateway.retryControlPlaneTrust(node, requestId, input);
  }

  async deleteNodeControlPlanePairing(id: string, keyId: string) {
    const node = this.requireNode(id);
    return this.nodeAgentGateway.deleteControlPlanePairing(node, keyId);
  }

  async listNodeControlPlaneConnections(id: string) {
    const node = this.requireNode(id);
    return this.nodeAgentGateway.listControlPlaneConnections(node);
  }

  async deleteNodeControlPlaneConnection(id: string, connectionId: string) {
    const node = this.requireNode(id);
    return this.nodeAgentGateway.deleteControlPlaneConnection(node, connectionId);
  }

  updateImage(id: string, input: unknown) {
    return this.catalogService.updateImage(id, input);
  }

  async deleteImage(id: string) {
    this.catalogService.requireImage(id);
    const project = this.listProjects().find((item) => item.defaultImageSelection?.imageId === id);
    if (project) throw Object.assign(new Error(`Image ${id} is the default for project ${project.name}.`), { statusCode: 409, code: "IMAGE_IN_USE" });
    const directory = this.readCachedNodeInstances();
    // A node with no reachable snapshot reports `error`. Preserve the legacy
    // delete behavior for that explicit offline state; transitional and stale
    // snapshots still block a destructive decision until they converge.
    const incomplete = directory.nodeStates.filter((state) => (
      state.phase === "uninitialized" || state.phase === "loading" || state.phase === "stale"
    ));
    if (incomplete.length) {
      this.refreshCachedNodeInstances();
      const error = new Error("The instance directory is still loading; retry after every node has reported its instance snapshot.");
      throw Object.assign(error, {
        statusCode: 503,
        code: "INSTANCE_DIRECTORY_LOADING",
        nodeIds: incomplete.map((state) => state.nodeId),
      });
    }
    const instances = directory.items;
    const instance = instances.find((item) => item.imageSelection?.imageId === id);
    if (instance) throw Object.assign(new Error(`Image ${id} is used by instance ${instance.name}.`), { statusCode: 409, code: "IMAGE_IN_USE" });
    return this.catalogService.deleteImage(id);
  }

  listNodes() {
    return this.nodes.list();
  }

  localNode() {
    return this.nodes.list().find(isControlPlaneLocalNode);
  }

  listPublicNodes() {
    return this.listNodes().map((node) => publicNode(this.projectNodeConnection(node)));
  }

  projectNodeConnection(node: Node) {
    return this.nodeConnectionRuntime?.project(node) || node;
  }

  createNode(input: unknown) {
    return this.nodeConnectionManager.create(input);
  }

  listPendingProxyClaims() {
    return this.proxyLifecycle.listPendingClaims();
  }

  claimProxyNode(input: unknown) {
    return this.proxyLifecycle.claimNode(input);
  }

  resumeProxyClaim(claimId: string) {
    return this.proxyLifecycle.resumeClaim(claimId);
  }

  cancelProxyClaim(claimId: string, force = false) {
    return this.proxyLifecycle.cancelClaim(claimId, force);
  }

  applyProxyTargetSnapshot(nodeId: string, snapshot: ProxyTargetSnapshot) {
    return this.proxyLifecycle.applyTargetSnapshot(nodeId, snapshot);
  }

  applyProxyTargetEvent(nodeId: string, event: ProxyTargetEvent) {
    return this.proxyLifecycle.applyTargetEvent(nodeId, event);
  }

  markProxyUnavailable(nodeId: string, error: ControlPlaneProxyError) {
    return this.proxyLifecycle.markUnavailable(nodeId, error);
  }

  markProxyBindingRevoked(nodeId: string, error: ControlPlaneProxyError) {
    return this.proxyLifecycle.markBindingRevoked(nodeId, error);
  }

  async updateNode(id: string, input: unknown) {
    const parsedInput: UpdateNodeInput = UpdateNodeInputSchema.parse(input);
    const current = this.requireNode(id);
    this.proxyLifecycle.assertIdentityPatch(current, parsedInput);
    const updated = NodeSchema.parse({
      ...current,
      ...parsedInput,
      id,
      createdAt: current.createdAt,
      updatedAt: now(),
    });
    return this.nodes.put(updated);
  }

  async deleteNode(id: string) {
    this.requireDeletableNode(id);
    this.nodeAgentGateway.forgetNode(id);
    const deleted = await this.nodes.delete(id);
    if (deleted) await this.modelService.deletePendingNodeEditsForNode(id);
    return deleted;
  }

  private requireDeletableNode(id: string) {
    const current = this.requireNode(id);
    if (isControlPlaneBuiltinNode(current)) {
      const error = new Error("The built-in local node connection cannot be deleted.");
      Object.assign(error, { statusCode: 400, code: "LOCAL_NODE_CANNOT_BE_DELETED" });
      throw error;
    }
    return current;
  }

  private observeNode(node: Node) {
    if (this.nodes.observe) return this.nodes.observe(node);
    const stored = this.nodes.put(node);
    if (stored instanceof Promise) throw new Error("Asynchronous Node storage must implement an in-memory observation boundary.");
    return stored;
  }

  dispose() {
    if (this.marketCatalogRefreshTimer) clearInterval(this.marketCatalogRefreshTimer);
    this.marketCatalogRefreshTimer = undefined;
    this.thMiniAppBridgeSessions.clear();
    this.thMiniAppFrontendRuntimeSessions.clear();
    this.nodeAgentGateway.dispose();
  }

  async deleteNodeWithProxyLifecycle(id: string, force = false, beforeLocalDelete?: (node: Node) => void | Promise<void>) {
    // Preflight everything that can reject the delete before the caller releases
    // cloud-side state. The proxy lifecycle invokes the hook only after its own
    // potentially failing remote revocation has completed.
    const current = this.requireDeletableNode(id);
    return this.proxyLifecycle.deleteNode(current, force, beforeLocalDelete);
  }

  async listNodeRuntimes(nodeId?: string, signal?: AbortSignal) {
    const nodes = nodeId ? [this.requireNode(nodeId)] : this.listNodes();
    if (nodeId) {
      return this.nodeAgentGateway.listRuntimes(nodes[0], { signal });
    }
    const result = await this.nodeAgentGateway.listFleetRuntimes(nodes, { signal });
    return result.items;
  }

  async listNodeRuntimesWithDiagnostics(signal?: AbortSignal, progressive = false) {
    const nodes = this.listNodes().map((node) => this.projectNodeConnection(node));
    if (!progressive) return this.nodeAgentGateway.listFleetRuntimes(nodes, { signal });
    void this.nodeAgentGateway.refreshFleetRuntimes(nodes).catch((error) => {
      this.logWarn({ error: errorMessage(error) }, "control plane runtime directory refresh failed");
    });
    return this.nodeAgentGateway.readFleetRuntimes(nodes);
  }

  async createNodeRuntime(nodeId: string, input: unknown) {
    const node = this.requireNode(nodeId);
    return this.nodeAgentGateway.createRuntime(node, input);
  }

  async updateNodeRuntime(nodeId: string, runtimeId: string, input: unknown) {
    const node = this.requireNode(nodeId);
    return this.nodeAgentGateway.updateRuntime(node, runtimeId, input);
  }

  async deleteNodeRuntime(nodeId: string, runtimeId: string) {
    const node = this.requireNode(nodeId);
    return this.nodeAgentGateway.deleteRuntime(node, runtimeId);
  }

  async checkNodeRuntime(nodeId: string, runtimeId: string) {
    const node = this.requireNode(nodeId);
    return this.nodeAgentGateway.checkRuntime(node, runtimeId);
  }

  async listControlledInstances() {
    // Compatibility for v0.0.21: this legacy endpoint promises one complete
    // fleet snapshot. Current Web and mobile clients use the progressive board.
    return (await this.listControlledInstancesWithDiagnostics()).items;
  }

  async listControlledInstancesForAiSessionSearch() {
    return (await this.listNodeInstancesWithDiagnostics()).items;
  }

  async listControlledInstancesWithDiagnostics() {
    // Compatibility for v0.0.21: retain the complete legacy fleet snapshot.
    const result = await this.listNodeInstancesWithDiagnostics();
    const nodes = new Map(this.listNodes().map((node) => [node.id, node]));
    return {
      items: result.items.map((instance) => publicInstanceWithAccess(instance, nodes.get(instance.nodeId))),
      nodeErrors: result.nodeErrors,
      nodeStates: result.nodeStates,
    };
  }

  cachedControlledInstanceAccess() {
    const nodes = new Map(this.listNodes().map((node) => [node.id, node]));
    const now = Date.now();
    return this.readCachedNodeInstances().items.map((instance) => {
      const connectionStatus = projectInstanceConnectionStatus({
        current: instance.connectionStatus,
        nodeConnectionEnabled: nodes.get(instance.nodeId)?.connectionEnabled,
        liveness: instanceLivenessAt(instance.lastHeartbeatAt, now),
      });
      return {
        id: instance.id,
        nodeId: instance.nodeId,
        online: connectionStatus === "online" && hasInstanceProxyEndpoint(instance),
      };
    });
  }

  async instanceResourceMetrics(instanceId: string) {
    const instance = await this.requireNodeInstance(instanceId);
    await this.assertInstanceRuntimeOperation(instance, 'metrics');
    return this.nodeAgentGateway.instanceResourceMetrics(this.requireNode(instance.nodeId), instance.id);
  }

  async thMiniAppSnapshot(instanceId: string) {
    return ThMiniAppSnapshotSchema.parse(await this.thMiniAppRequest(instanceId, ""));
  }

  async thMiniAppCatalogSnapshot() {
    this.requireThMiniAppsEnabled();
    return this.thMiniAppStoreCatalog.snapshot();
  }

  async addThMiniAppCatalogSource(input: ThMiniAppCatalogSourceCreateInput): Promise<ThMiniAppCatalogMutationResult> {
    this.requireThMiniAppsEnabled();
    return this.thMiniAppStoreCatalog.addSource(ThMiniAppCatalogSourceCreateInputSchema.parse(input));
  }

  async updateThMiniAppCatalogSource(id: string, input: ThMiniAppCatalogSourceUpdateInput): Promise<ThMiniAppCatalogMutationResult> {
    this.requireThMiniAppsEnabled();
    const parsed = ThMiniAppCatalogSourceUpdateInputSchema.parse(input);
    return this.thMiniAppStoreCatalog.updateSourceEnabled(id, parsed.enabled);
  }

  async refreshThMiniAppCatalogSource(id: string): Promise<ThMiniAppCatalogMutationResult> {
    this.requireThMiniAppsEnabled();
    return this.thMiniAppStoreCatalog.refreshSource(id);
  }

  async removeThMiniAppCatalogSource(id: string): Promise<ThMiniAppCatalogMutationResult> {
    this.requireThMiniAppsEnabled();
    return this.thMiniAppStoreCatalog.removeSource(id);
  }

  async installThMiniAppFromStore(instanceId: string, input: ThMiniAppStoreInstallInput): Promise<ThMiniAppStoreInstallResult> {
    this.requireThMiniAppsEnabled();
    const parsed = ThMiniAppStoreInstallInputSchema.parse({ ...input, instanceId });
    const instance = await this.requireControlledInstance(parsed.instanceId, true) as ControlledInstance;
    const node = this.requireNode(instance.nodeId);
    if (!supportsControlledInstanceThMiniApps(instance.capabilities)) {
      throw Object.assign(new Error("This controlled instance does not support TH Apps."), {
        statusCode: 409,
        code: "TH_MINI_APP_STORE_CAPABILITY_UNAVAILABLE",
      });
    }
    if (!supportsNodeThMiniAppStoreInstall(nodeAgentCapabilityDocument(node))) {
      throw Object.assign(new Error("The target node does not support TH App Store installation."), {
        statusCode: 409,
        code: "TH_MINI_APP_STORE_CAPABILITY_UNAVAILABLE",
      });
    }
    const entry = await this.thMiniAppStoreCatalog.resolveEntry(parsed.miniAppId);
    const command = ThMiniAppStoreInstallCommandSchema.parse({
      requestId: parsed.clientRequestId,
      entry,
      ...(parsed.expectedRevision !== undefined ? { expectedRevision: parsed.expectedRevision } : {}),
      overwriteLocalChanges: parsed.overwriteLocalChanges,
    } satisfies ThMiniAppStoreInstallCommand);
    const result = await this.thMiniAppRequest(parsed.instanceId, "/store/install", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(command),
    });
    return ThMiniAppStoreInstallResultSchema.parse(result);
  }

  async thMiniAppEvents(instanceId: string, after = 0, limit?: number) {
    const query = new URLSearchParams({ after: String(after) });
    if (limit !== undefined) query.set("limit", String(limit));
    return ThMiniAppEventsPageSchema.parse(await this.thMiniAppRequest(instanceId, `/events?${query}`));
  }

  async thMiniAppSettings(instanceId: string) {
    return ThMiniAppSettingsSchema.parse(await this.thMiniAppRequest(instanceId, "/settings"));
  }

  async thMiniAppAgentToolCatalog(instanceId: string, appId: string) {
    return ThMiniAppAgentToolCatalogSchema.parse(await this.thMiniAppRequest(
      instanceId,
      `/${encodeURIComponent(appId)}/agent-tools`,
    ));
  }

  async thMiniAppWidgetEligibility(instanceId: string) {
    return ThMiniAppWidgetEligibilitySchema.parse(await this.thMiniAppRequest(instanceId, "/widgets"));
  }

  async thMiniAppSessionWidget(instanceId: string, sessionId: string) {
    return ThMiniAppSessionWidgetSnapshotSchema.parse(await this.instanceNodeAgentRequest(
      instanceId,
      `/ai-sessions/${encodeURIComponent(sessionId)}/th-mini-app-widget`,
    ));
  }

  async dismissThMiniAppSessionWidget(instanceId: string, sessionId: string, input: ThMiniAppSessionWidgetDismissInput) {
    return ThMiniAppSessionWidgetChangeSchema.parse(await this.instanceNodeAgentRequest(instanceId, `/ai-sessions/${encodeURIComponent(sessionId)}/th-mini-app-widget`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(ThMiniAppSessionWidgetDismissInputSchema.parse(input)),
    }));
  }

  async thMiniAppAgentInvocations(instanceId: string, sessionId: string) {
    return ThMiniAppAgentInvocationListSchema.parse(await this.instanceNodeAgentRequest(
      instanceId,
      `/ai-sessions/${encodeURIComponent(sessionId)}/th-mini-app-widget/invocations`,
    ));
  }

  async claimThMiniAppAgentInvocation(instanceId: string, sessionId: string, input: ThMiniAppAgentInvocationClaimInput) {
    return ThMiniAppAgentInvocationClaimSchema.parse(await this.instanceNodeAgentRequest(
      instanceId,
      `/ai-sessions/${encodeURIComponent(sessionId)}/th-mini-app-widget/invocations/claim`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(ThMiniAppAgentInvocationClaimInputSchema.parse({ ...input, sessionId })),
      },
    ));
  }

  async completeThMiniAppAgentInvocation(instanceId: string, sessionId: string, input: ThMiniAppAgentInvocationResultInput) {
    return ThMiniAppAgentInvocationResultAcceptedSchema.parse(await this.instanceNodeAgentRequest(
      instanceId,
      `/ai-sessions/${encodeURIComponent(sessionId)}/th-mini-app-widget/invocations/result`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(ThMiniAppAgentInvocationResultInputSchema.parse(input)),
      },
    ));
  }

  async updateThMiniAppSettings(instanceId: string, input: ThMiniAppSettingsUpdateInput) {
    return ThMiniAppSettingsSchema.parse(await this.thMiniAppRequest(instanceId, "/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(ThMiniAppSettingsUpdateInputSchema.parse(input)),
    }));
  }

  async createThMiniApp(instanceId: string, input: ThMiniAppCreateInput) {
    return ThMiniAppRecordSchema.parse(await this.thMiniAppRequest(instanceId, "", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(ThMiniAppCreateInputSchema.parse(input)),
    }));
  }

  async updateThMiniApp(instanceId: string, appId: string, input: ThMiniAppUpdateInput) {
    return ThMiniAppRecordSchema.parse(await this.thMiniAppRequest(instanceId, `/${encodeURIComponent(appId)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(ThMiniAppUpdateInputSchema.parse(input)),
    }));
  }

  async changeThMiniAppLifecycle(instanceId: string, appId: string, input: unknown) {
    return ThMiniAppRecordSchema.parse(await this.thMiniAppRequest(instanceId, `/${encodeURIComponent(appId)}/lifecycle`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(ThMiniAppLifecycleInputSchema.parse(input)),
    }));
  }

  async clearTemporaryThMiniApps(instanceId: string) {
    return z.object({ removed: z.number().int().nonnegative() }).parse(
      await this.thMiniAppRequest(instanceId, "/clear-temporary", { method: "POST" }),
    );
  }

  async archiveThMiniApp(instanceId: string, appId: string) {
    return ThMiniAppRecordSchema.parse(await this.thMiniAppRequest(instanceId, `/${encodeURIComponent(appId)}/archive`, { method: "POST" }));
  }

  async restoreThMiniApp(instanceId: string, appId: string) {
    return ThMiniAppRecordSchema.parse(await this.thMiniAppRequest(instanceId, `/${encodeURIComponent(appId)}/restore`, { method: "POST" }));
  }

  async deleteThMiniApp(instanceId: string, appId: string) {
    return z.object({ deleted: z.boolean() }).parse(
      await this.thMiniAppRequest(instanceId, `/${encodeURIComponent(appId)}`, { method: "DELETE" }),
    );
  }

  async claimThMiniAppDebug(
    instanceId: string,
    appId: string,
    requestRef: string,
    input: unknown,
    actorRef: string,
  ) {
    const body = ThMiniAppDebugClaimInputSchema.parse({ ...(input as Record<string, unknown>), requestRef });
    return ThMiniAppDebugClaimResultSchema.parse(await this.thMiniAppRequest(
      instanceId,
      `/${encodeURIComponent(appId)}/debug/requests/${encodeURIComponent(requestRef)}/claim`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-task-handoff-debug-actor-ref": actorRef,
          [TH_MINI_APP_DEBUG_CONTROL_PLANE_HEADER]: this.proxyPrivateStore.controlPlaneId(),
        },
        body: JSON.stringify({ hostRef: body.hostRef }),
      },
    ));
  }

  async createThMiniAppDebugRequest(
    instanceId: string,
    appId: string,
    input: unknown,
    actorRef: string,
  ) {
    const body = ThMiniAppDebugHostRequestInputSchema.parse(input);
    return ThMiniAppDebugRequestSchema.parse(await this.thMiniAppRequest(
      instanceId,
      `/${encodeURIComponent(appId)}/debug/requests`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-task-handoff-debug-actor-ref": actorRef,
        },
        body: JSON.stringify(body),
      },
    ));
  }

  async thMiniAppDebugRequests(instanceId: string) {
    return ThMiniAppDebugRequestSnapshotSchema.parse(
      await this.thMiniAppRequest(instanceId, "/debug/requests", {
        headers: { [TH_MINI_APP_DEBUG_CONTROL_PLANE_HEADER]: this.proxyPrivateStore.controlPlaneId() },
      }),
    );
  }

  async denyThMiniAppDebug(instanceId: string, appId: string, requestRef: string) {
    return ThMiniAppDebugDenyResultSchema.parse(await this.thMiniAppRequest(
      instanceId,
      `/${encodeURIComponent(appId)}/debug/requests/${encodeURIComponent(requestRef)}/deny`,
      {
        method: "POST",
        headers: { [TH_MINI_APP_DEBUG_CONTROL_PLANE_HEADER]: this.proxyPrivateStore.controlPlaneId() },
      },
    ));
  }

  async activateThMiniAppDebug(
    instanceId: string,
    appId: string,
    requestRef: string,
    input: unknown,
    actorRef: string,
    publicOrigin: string,
  ) {
    const body = ThMiniAppDebugSessionActivateInputSchema.parse({ ...(input as Record<string, unknown>), requestRef });
    return ThMiniAppDebugSessionReadySchema.parse(await this.thMiniAppRequest(
      instanceId,
      `/${encodeURIComponent(appId)}/debug/requests/${encodeURIComponent(requestRef)}/activate`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-task-handoff-debug-actor-ref": actorRef,
          "x-task-handoff-debug-public-origin": publicOrigin,
          [TH_MINI_APP_DEBUG_CONTROL_PLANE_HEADER]: this.proxyPrivateStore.controlPlaneId(),
        },
        body: JSON.stringify({
          debugSessionRef: body.debugSessionRef,
          targetRef: body.targetRef,
          viewId: body.viewId,
          bridgeSessionId: body.bridgeSessionId,
          openingLeaseId: body.openingLeaseId,
        }),
      },
    ));
  }

  async closeThMiniAppDebugSession(
    instanceId: string,
    appId: string,
    debugSessionRef: string,
    actorRef: string,
  ) {
    return z.object({ closed: z.boolean() }).parse(await this.thMiniAppRequest(
      instanceId,
      `/${encodeURIComponent(appId)}/debug/sessions/${encodeURIComponent(debugSessionRef)}`,
      {
        method: "DELETE",
        headers: {
          "x-task-handoff-debug-actor-ref": actorRef,
          [TH_MINI_APP_DEBUG_CONTROL_PLANE_HEADER]: this.proxyPrivateStore.controlPlaneId(),
        },
      },
    ));
  }

  async acquireThMiniAppOpening(instanceId: string, appId: string, input: ThMiniAppOpenInput) {
    return ThMiniAppOpeningLeaseSchema.parse(await this.thMiniAppRequest(instanceId, `/${encodeURIComponent(appId)}/openings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(ThMiniAppOpenInputSchema.parse(input)),
    }));
  }

  async renewThMiniAppOpening(instanceId: string, appId: string, leaseId: string) {
    return ThMiniAppOpeningLeaseSchema.parse(await this.thMiniAppRequest(
      instanceId,
      `/${encodeURIComponent(appId)}/openings/${encodeURIComponent(leaseId)}/renew`,
      { method: "POST" },
    ));
  }

  async releaseThMiniAppOpening(instanceId: string, appId: string, leaseId: string) {
    this.releaseThMiniAppFrontendRuntimeSessions(leaseId);
    return z.object({ released: z.boolean() }).parse(await this.thMiniAppRequest(
      instanceId,
      `/${encodeURIComponent(appId)}/openings/${encodeURIComponent(leaseId)}`,
      { method: "DELETE" },
    ));
  }

  async createThMiniAppFrontendRuntimeSession(lease: ThMiniAppOpeningLease) {
    const delivery = await this.thMiniAppFrontendDelivery(lease.instanceId, lease.appId);
    if (delivery.ref.digest !== lease.frontendDigest) {
      throw Object.assign(new Error("The frontend package changed while the TH App was opening."), {
        statusCode: 409,
        code: "TH_MINI_APP_REVISION_CONFLICT",
      });
    }
    this.releaseThMiniAppFrontendRuntimeSessions(lease.leaseId);
    const token = crypto.randomBytes(32).toString("base64url");
    this.thMiniAppFrontendRuntimeSessions.set(token, {
      instanceId: lease.instanceId,
      appId: lease.appId,
      leaseId: lease.leaseId,
      revision: lease.revision,
      frontendDigest: lease.frontendDigest,
      entryPath: delivery.entry,
      hasBackend: lease.app.hasBackend,
      appName: lease.app.name,
      entryDocumentAuthorized: false,
      bridgeTransport: "message-port",
      expiresAtMs: Date.parse(lease.expiresAt),
    });
  }

  async authorizeThMiniAppEntryDocument(
    instanceId: string,
    appId: string,
    leaseId: string,
    actorRef: string,
    input: ThMiniAppEntryDocumentInput,
  ) {
    this.requireThMiniAppsEnabled();
    const parsed = ThMiniAppEntryDocumentInputSchema.parse(input);
    const { token, session } = this.requireThMiniAppFrontendRuntimeSessionForLease(instanceId, appId, leaseId);
    const debugTransport = parsed.bridgeTransport === "electron-debug";
    if (session.hasBackend || parsed.bridgeSessionId || parsed.handshakeNonce || debugTransport) {
      if (!parsed.bridgeSessionId || !parsed.handshakeNonce) {
        throw Object.assign(new Error("This TH App requires a Bridge session before its entry document can be authorized."), {
          statusCode: 409,
          code: "TH_MINI_APP_BRIDGE_SESSION_REQUIRED",
        });
      }
      const bridge = this.requireThMiniAppBridgeSessionRecord(instanceId, appId, parsed.bridgeSessionId, actorRef);
      if (bridge.session.revision !== session.revision || bridge.binding.frontendDigest !== session.frontendDigest) {
        throw Object.assign(new Error("The TH App Bridge session does not match the opening revision."), {
          statusCode: 409,
          code: "TH_MINI_APP_BRIDGE_SESSION_CONFLICT",
        });
      }
      session.bridge = { session: bridge.session, handshakeNonce: parsed.handshakeNonce };
      session.bridgeTransport = parsed.bridgeTransport || "message-port";
    }
    session.entryDocumentAuthorized = true;
    return {
      entryDocumentUrl: `/api/th-mini-app-runtime/${token}/${session.entryPath.split("/").map(encodeURIComponent).join("/")}`,
      expiresAt: new Date(session.expiresAtMs).toISOString(),
    };
  }

  renewThMiniAppFrontendRuntimeSessions(leaseId: string, expiresAt: string) {
    const expiresAtMs = Date.parse(expiresAt);
    for (const session of this.thMiniAppFrontendRuntimeSessions.values()) {
      if (session.leaseId === leaseId) session.expiresAtMs = expiresAtMs;
    }
  }

  async thMiniAppFrontendRuntimeFile(token: string, filePath: string) {
    const session = this.requireThMiniAppFrontendRuntimeSession(token);
    const entryDocument = filePath === session.entryPath;
    if (entryDocument && !session.entryDocumentAuthorized) {
      throw Object.assign(new Error("The TH App entry document has not been authorized for this opening."), {
        statusCode: 403,
        code: "TH_MINI_APP_ENTRY_DOCUMENT_NOT_AUTHORIZED",
      });
    }
    const file = await this.thMiniAppFrontendFile(session.instanceId, session.appId, filePath, {
      revision: session.revision,
      digest: session.frontendDigest,
    });
    return {
      ...file,
      ...(entryDocument ? {
        entryDocument: {
          ...(session.bridge ? {
            backend: session.bridge.session.backend,
            capabilities: session.bridge.session.bridge,
            handshakeNonce: session.bridge.handshakeNonce,
          } : {}),
          app: { id: session.appId, name: session.appName, revision: session.revision },
          agentTools: session.bridge?.session.frontendTools,
          bridgeTransport: session.bridgeTransport,
        },
      } : {}),
    };
  }

  private releaseThMiniAppFrontendRuntimeSessions(leaseId: string) {
    for (const [token, session] of this.thMiniAppFrontendRuntimeSessions) {
      if (session.leaseId === leaseId) this.thMiniAppFrontendRuntimeSessions.delete(token);
    }
  }

  private requireThMiniAppFrontendRuntimeSession(token: string) {
    this.pruneThMiniAppFrontendRuntimeSessions();
    const session = this.thMiniAppFrontendRuntimeSessions.get(token);
    if (!session) {
      throw Object.assign(new Error("TH App frontend runtime session was not found."), {
        statusCode: 404,
        code: "TH_MINI_APP_RUNTIME_SESSION_NOT_FOUND",
      });
    }
    return session;
  }

  private requireThMiniAppFrontendRuntimeSessionForLease(instanceId: string, appId: string, leaseId: string) {
    this.pruneThMiniAppFrontendRuntimeSessions();
    for (const [token, session] of this.thMiniAppFrontendRuntimeSessions) {
      if (session.instanceId === instanceId && session.appId === appId && session.leaseId === leaseId) return { token, session };
    }
    throw Object.assign(new Error("TH App frontend runtime session was not found."), {
      statusCode: 404,
      code: "TH_MINI_APP_RUNTIME_SESSION_NOT_FOUND",
    });
  }

  private pruneThMiniAppFrontendRuntimeSessions() {
    const now = Date.now();
    for (const [token, session] of this.thMiniAppFrontendRuntimeSessions) {
      if (session.expiresAtMs <= now) this.thMiniAppFrontendRuntimeSessions.delete(token);
    }
  }

  async thMiniAppFrontendDelivery(instanceId: string, appId: string) {
    return ThMiniAppFrontendDeliverySchema.parse(await this.thMiniAppRequest(
      instanceId,
      `/${encodeURIComponent(appId)}/frontend`,
    ));
  }

  async thMiniAppFrontendFile(instanceId: string, appId: string, filePath: string, expected: ThMiniAppFrontendFileExpectation) {
    this.requireThMiniAppsEnabled();
    let safePath: string;
    try {
      safePath = assertSafeThMiniAppRelativePath(filePath);
    } catch (error) {
      throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), {
        statusCode: 400,
        code: "TH_MINI_APP_PATH_INVALID",
      });
    }
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    const node = this.requireNode(instance.nodeId);
    const encodedPath = safePath.split("/").map(encodeURIComponent).join("/");
    const query = new URLSearchParams({ revision: String(expected.revision), digest: expected.digest });
    const response = await this.nodeAgentTransportResolver.resolve(node).request(
      node,
      thMiniAppNodeAgentRoute(
        instanceId,
        `/${encodeURIComponent(appId)}/frontend/files/${encodedPath}?${query}`,
      ),
    );
    if (!response.ok) {
      const payload = await response.json().catch(() => ({})) as { error?: { code?: string; message?: string; details?: Record<string, unknown> } };
      throw Object.assign(new Error(payload.error?.message || `Node agent request failed with HTTP ${response.status}.`), {
        statusCode: response.status,
        code: payload.error?.code || "NODE_AGENT_REQUEST_FAILED",
        ...(payload.error?.details ? { details: payload.error.details } : {}),
      });
    }
    return {
      bytes: Buffer.from(await response.arrayBuffer()),
      contentType: response.headers.get("content-type") || "application/octet-stream",
      digest: response.headers.get("x-th-mini-app-file-digest") || undefined,
    };
  }

  async createThMiniAppBridgeSession(instanceId: string, appId: string, actorRef: string, input: ThMiniAppBridgeSessionCreateInput) {
    const parsed = ThMiniAppBridgeSessionCreateInputSchema.parse(input);
    const sessionId = createId("th_mini_app_bridge");
    const created = ThMiniAppBridgeSessionCreatedSchema.parse(await this.thMiniAppRequest(
      instanceId,
      `/${encodeURIComponent(appId)}/bridge/sessions`,
      jsonRequestInit("POST", {
        sessionId,
        actorRef,
        viewId: parsed.viewId,
        expectedRevision: parsed.expectedRevision,
        frontendDigest: parsed.frontendDigest,
      }),
    ));
    const session = created.session;
    if (session.id !== sessionId || session.appId !== appId || session.viewId !== parsed.viewId
      || session.revision !== parsed.expectedRevision || session.frontendDigest !== parsed.frontendDigest) {
      throw Object.assign(new Error("The node agent returned a Bridge session that does not match the request."), {
        statusCode: 502,
        code: "TH_MINI_APP_BRIDGE_RESPONSE_MISMATCH",
      });
    }
    const binding = ThMiniAppBridgeBindingSchema.parse(created.binding);
    this.thMiniAppBridgeSessions.set(session.id, {
      instanceId,
      session,
      binding,
      expiresAtMs: Date.parse(session.expiresAt),
    });
    return session;
  }

  async invokeThMiniAppBridge(
    instanceId: string,
    appId: string,
    sessionId: string,
    actorRef: string,
    input: ThMiniAppBridgeInvokeInput,
  ): Promise<ThMiniAppBridgeInvokeResult> {
    const binding = this.requireThMiniAppBridgeSession(instanceId, appId, sessionId, actorRef);
    return ThMiniAppBridgeInvokeResultSchema.parse(await this.thMiniAppBridgeRequest(
      instanceId,
      appId,
      sessionId,
      "backend/invoke",
      { binding, input },
    ));
  }

  async cancelThMiniAppBridge(
    instanceId: string,
    appId: string,
    sessionId: string,
    actorRef: string,
    input: ThMiniAppBridgeCancelInput,
  ): Promise<ThMiniAppBridgeCancelResult> {
    const binding = this.requireThMiniAppBridgeSession(instanceId, appId, sessionId, actorRef);
    return ThMiniAppBridgeCancelResultSchema.parse(await this.thMiniAppBridgeRequest(
      instanceId,
      appId,
      sessionId,
      "backend/cancel",
      { binding, input },
    ));
  }

  async catalogThMiniAppBridge(
    instanceId: string,
    appId: string,
    sessionId: string,
    actorRef: string,
  ): Promise<ThMiniAppBridgeCatalogResult> {
    const binding = this.requireThMiniAppBridgeSession(instanceId, appId, sessionId, actorRef);
    return ThMiniAppBridgeCatalogResultSchema.parse(await this.thMiniAppBridgeRequest(
      instanceId,
      appId,
      sessionId,
      "backend/catalog",
      { binding },
    ));
  }

  async closeThMiniAppBridgeSession(instanceId: string, appId: string, sessionId: string, actorRef: string) {
    const binding = this.requireThMiniAppBridgeSession(instanceId, appId, sessionId, actorRef);
    const result = ThMiniAppBridgeCloseResultSchema.parse(await this.thMiniAppBridgeRequest(
      instanceId,
      appId,
      sessionId,
      "",
      { binding },
      "DELETE",
    ));
    this.thMiniAppBridgeSessions.delete(sessionId);
    for (const runtime of this.thMiniAppFrontendRuntimeSessions.values()) {
      if (runtime.bridge?.session.id !== sessionId) continue;
      runtime.bridge = undefined;
      runtime.entryDocumentAuthorized = false;
    }
    return result;
  }

  async nodeOwnsInstance(nodeId: string, instanceId: string) {
    const node = this.requireNode(nodeId);
    const snapshot = this.nodeAgentGateway.readFleetInstances([node]);
    const cached = snapshot.items.some((instance) => instance.id === instanceId && instance.nodeId === nodeId);
    if (cached) return true;
    if (snapshot.nodeStates[0]?.phase === "ready") return false;
    const instances = await this.nodeAgentGateway.listInstances(node);
    return instances.some((instance) => instance.id === instanceId && instance.nodeId === nodeId);
  }

  private async thMiniAppRequest(instanceId: string, suffix: string, init: RequestInit = {}) {
    this.requireThMiniAppsEnabled();
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    const node = this.requireNode(instance.nodeId);
    return this.nodeAgentGateway.request(
      node,
      thMiniAppNodeAgentRoute(instanceId, suffix),
      init,
    );
  }

  private async instanceNodeAgentRequest(instanceId: string, suffix: string, init: RequestInit = {}) {
    this.requireThMiniAppsEnabled();
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    const node = this.requireNode(instance.nodeId);
    return this.nodeAgentGateway.request(node, `/instances/${encodeURIComponent(instanceId)}${suffix}`, init);
  }

  private requireThMiniAppsEnabled() {
    if (process.env.TASK_HANDOFF_TH_MINI_APPS_ENABLED !== "1") {
      throw Object.assign(new Error("TH Apps are disabled for this TaskHandoff deployment."), {
        statusCode: 403,
        code: "feature_disabled",
      });
    }
  }

  private async thMiniAppBridgeRequest(
    instanceId: string,
    appId: string,
    sessionId: string,
    suffix: string,
    body: unknown,
    method = "POST",
  ) {
    const base = `/${encodeURIComponent(appId)}/bridge/sessions/${encodeURIComponent(sessionId)}`;
    return this.thMiniAppRequest(instanceId, suffix ? `${base}/${suffix}` : base, jsonRequestInit(method, body));
  }

  private requireThMiniAppBridgeSession(instanceId: string, appId: string, sessionId: string, actorRef: string) {
    return this.requireThMiniAppBridgeSessionRecord(instanceId, appId, sessionId, actorRef).binding;
  }

  private requireThMiniAppBridgeSessionRecord(instanceId: string, appId: string, sessionId: string, actorRef: string) {
    this.pruneThMiniAppBridgeSessions();
    const stored = this.thMiniAppBridgeSessions.get(sessionId);
    if (!stored || stored.instanceId !== instanceId || stored.binding.appId !== appId) {
      throw Object.assign(new Error("TH App Bridge session was not found."), {
        statusCode: 404,
        code: "TH_MINI_APP_BRIDGE_SESSION_NOT_FOUND",
      });
    }
    if (stored.binding.actorRef !== actorRef) {
      throw Object.assign(new Error("TH App Bridge session belongs to another operator."), {
        statusCode: 403,
        code: "TH_MINI_APP_BRIDGE_SESSION_FORBIDDEN",
      });
    }
    return stored;
  }

  private pruneThMiniAppBridgeSessions() {
    const now = Date.now();
    for (const [id, session] of this.thMiniAppBridgeSessions) {
      if (session.expiresAtMs <= now) this.thMiniAppBridgeSessions.delete(id);
    }
  }

  /**
   * Resolves the node that owns an instance from the cached fleet snapshots. A Session
   * snapshot recovered by an aggregator has no tunnel behind it, so its event scope is
   * rebuilt from here instead of being derived from the payload alone.
   */
  nodeIdForInstance(instanceId: string) {
    return this.nodeAgentGateway.instanceFromSnapshot(this.nodes.list(), instanceId)?.nodeId;
  }

  observedInstanceForUpdates(nodeId: string, instanceId: string) {
    const node = this.nodes.get(nodeId);
    return node ? this.nodeAgentGateway.instanceFromSnapshot([node], instanceId) : undefined;
  }

  observedInstancesForUpdates(nodeId: string) {
    const node = this.nodes.get(nodeId);
    return node ? this.nodeAgentGateway.readFleetInstances([node]).items : [];
  }

  async applyInstanceLifecycle(nodeId: string, lifecycle: InstanceLifecycleSnapshot) {
    const node = this.requireNode(nodeId);
    const initial = this.nodeAgentGateway.applyInstanceLifecycle(node, lifecycle);
    // An ignored observation is older than the gateway snapshot, so reporting it as
    // handled would fan a stale payload out to every subscriber.
    if (initial === "applied") return true;
    if (initial === "ignored") return false;

    await this.nodeAgentGateway.refreshFleetInstances([node], {}, true);
    const instance = this.nodeAgentGateway.instanceFromSnapshot([node], lifecycle.instanceId);
    if (!instance || instance.nodeId !== nodeId) return false;
    return this.nodeAgentGateway.applyInstanceLifecycle(node, lifecycle) === "applied";
  }

  async applyInstanceAppInventory(nodeId: string, inventory: InstanceAppInventorySnapshot) {
    const node = this.requireNode(nodeId);
    const initial = this.nodeAgentGateway.applyInstanceAppInventory(node, inventory);
    if (initial === "applied") return true;
    if (initial === "ignored") return false;

    await this.nodeAgentGateway.refreshFleetInstances([node], {}, true);
    const instance = this.nodeAgentGateway.instanceFromSnapshot([node], inventory.instanceId);
    if (!instance || instance.nodeId !== nodeId) return false;
    return this.nodeAgentGateway.applyInstanceAppInventory(node, inventory) === "applied";
  }

  async applyInstanceLifecycleHeartbeat(nodeId: string, heartbeat: InstanceLifecycleHeartbeat) {
    const node = this.requireNode(nodeId);
    const initial = this.nodeAgentGateway.applyInstanceLifecycleHeartbeat(node, heartbeat);
    if (initial === "applied") return true;
    if (initial === "ignored") return false;

    await this.nodeAgentGateway.refreshFleetInstances([node], {}, true);
    const instance = this.nodeAgentGateway.instanceFromSnapshot([node], heartbeat.instanceId);
    if (!instance || instance.nodeId !== nodeId) return false;
    return this.nodeAgentGateway.applyInstanceLifecycleHeartbeat(node, heartbeat) === "applied";
  }

  createControlledInstance(input: unknown) {
    rejectHiddenFileAccessScope(input);
    return this.controlledInstanceCreator.create(input);
  }

  resolveControlledInstanceTargetNodeId(input: unknown) {
    return this.controlledInstanceCreator.targetNodeId(input);
  }

  async updateControlledInstance(id: string, input: unknown) {
    const parsedInput: UpdateInstanceInput = UpdateInstanceInputSchema.parse(input);
    rejectHiddenFileAccessScope(parsedInput);
    const current = await this.requireNodeInstance(id);
    const node = this.requireNode(current.nodeId);
    if (parsedInput.primaryFolderId !== undefined && (current.runtime.kind !== "local"
      || !supportsNodeLocalInstancePrimaryFolder(nodeAgentCapabilityDocument(node)))) {
      throw Object.assign(new Error("This instance does not support choosing a primary folder."), {
        statusCode: 409, code: "INSTANCE_PRIMARY_FOLDER_UNSUPPORTED",
      });
    }
    if (parsedInput.config?.aiSessionHistoryLimit !== undefined) {
      requireAiSessionHistoryLimitSupport(node, current);
    }
    if (parsedInput.config?.aiSessionAttachmentRetentionDays !== undefined) {
      requireAiSessionAttachmentRetentionSupport(node, current);
    }
    if (parsedInput.config?.aiSessionMaxFileAttachmentBytes !== undefined) {
      requireAiSessionFileAttachmentLimitSupport(node, current);
    }
    if (parsedInput.config?.codexSettings !== undefined) {
      requireCodexManagedSettingsSupport(node, current);
    }
    if (BuiltInAgentToolSettingsPatchSchema.keyof().options.some((field) => parsedInput.config?.[field] !== undefined)
      && !supportsNodeBuiltInAgentToolSettings(nodeAgentCapabilityDocument(node))) {
      throw Object.assign(new Error("This node does not support built-in agent tool settings."), {
        statusCode: 409, code: "BUILT_IN_AGENT_TOOL_SETTINGS_UNSUPPORTED",
      });
    }
    if (parsedInput.config?.openCodeBriefToolUpdates !== undefined && !supportsNodeOpenCodeBriefToolUpdates(nodeAgentCapabilityDocument(node))) {
      throw Object.assign(new Error("This node does not support OpenCode tool updates."), {
        statusCode: 409, code: "OPENCODE_BRIEF_TOOL_UPDATES_UNSUPPORTED",
      });
    }
    if (parsedInput.config?.aiSessionNextInputSuggestionEnabled !== undefined) {
      requireAiSessionNextInputSuggestionSupport(node, current);
    }
    if (parsedInput.config?.aiSessionNextInputSuggestionReasoningEffort !== undefined) {
      requireAiSessionNextInputSuggestionReasoningEffortSupport(node, current);
    }
    if (parsedInput.config?.aiSessionNextInputSuggestionModelSelection !== undefined) {
      requireAiSessionNextInputSuggestionModelSelectionSupport(node, current);
    }
    const { modelSelection, ...instancePatch } = parsedInput;
    let instance = Object.keys(instancePatch).length
      ? await this.nodeAgentGateway.updateInstance(node, id, instancePatch)
      : current;
    if (modelSelection) {
      const preparedModels = await this.modelService.prepareAssignment(node, modelSelection, current);
      instance = (await this.nodeAgentGateway.assignInstanceModels(node, id, preparedModels)).instance;
    }
    return publicInstanceWithAccess(instance, node);
  }

  async deleteControlledInstance(id: string, input: unknown) {
    const parsedInput = InstanceDeleteInputSchema.parse(input);
    const current = await this.requireNodeInstance(id);
    await this.assertInstanceRuntimeOperation(current, 'delete');
    const node = this.requireNode(current.nodeId);
    const result = await this.nodeAgentGateway.deleteInstance(node, id, parsedInput);
    if (result.completed) {
      this.configSyncPreferences.delete(id);
      await this.gitCredentials.revokeInstance(id);
      try {
        await this.controlPlaneTriggerService.deleteInstanceTriggerCatalog(id);
      } catch (error) {
        this.logWarn({ instanceId: id, error }, "failed to clear the instance trigger catalog after deletion");
      }
    }
    return result;
  }

  private storageNode(nodeId: string) {
    const node = this.requireNode(nodeId);
    if (!supportsNodeRetainedStorage(nodeAgentCapabilityDocument(node))) {
      throw Object.assign(new Error('This node does not support retained storage.'), { statusCode: 409, code: 'CAPABILITY_UNAVAILABLE' });
    }
    return node;
  }

  listRetainedStorage(nodeId: string) {
    return this.nodeAgentGateway.listRetainedStorage(this.storageNode(nodeId));
  }

  manageRetainedStorage(nodeId: string, storageId: string, action: 'restore' | 'cleanup') {
    return this.nodeAgentGateway.manageRetainedStorage(this.storageNode(nodeId), storageId, action);
  }

  listEnvironmentTemplates(nodeId: string) {
    return this.nodeAgentGateway.listEnvironmentTemplates(this.requireNode(nodeId));
  }

  getEnvironmentTemplate(nodeId: string, templateId: string) {
    return this.nodeAgentGateway.getEnvironmentTemplate(this.requireNode(nodeId), templateId);
  }

  async createEnvironmentTemplate(instanceId: string, input: unknown) {
    const instance = await this.requireNodeInstance(instanceId);
    return this.nodeAgentGateway.createEnvironmentTemplate(this.requireNode(instance.nodeId), instanceId, input);
  }

  deleteEnvironmentTemplate(nodeId: string, templateId: string) {
    return this.nodeAgentGateway.deleteEnvironmentTemplate(this.requireNode(nodeId), templateId);
  }

  private async pendingGitInitialization(instance: ControlledInstance) {
    if (instance.runtime.kind === 'kubernetes' && instance.workspace.gitProvisioning?.phase === 'ready') {
      await this.gitCredentials.forgetOperationProvisioning(instance.id);
      return undefined;
    }
    return this.gitCredentials.operationProvisioning(instance.id);
  }

  async startControlledInstance(id: string) {
    const current = await this.requireNodeInstance(id);
    await this.assertInstanceRuntimeOperation(current, 'start');
    const node = this.requireNode(current.nodeId);
    await this.modelService.ensureInstanceAssignment(current);
    const gitWorkspaceProvisioning = await this.pendingGitInitialization(current);
    const result = await this.nodeAgentGateway.startInstance(node, id, gitWorkspaceProvisioning ? { gitWorkspaceProvisioning } : {});
    if (gitWorkspaceProvisioning && result.gitWorkspaceProvisioningOperationId === gitWorkspaceProvisioning.operationId) {
      await this.gitCredentials.forgetOperationProvisioning(id);
    }
    return publicInstanceWithAccess(result.instance, node);
  }

  async stopControlledInstance(id: string) {
    const current = await this.requireNodeInstance(id);
    await this.assertInstanceRuntimeOperation(current, 'stop');
    const node = this.requireNode(current.nodeId);
    const instance = await this.nodeAgentGateway.stopInstance(node, id);
    return publicInstanceWithAccess(instance, node);
  }

  async restartControlledInstance(id: string) {
    const current = await this.requireNodeInstance(id);
    await this.assertInstanceRuntimeOperation(current, 'restart');
    const node = this.requireNode(current.nodeId);
    await this.modelService.ensureInstanceAssignment(current);
    const gitWorkspaceProvisioning = await this.pendingGitInitialization(current);
    const result = await this.nodeAgentGateway.restartInstance(node, id, gitWorkspaceProvisioning ? { gitWorkspaceProvisioning } : {});
    if (gitWorkspaceProvisioning && result.gitWorkspaceProvisioningOperationId === gitWorkspaceProvisioning.operationId) {
      await this.gitCredentials.forgetOperationProvisioning(id);
    }
    return publicInstanceWithAccess(result.instance, node);
  }

  async retryControlledInstanceImageProvisioning(id: string) {
    const current = await this.requireNodeInstance(id);
    const node = this.requireNode(current.nodeId);
    const instance = await this.nodeAgentGateway.retryInstanceImageProvisioning(node, id);
    return publicInstanceWithAccess(instance, node);
  }

  async retryControlledInstanceGitProvisioning(id: string) {
    const current = await this.requireNodeInstance(id);
    const node = this.requireNode(current.nodeId);
    const instance = await this.nodeAgentGateway.retryInstanceGitProvisioning(node, id);
    return publicInstanceWithAccess(instance, node);
  }

  async boardAsync() {
    // Chat commands must not mistake a cold progressive cache for an
    // authoritative empty directory. This joins the shared first refresh;
    // subsequent calls return immediately while the snapshot is fresh.
    await this.listBootstrapNodeInstances();
    return (await this.boardWithDiagnostics(undefined, true)).items;
  }

  async boardWithDiagnostics(signal?: AbortSignal, progressive = false) {
    const [runtimeResult, instanceResult] = await Promise.all([
      this.listNodeRuntimesWithDiagnostics(signal, progressive),
      this.listNodeInstancesWithDiagnostics(signal, progressive),
    ]);
    return this.instanceBoardReader.read({
      projects: this.listProjects(),
      images: this.listImageOptions(),
      nodes: this.nodes.list().map((node) => this.projectNodeConnection(node)),
      runtimes: runtimeResult.items,
      instances: instanceResult.items,
      nodeErrors: [...runtimeResult.nodeErrors, ...instanceResult.nodeErrors],
      nodeStates: [...runtimeResult.nodeStates, ...instanceResult.nodeStates],
    });
  }

  async bootstrapAiSessionsFromInstances() {
    const instances = await this.listBootstrapNodeInstancesWithAiSessions();
    const states = await Promise.all(
      instances.map(async (instance) => {
        if (!controlledInstanceAcceptsTraffic(instance) || !isInstanceProxyOnline(instance)) {
          return { streamId: `bootstrap:${instance.id}:ai.sessions`, revision: 0, lastEventAt: instance.aiSessions.updatedAt, snapshot: instance.aiSessions };
        }
        try {
          return parseResponse(AiSessionsStateSchema, await this.instanceRequest(instance, "/ai-sessions/state?hierarchy=subagents&nextInputSuggestion=1&resourceMentions=1&instanceMentions=1&sideChats=1&builtinProviders=openai"));
        } catch (error) {
          this.logWarn(
            { instanceId: instance.id, error: errorMessage(error), errorCode: "AI_SESSION_LIVE_REFRESH_FAILED" },
            "control plane failed to refresh live AI sessions",
          );
          return { streamId: `bootstrap:${instance.id}:ai.sessions`, revision: 0, lastEventAt: instance.aiSessions.updatedAt, snapshot: instance.aiSessions };
        }
      }),
    );
    return {
      updatedAt: new Date().toISOString(),
      instances: instances.map((instance, index) => ({
        instanceId: instance.id,
        streamId: states[index].streamId,
        aiSessions: states[index].snapshot,
        revision: states[index].revision,
        lastEventAt: states[index].lastEventAt,
      })),
    };
  }

  async bootstrapAppSessionsFromInstances() {
    const instances = await this.listBootstrapNodeInstances();
    const states = await Promise.all(
      instances.map(async (instance) => {
        if (!controlledInstanceAcceptsTraffic(instance) || !isInstanceProxyOnline(instance)) {
          const snapshot = emptyAppSessionsSnapshot();
          return { streamId: `bootstrap:${instance.id}:app.sessions`, revision: 0, lastEventAt: snapshot.updatedAt, snapshot };
        }
        try {
          return parseResponse(AppSessionsStateSchema, await this.instanceRequest(instance, "/apps/sessions/state"));
        } catch (error) {
          this.logWarn(
            { instanceId: instance.id, error: errorMessage(error), errorCode: "APP_SESSION_LIVE_REFRESH_FAILED" },
            "control plane failed to refresh live app sessions",
          );
          const snapshot = emptyAppSessionsSnapshot();
          return { streamId: `bootstrap:${instance.id}:app.sessions`, revision: 0, lastEventAt: snapshot.updatedAt, snapshot };
        }
      }),
    );
    return {
      updatedAt: new Date().toISOString(),
      instances: instances.map((instance, index) => ({
        instanceId: instance.id,
        streamId: states[index].streamId,
        appSessions: states[index].snapshot,
        revision: states[index].revision,
        lastEventAt: states[index].lastEventAt,
      })),
    };
  }

  async recoverAiSessionDelta(instanceId: string, streamId: string, sinceRevision: number): Promise<AiSessionDeltaResponse> {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    const query = new URLSearchParams({ streamId, sinceRevision: String(sinceRevision), hierarchy: "subagents", nextInputSuggestion: "1", sideChats: "1", builtinProviders: "openai" });
    return parseResponse(AiSessionDeltaResponseSchema, await this.instanceRequest(instance, `/ai-sessions?${query}`));
  }

  async recoverAiSessionSnapshot(instanceId: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    return parseResponse(AiSessionsStateSchema, await this.instanceRequest(instance, "/ai-sessions/state?hierarchy=subagents&nextInputSuggestion=1&resourceMentions=1&instanceMentions=1&sideChats=1&builtinProviders=openai"));
  }

  async recoverAppSessionDelta(instanceId: string, streamId: string, sinceRevision: number): Promise<AppSessionDeltaResponse> {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    const query = new URLSearchParams({ streamId, sinceRevision: String(sinceRevision) });
    return parseResponse(AppSessionDeltaResponseSchema, await this.instanceRequest(instance, `/apps/sessions?${query}`));
  }

  async recoverAppSessionSnapshot(instanceId: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    return parseResponse(AppSessionsStateSchema, await this.instanceRequest(instance, "/apps/sessions/state"));
  }

  async listTriggers() {
    return this.controlPlaneTriggerService.listTriggers();
  }

  async listTriggerTemplates() {
    return this.controlPlaneTriggerService.listTriggerTemplates();
  }

  async listTriggerTemplateCatalog(sinceRevision?: number) {
    return this.controlPlaneTriggerService.listTriggerTemplateCatalog(sinceRevision);
  }

  async listSessionTriggerPresence(sinceRevision?: number) {
    return this.controlPlaneTriggerService.listSessionTriggerPresence(sinceRevision);
  }

  async syncInstanceTriggerCatalog(instanceId: string, input: unknown) {
    return this.controlPlaneTriggerService.syncInstanceTriggerCatalog(instanceId, input);
  }

  async deleteInstanceTriggerCatalog(instanceId: string) {
    return this.controlPlaneTriggerService.deleteInstanceTriggerCatalog(instanceId);
  }

  async applyTriggerEvent(event: ControlPlaneTriggerEvent) {
    return this.controlPlaneTriggerService.applyTriggerEvent(event);
  }

  async reconcileTriggerPresence(instances: readonly ControlledInstance[]) {
    return this.controlPlaneTriggerService.reconcileInstanceTriggerPresence(instances);
  }

  async refreshTriggerPresenceForNode(nodeId: string) {
    const node = this.nodes.get(nodeId);
    if (!node) return;
    const connection = this.projectNodeConnection(node);
    await this.nodeAgentGateway.refreshFleetInstances([connection], {}, true);
    const result = this.nodeAgentGateway.readFleetInstances([connection]);
    const state = result.nodeStates.find((candidate) => candidate.nodeId === nodeId);
    if (state?.phase !== "ready") return;
    await this.controlPlaneTriggerService.reconcileInstanceTriggerPresence(result.items);
  }

  async createTrigger(input: unknown) {
    return this.controlPlaneTriggerService.createTrigger(input);
  }

  async createTriggerTemplate(input: unknown) {
    return this.controlPlaneTriggerService.createTriggerTemplate(input);
  }

  async updateTrigger(configHash: string, input: unknown) {
    return this.controlPlaneTriggerService.updateTrigger(configHash, input);
  }

  async updateTriggerWithCandidates(templateId: string, input: unknown) {
    return this.controlPlaneTriggerService.updateTriggerWithCandidates(templateId, input);
  }

  async deleteTrigger(configHash: string) {
    return this.controlPlaneTriggerService.deleteTrigger(configHash);
  }

  async applyTrigger(configHash: string, input: unknown) {
    return this.controlPlaneTriggerService.applyTrigger(configHash, input);
  }

  async listTriggerTemplateCandidates(reference: string) {
    return this.controlPlaneTriggerService.listTemplateCandidates(reference);
  }

  async propagateTriggerTemplate(reference: string, input: unknown) {
    return this.controlPlaneTriggerService.propagateTemplate(reference, input);
  }

  async listInstanceTriggers(instanceId: string) {
    return this.controlPlaneTriggerService.listInstanceTriggers(instanceId);
  }

  async listSessionTriggers(instanceId: string, sessionId: string) {
    return this.controlPlaneTriggerService.listSessionTriggers(instanceId, sessionId);
  }

  async listSessionTriggerSourceBindings(instanceId: string) {
    return this.controlPlaneTriggerService.listSessionTriggerSourceBindings(instanceId);
  }

  async listSessionTriggerSourceBindingDirectory(options: { refresh?: boolean } = {}) {
    return this.controlPlaneTriggerService.listSessionTriggerSourceBindingDirectory(options);
  }

  async forwardSessionTriggerSourceEvent(instanceId: string, input: Parameters<ControlPlaneTriggerService["forwardSessionTriggerSourceEvent"]>[1]) {
    return this.controlPlaneTriggerService.forwardSessionTriggerSourceEvent(instanceId, input);
  }

  async syncSessionTriggers(instanceId: string, sessionId: string, sinceRevision: number) {
    return this.controlPlaneTriggerService.syncSessionTriggers(instanceId, sessionId, sinceRevision);
  }

  async createSessionTrigger(instanceId: string, sessionId: string, input: unknown, actor?: Parameters<ControlPlaneTriggerService["createSessionTrigger"]>[3]) {
    return this.controlPlaneTriggerService.createSessionTrigger(instanceId, sessionId, input, actor);
  }

  async applySessionTriggerTemplate(instanceId: string, sessionId: string, input: unknown, actor?: Parameters<ControlPlaneTriggerService["applySessionTriggerTemplate"]>[3]) {
    return this.controlPlaneTriggerService.applySessionTriggerTemplate(instanceId, sessionId, input, actor);
  }

  async listSessionTriggerRuns(instanceId: string, sessionId: string) {
    return this.controlPlaneTriggerService.listSessionTriggerRuns(instanceId, sessionId);
  }

  async updateSessionTrigger(instanceId: string, sessionId: string, sessionTriggerId: string, input: unknown, actor?: Parameters<ControlPlaneTriggerService["updateSessionTrigger"]>[4]) {
    return this.controlPlaneTriggerService.updateSessionTrigger(instanceId, sessionId, sessionTriggerId, input, actor);
  }

  async removeSessionTrigger(instanceId: string, sessionId: string, sessionTriggerId: string) {
    return this.controlPlaneTriggerService.removeSessionTrigger(instanceId, sessionId, sessionTriggerId);
  }

  async cancelSessionTrigger(instanceId: string, sessionId: string, sessionTriggerId: string) {
    return this.controlPlaneTriggerService.cancelSessionTrigger(instanceId, sessionId, sessionTriggerId);
  }

  async runSessionTrigger(instanceId: string, sessionId: string, sessionTriggerId: string, input: unknown) {
    return this.controlPlaneTriggerService.runSessionTrigger(instanceId, sessionId, sessionTriggerId, input);
  }

  async bindAiSessionTrigger(instanceId: string, sessionId: string, input: unknown) {
    return this.controlPlaneTriggerService.bindAiSessionTrigger(instanceId, sessionId, input);
  }

  async unbindAiSessionTrigger(instanceId: string, sessionId: string, configHash: string) {
    return this.controlPlaneTriggerService.unbindAiSessionTrigger(instanceId, sessionId, configHash);
  }

  async runInstanceTrigger(instanceId: string, configHash: string, body: unknown = {}) {
    return this.controlPlaneTriggerService.runInstanceTrigger(instanceId, configHash, body);
  }

  listChatSessions() {
    return this.chatSessionService.list();
  }

  createAppAccessToken(input: { instanceId: string; sessionId: string; mode: AppAccessMode; ttlMs?: number }) {
    return this.appAccessService.createToken(input);
  }

  createAppSessionAccessToken(input: {
    instanceId: string;
    sessionId: string;
    ttlMs?: number;
    authorization?: { userId: string; authorizationRevision: number };
  }) {
    return this.appAccessService.createSessionToken(input);
  }

  revokeAppSessionAccessToken(token: string, expected: { instanceId: string; sessionId: string }) {
    this.appAccessService.revokeToken(token, expected);
  }

  resolveAppAccessToken(token: string, mode?: AppAccessMode) {
    return this.appAccessService.resolveToken(token, mode);
  }

  createChatActionToken(input:
    | { type: "instance-app-menu" | "launch-app"; instanceId: string; appId?: string; ttlMs?: number }
    | { type: "pending-decision"; routeId: string; decision: "allow" | "deny" | "skip"; ttlMs?: number }
  ) {
    return this.chatActionTokenService.create(input);
  }

  resolveChatActionToken(token: string, type?: ChatActionToken["type"]) {
    return this.chatActionTokenService.resolve(token, type);
  }

  pendingDecisionCallbackData(routeId: string, decision: "allow" | "deny" | "skip") {
    return this.chatActionTokenService.pendingDecisionCallbackData(routeId, decision);
  }

  async appAccessProxyTarget(token: string, mode: AppAccessMode, suffix = "") {
    return this.appAccessService.proxyTarget(token, mode, suffix);
  }

  listChatBridges() {
    return this.chatBridgeService.list();
  }

  requireChatBridge(id: string) {
    return this.chatBridgeService.require(id);
  }

  resolveChatBridge(id: string) {
    return this.chatBridgeService.resolve(id);
  }

  createChatBridge(input: unknown) {
    return this.chatBridgeService.create(input);
  }

  updateChatBridge(id: string, input: unknown) {
    return this.chatBridgeService.update(id, input);
  }

  deleteChatBridge(id: string) {
    return this.chatBridgeService.delete(id);
  }

  requireChatSession(id: string) {
    return this.chatSessionService.require(id);
  }

  upsertChatSession(input: Pick<ChatSessionBinding, "channel" | "chatSessionId"> & Partial<ChatSessionBinding>) {
    return this.chatSessionService.upsert(input);
  }

  async handleChatGatewayMessage(input: ChatGatewayMessage) {
    return this.chatSessionRuntime.handleChatGatewayMessage(input);
  }

  async handleChatGatewayAction(input: Parameters<ControlPlaneChatSessionRuntime["handleChatGatewayAction"]>[0]) {
    return this.chatSessionRuntime.handleChatGatewayAction(input);
  }

  async handleChatCommand(binding: ChatSessionBinding, text: string) {
    return this.chatSessionRuntime.handleChatCommand(binding, text);
  }

  async listPendingRoutes() {
    const timestamp = now();
    const routes: Array<PendingRoute & { project?: Project; instance: ReturnType<typeof publicInstance> }> = [];
    const aiSessions = await this.listAiSessions();
    const snapshots = new Map(aiSessions.instances.map((entry) => [entry.instanceId, entry.aiSessions]));
    const instanceResult = this.readCachedNodeInstances();
    this.refreshCachedNodeInstances();
    for (const instance of instanceResult.items) {
      if (!isInstanceProxyOnline(instance)) {
        continue;
      }
      const project = instance.projectId ? this.catalogService.getProject(instance.projectId) : undefined;
      for (const session of snapshots.get(instance.id)?.sessions || []) {
        if (session.status !== "waiting") {
          continue;
        }
        const route = PendingRouteSchema.parse({
          id: `${instance.id}:ai:${session.id}`,
          instanceId: instance.id,
          projectId: instance.projectId,
          aiSessionId: session.id,
          providerSessionId: session.providerSessionId,
          result: session.summary || session.currentTool?.inputPreview || session.lastMessage || `${session.agent} is waiting for approval`,
          source: session.agent,
          kind: "approval",
          status: "pending",
          lastSeenAt: timestamp,
        });
        routes.push({
          ...route,
          project,
          instance: publicInstanceWithAccess(instance),
        });
      }
    }
    return routes;
  }

  async listAiSessionInstanceNames() {
    const instances = await this.listBootstrapNodeInstances();
    return instances.map((instance) => ({ id: instance.id, name: instance.name }));
  }

  resolveAiSessionApproval(instanceId: string, sessionId: string, decision: "allow" | "deny" | "skip", approvalRequestId?: string) {
    return this.aiSessionActionService.resolveApproval(instanceId, sessionId, decision, approvalRequestId);
  }

  listAiSessionHistory(instanceId: string, agents?: readonly string[]) {
    return this.aiSessionActionService.listHistory(instanceId, agents);
  }

  getAiSessionHistoryDetail(instanceId: string, aiSessionId: string, mentions = false, resourceMentions = false, browserTargetMentions = false, instanceMentions = false) {
    return this.aiSessionActionService.historyDetail(instanceId, aiSessionId, mentions, resourceMentions, browserTargetMentions, instanceMentions);
  }

  getAiSessionTimeline(instanceId: string, aiSessionId: string, revision?: string) {
    return this.aiSessionActionService.timeline(instanceId, aiSessionId, revision);
  }

  getAiSessionTurnTimeline(instanceId: string, aiSessionId: string, turnId: string, revision?: string) {
    return this.aiSessionActionService.turnTimeline(instanceId, aiSessionId, turnId, revision);
  }

  getAiSessionToolActivityWindow(instanceId: string, aiSessionId: string, turnId: string) {
    return this.aiSessionActionService.toolActivityWindow(instanceId, aiSessionId, turnId);
  }

  syncAiSessionTimeline(instanceId: string, aiSessionId: string, knownItems: ReadonlyArray<{ id: string; revision: string }>) {
    return this.aiSessionActionService.syncTimeline(instanceId, aiSessionId, knownItems);
  }

  syncAiSessionTurnTimeline(
    instanceId: string,
    aiSessionId: string,
    turnId: string,
    knownItems: ReadonlyArray<{ id: string; revision: string }>,
  ) {
    return this.aiSessionActionService.syncTurnTimeline(instanceId, aiSessionId, turnId, knownItems);
  }

  resumeAiSession(instanceId: string, aiSessionId: string, input: AiSessionResumeInput = {}) {
    return this.aiSessionActionService.resume(instanceId, aiSessionId, input);
  }

  async createAiSession(instanceId: string, input: Omit<AiSessionCreateInput, "cwd" | "attachments"> & {
    attachments?: Array<AiSessionMessageAttachment | AiSessionMessageAttachmentRef>;
    cwdFolderId?: string;
    gitSelection?: RepositoryAiSessionGitSelection;
  }) {
    const measure = async <T>(stage: string, operation: () => Promise<T>): Promise<T> => {
      const startedAt = performance.now();
      let outcome = "failed";
      let failure: unknown;
      try {
        const result = await operation();
        outcome = "completed";
        return result;
      } catch (error) {
        failure = error;
        throw error;
      } finally {
        this.logInfo({ traceId: clientRequestTraceId(input.clientRequestId), clientRequestId: input.clientRequestId, instanceId, stage, outcome, durationMs: performance.now() - startedAt, ...(outcome === "failed" ? errorDiagnostic(failure) : {}) }, "ai-session.create.stage");
      }
    };
    const instance = await measure("require-instance", () => this.requireControlledInstance(instanceId, true)) as ControlledInstance;
    if (input.storyId) {
      const node = this.requireNode(instance.nodeId);
      const response = await measure("story-request", () => this.resolveNodeAgentTransport(node).request(node, `/stories/${encodeURIComponent(input.storyId)}`));
      const payload = await response.json().catch(() => ({})) as { data?: unknown; error?: { message?: string; code?: string } };
      if (!response.ok) throw Object.assign(new Error(payload.error?.message || "Story is unavailable."), { statusCode: response.status, code: payload.error?.code || "STORY_NOT_FOUND" });
      const story = StorySchema.parse(payload.data);
      if (story.ownerNodeId !== instance.nodeId) throw Object.assign(new Error("Story and target instance belong to different nodes."), { statusCode: 409, code: "STORY_NODE_MISMATCH" });
      if (story.archivedAt) throw Object.assign(new Error("Archived Story cannot create new Sessions."), { statusCode: 409, code: "STORY_ARCHIVED" });
    }
    const { cwdFolderId: _cwdFolderId, ...resolvedInput } = input;
    const cwdPath = await measure("resolve-cwd", () => this.workspaceRuntimeCwd(instance, input.cwdFolderId));
    const cwd = { type: "runtime-path" as const, path: cwdPath };
    return measure("instance-create", () => this.aiSessionActionService.create(instanceId, {
      ...resolvedInput,
      cwd,
      ...(input.cwdFolderId ? { cwdFolderId: input.cwdFolderId } : {}),
    }, (timing) => this.logInfo({ ...timing, clientRequestId: input.clientRequestId, instanceId }, "ai-session.create.transport")));
  }

  async inspectAiSessionWorkspace(instanceId: string, cwdFolderId?: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    const cwd = { type: "runtime-path" as const, path: await this.workspaceRuntimeCwd(instance, cwdFolderId) };
    return this.aiSessionActionService.inspectWorkspace(instanceId, cwd);
  }

  async searchAiSessionCreationMentionFiles(instanceId: string, input: AiSessionCreationMentionFileSearchInput) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    const cwd = { type: "runtime-path" as const, path: await this.workspaceRuntimeCwd(instance, input.cwdFolderId) };
    return this.aiSessionActionService.searchCreationMentionFiles(instanceId, {
      cwd,
      ...(input.workspaceSelection ? { workspaceSelection: input.workspaceSelection } : {}),
      query: input.query,
    });
  }

  async checkoutAiSessionWorkspaceBranch(instanceId: string, branch: string, cwdFolderId?: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    const cwd = { type: "runtime-path" as const, path: await this.workspaceRuntimeCwd(instance, cwdFolderId) };
    return this.aiSessionActionService.checkoutWorkspaceBranch(instanceId, cwd, branch);
  }

  async listRepositoryWorkspaceWorktrees(instanceId: string, cwdFolderId?: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    const cwd = { type: "runtime-path" as const, path: await this.workspaceRuntimeCwd(instance, cwdFolderId) };
    return parseResponse(RepositoryWorktreesSchema, await this.instanceRequest(instance, "/repository/workspace/worktrees/list", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cwd }),
    }));
  }

  async createRepositoryWorkspaceWorktree(instanceId: string, input: RepositoryCreateWorktreeRequest, cwdFolderId?: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    const cwd = { type: "runtime-path" as const, path: await this.workspaceRuntimeCwd(instance, cwdFolderId) };
    return parseResponse(RepositoryCreateWorktreeResultSchema, await this.instanceRequest(instance, "/repository/workspace/worktrees", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cwd, worktree: input }),
    }));
  }

  async removeRepositoryWorkspaceWorktree(instanceId: string, input: RepositoryRemoveWorktreeRequest, cwdFolderId?: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    const cwd = { type: "runtime-path" as const, path: await this.workspaceRuntimeCwd(instance, cwdFolderId) };
    return parseResponse(RepositoryRemoveWorktreeResultSchema, await this.instanceRequest(instance, "/repository/workspace/worktrees/remove", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cwd, removal: input }),
    }));
  }

  async moveRepositoryWorkspaceWorktreeToMainPreflight(instanceId: string, input: RepositoryMoveWorktreePreflightRequest, cwdFolderId?: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    const cwd = { type: "runtime-path" as const, path: await this.workspaceRuntimeCwd(instance, cwdFolderId) };
    return parseResponse(RepositoryMoveWorktreePreflightSchema, await this.instanceRequest(instance, "/repository/workspace/worktrees/move-to-main/preflight", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cwd, preflight: input }),
    }));
  }

  async moveRepositoryWorkspaceWorktreeToMain(instanceId: string, input: RepositoryMoveWorktreeRequest, cwdFolderId?: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    const cwd = { type: "runtime-path" as const, path: await this.workspaceRuntimeCwd(instance, cwdFolderId) };
    return parseResponse(RepositoryMoveWorktreeResultSchema, await this.instanceRequest(instance, "/repository/workspace/worktrees/move-to-main", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cwd, move: input }),
    }));
  }

  async listRepositoryWorkspaceBranches(instanceId: string, cwdFolderId?: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    const cwd = { type: "runtime-path" as const, path: await this.workspaceRuntimeCwd(instance, cwdFolderId) };
    return parseResponse(RepositoryBranchesSchema, await this.instanceRequest(instance, "/repository/workspace/branches/list", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cwd }),
    }));
  }

  forkAiSession(instanceId: string, aiSessionId: string, input: AiSessionForkInput) {
    return this.aiSessionActionService.fork(instanceId, aiSessionId, input);
  }

  listAiSessionSideChats(instanceId: string, aiSessionId: string) {
    return this.aiSessionActionService.sideChats(instanceId, aiSessionId);
  }

  createAiSessionSideChat(instanceId: string, aiSessionId: string, input: AiSessionSideChatCreateInput) {
    return this.aiSessionActionService.createSideChat(instanceId, aiSessionId, input);
  }

  deleteAiSessionSideChat(instanceId: string, aiSessionId: string, sideChatSessionId: string) {
    return this.aiSessionActionService.deleteSideChat(instanceId, aiSessionId, sideChatSessionId);
  }

  updateAiSessionModelSelection(instanceId: string, aiSessionId: string, clientRequestId: string, selection: import("@task-handoff/protocol/ai-sessions").AiSessionModelSelection) {
    return this.aiSessionActionService.updateModelSelection(instanceId, aiSessionId, clientRequestId, selection);
  }

  updateAiSessionReasoningEffort(instanceId: string, aiSessionId: string, clientRequestId: string, effort: import("@task-handoff/protocol/ai-sessions").AiSessionReasoningEffort) {
    return this.aiSessionActionService.updateReasoningEffort(instanceId, aiSessionId, clientRequestId, effort);
  }

  renameAiSession(instanceId: string, aiSessionId: string, input: AiSessionRenameInput) {
    return this.aiSessionActionService.rename(instanceId, aiSessionId, input);
  }

  setAiSessionColorTag(instanceId: string, sessionId: string, color: AiSessionTagColor, input: AiSessionSetColorTagInput, requestId: string) {
    return this.aiSessionActionService.setColorTag(instanceId, sessionId, color, input, requestId);
  }

  setAiSessionPinned(instanceId: string, sessionId: string, input: AiSessionSetPinnedInput, requestId: string) {
    return this.aiSessionActionService.setPinned(instanceId, sessionId, input, requestId);
  }

  readAiSession(instanceId: string, aiSessionId: string) {
    return this.aiSessionActionService.read(instanceId, aiSessionId);
  }

  unreadAiSession(instanceId: string, aiSessionId: string) {
    return this.aiSessionActionService.unread(instanceId, aiSessionId);
  }

  openAiSessionApp(instanceId: string, aiSessionId: string, clientRequestId: string) {
    return this.aiSessionActionService.openApp(instanceId, aiSessionId, clientRequestId);
  }

  closeAiSession(instanceId: string, aiSessionId: string, clientRequestId: string) {
    return this.aiSessionActionService.close(instanceId, aiSessionId, clientRequestId);
  }

  aiSessionActionDiagnostics() {
    return this.aiSessionActionService.diagnostics();
  }

  async launchAppSession(instanceId: string, appId = "terminal-tty", options: Record<string, unknown> = {}) {
    const instance = await this.requireOnlineControlledInstance(instanceId, "launching apps");
    const launchOptions = await this.resolveAppLaunchOptions(instance, options);
    const session = await this.instanceRequest(instance, "/apps/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ appId, ...launchOptions }),
    }) as Record<string, unknown>;
    return session;
  }

  async listAppProfiles(instanceId: string, appId: string) {
    const instance = await this.requireOnlineControlledInstance(instanceId, "managing browser profiles");
    return parseResponse(AppProfileListSchema, await this.instanceRequest(instance, `/apps/${encodeURIComponent(appId)}/profiles`));
  }

  async createAppProfile(instanceId: string, appId: string, name: string) {
    const instance = await this.requireOnlineControlledInstance(instanceId, "managing browser profiles");
    return parseResponse(AppProfileSchema, await this.instanceRequest(instance, `/apps/${encodeURIComponent(appId)}/profiles`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    }));
  }

  async renameAppProfile(instanceId: string, appId: string, profileId: string, name: string) {
    const instance = await this.requireOnlineControlledInstance(instanceId, "managing browser profiles");
    return parseResponse(AppProfileSchema, await this.instanceRequest(instance, `/apps/${encodeURIComponent(appId)}/profiles/${encodeURIComponent(profileId)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    }));
  }

  async setDefaultAppProfile(instanceId: string, appId: string, profileId: string) {
    const instance = await this.requireOnlineControlledInstance(instanceId, "managing browser profiles");
    return parseResponse(AppProfileSchema, await this.instanceRequest(instance, `/apps/${encodeURIComponent(appId)}/profiles/${encodeURIComponent(profileId)}/default`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }));
  }

  async deleteAppProfile(instanceId: string, appId: string, profileId: string) {
    const instance = await this.requireOnlineControlledInstance(instanceId, "managing browser profiles");
    await this.instanceRequest(instance, `/apps/${encodeURIComponent(appId)}/profiles/${encodeURIComponent(profileId)}`, { method: "DELETE" });
  }

  private async requireOnlineControlledInstance(instanceId: string, action: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    if (instance.connectionStatus !== "online" && instance.agentStatus !== "online") {
      const error = new Error(`Instance ${instance.name} is still starting. Wait for it to connect before ${action}.`);
      Object.assign(error, { statusCode: 409, code: "INSTANCE_NOT_CONNECTED" });
      throw error;
    }
    return instance;
  }

  async stopAppSession(instanceId: string, sessionId: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    const session = await this.instanceRequest(instance, `/apps/sessions/${encodeURIComponent(sessionId)}/stop`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }) as Record<string, unknown>;
    return session;
  }

  async restartAppSession(instanceId: string, sessionId: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    const session = await this.instanceRequest(instance, `/apps/sessions/${encodeURIComponent(sessionId)}/restart`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }) as Record<string, unknown>;
    return session;
  }

  async instanceAppManagement(instanceId: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    try {
      return parseInstanceAppManagementSnapshot(await this.instanceRequest(instance, "/apps/management"));
    } catch (error) {
      const record = error && typeof error === "object" ? error as Record<string, unknown> : {};
      if (error instanceof z.ZodError || record.statusCode === 404) {
        const unsupported = new Error("This controlled instance does not support managed app operations.");
        Object.assign(unsupported, { statusCode: 409, code: "INSTANCE_APP_MANAGEMENT_UNSUPPORTED" });
        throw unsupported;
      }
      throw error;
    }
  }

  async requestInstanceAppOperation(instanceId: string, appId: string, operation: "install" | "uninstall" | "update", input: AppManagementOperationRequest = {}) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    if (input.targetVersion !== undefined && !supportsControlledInstanceAppVersionSelection(instance.capabilities)) {
      throw Object.assign(new Error("This instance does not support app version selection."), { statusCode: 409, code: "INSTANCE_APP_VERSION_UNSUPPORTED" });
    }
    return parseResponse(AppManagementJobResponseSchema, await this.instanceRequest(instance, `/apps/${encodeURIComponent(appId)}/${operation}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    }));
  }

  async instanceAppManagementJob(instanceId: string, jobId: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    return parseResponse(AppManagementJobResponseSchema, await this.instanceRequest(instance, `/apps/jobs/${encodeURIComponent(jobId)}`));
  }

  async instanceInstallEnvironment(instanceId: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    return parseResponse(AppInstallEnvironmentSchema, await this.instanceRequest(instance, "/apps/install-environment"));
  }

  async updateInstanceInstallEnvironment(instanceId: string, input: unknown) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    const body = AppInstallSourceUpdateSchema.parse(input);
    return parseResponse(AppInstallEnvironmentUpdateResponseSchema, await this.instanceRequest(instance, "/apps/install-environment", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
  }

  async testInstanceInstallEnvironment(instanceId: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    return parseResponse(AppInstallEnvironmentTestResponseSchema, await this.instanceRequest(instance, "/apps/install-environment/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }));
  }

  async prepareInstanceInstallEnvironment(instanceId: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    return parseResponse(AppInstallEnvironmentUpdateResponseSchema, await this.instanceRequest(instance, "/apps/install-environment/prepare", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }));
  }

  async requestInstanceAppUpdateCheck(instanceId: string, appId: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    return parseResponse(AppManagementUpdateCheckResponseSchema, await this.instanceRequest(instance, `/apps/${encodeURIComponent(appId)}/update-check`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }));
  }

  async instanceAppCatalog(instanceId: string) {
    const instance = await this.requireOnlineControlledInstance(instanceId, "reading the app catalog");
    return projectInstanceAppCatalog(await this.instanceRequest(instance, "/apps/catalog"));
  }

  async instanceCustomAppCatalog(instanceId: string) {
    const instance = await this.requireOnlineControlledInstance(instanceId, "managing custom apps");
    return parseCustomAppCatalog(await this.instanceRequest(instance, "/apps/catalog/custom"));
  }

  async updateInstanceCustomAppCatalog(instanceId: string, input: CustomAppCatalogUpdateInput) {
    const instance = await this.requireOnlineControlledInstance(instanceId, "managing custom apps");
    return parseCustomAppCatalog(await this.instanceRequest(instance, "/apps/catalog/custom", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    }));
  }

  async renameAppSession(instanceId: string, sessionId: string, title: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    const session = await this.instanceRequest(instance, `/apps/sessions/${encodeURIComponent(sessionId)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title }),
    }) as Record<string, unknown>;
    return session;
  }

  async appSessionLogs(instanceId: string, sessionId: string, maxBytes?: number) {
    const instance = await this.requireOnlineControlledInstance(instanceId, "reading app session logs");
    const query = maxBytes === undefined ? "" : `?maxBytes=${encodeURIComponent(String(maxBytes))}`;
    return parseResponse(AppSessionLogsSchema, await this.instanceRequest(instance, `/apps/sessions/${encodeURIComponent(sessionId)}/logs${query}`));
  }

  async appSessionTerminalInput(instanceId: string, sessionId: string, input: AppTerminalInput) {
    const instance = await this.requireOnlineControlledInstance(instanceId, "writing terminal input");
    if (!supportsAppSessionTerminalInput(instance.capabilities)) {
      throw Object.assign(new Error("This controlled instance does not support terminal input."), {
        statusCode: 409, code: "APP_TERMINAL_INPUT_UNSUPPORTED",
      });
    }
    return parseResponse(AppTerminalInputResultSchema, await this.instanceRequest(
      instance, `/apps/sessions/${encodeURIComponent(sessionId)}/terminal-input`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
      },
    ));
  }

  async appSessionTerminalSnapshot(instanceId: string, sessionId: string, tail: number) {
    const instance = await this.requireOnlineControlledInstance(instanceId, "reading app session terminal snapshots");
    if (!supportsAiSessionTerminalSnapshot(instance.capabilities)) {
      throw Object.assign(new Error("This controlled instance does not support read-only Terminal snapshots."), {
        statusCode: 409,
        code: "APP_TERMINAL_SNAPSHOT_UNSUPPORTED",
      });
    }
    return parseResponse(AiSessionTerminalSnapshotSchema, await this.instanceRequest(
      instance,
      `/apps/sessions/${encodeURIComponent(sessionId)}/terminal-snapshot?tail=${encodeURIComponent(String(tail))}`,
    ));
  }

  /** 截图是 PNG 二进制，必须走流式实例代理而不是 JSON 请求通道。 */
  appSessionScreenshot(instanceId: string, sessionId: string) {
    return this.proxyInstanceHttp(instanceId, `/api/apps/sessions/${encodeURIComponent(sessionId)}/screenshot`, { method: "GET" });
  }

  async aiSessionTranscript(instanceId: string, sessionId: string, tail?: number) {
    const instance = await this.requireOnlineControlledInstance(instanceId, "reading AI session transcripts");
    const query = tail === undefined ? "" : `?tail=${encodeURIComponent(String(tail))}`;
    return parseResponse(AiSessionTranscriptSchema, await this.instanceRequest(instance, `/ai-sessions/${encodeURIComponent(sessionId)}/transcript${query}`));
  }

  sendAiSessionMessage(
    instanceId: string,
    sessionId: string,
    message: string,
    mode?: AiSessionSendMode,
    attachments: Array<AiSessionMessageAttachment | AiSessionMessageAttachmentRef> = [],
    references: AiSessionReference[] = [],
    permissionMode?: AiSessionPermissionMode,
    clientRequestId?: string,
    diagnostics?: { traceId: string; onTiming?: (timing: RequestTimingDiagnostics) => void },
    mentions?: AiSessionMentionSpan[],
  ) {
    return this.aiSessionActionService.sendMessage(
      instanceId,
      sessionId,
      message,
      mode,
      attachments,
      references,
      permissionMode,
      clientRequestId,
      diagnostics,
      mentions,
    );
  }

  async assertAiSessionReferencesAvailable(
    instanceId: string,
    sessionId: string,
    references: readonly AiSessionReference[],
    visibleInstanceIds: ReadonlySet<string>,
  ) {
    const snapshot = references.some((reference) => reference.kind === "ai-session")
      ? await this.listAiSessions() : undefined;
    assertAiSessionReferenceTargets({
      references,
      currentInstanceId: instanceId,
      currentSessionId: sessionId,
      visibleInstanceIds,
      sessions: snapshot?.instances.flatMap((entry) => entry.aiSessions.sessions.map((session) => ({
        instanceId: entry.instanceId,
        session,
      }))) ?? [],
    });
  }

  aiSessionMentionCatalog(instanceId: string, sessionId: string) {
    return this.aiSessionActionService.mentionCatalog(instanceId, sessionId);
  }

  async aiSessionResourceMentionCatalog(
    instanceId: string,
    sessionId: string,
    query: string,
    visibleInstanceIds?: ReadonlySet<string>,
  ) {
    const terminal = await this.aiSessionActionService.resourceMentionCatalog(instanceId, sessionId, query);
    let aiSessions: Awaited<ReturnType<ControlPlaneService["listAiSessions"]>> | undefined;
    try {
      aiSessions = await this.listAiSessions();
    } catch (error) {
      this.logWarn({ instanceId, sessionId, error: errorMessage(error) }, "Control Plane AI Session mention catalog refresh failed");
    }
    if (!aiSessions) return terminal;
    const instanceNames = new Map(this.readCachedNodeInstances().items.map((instance) => [instance.id, instance.name]));
    const sources = aiSessions.instances
      .filter((entry) => entry.instanceId === instanceId || !visibleInstanceIds || visibleInstanceIds.has(entry.instanceId))
      .flatMap((entry) => entry.aiSessions.sessions.map((session) => ({
        instanceId: entry.instanceId,
        instanceName: instanceNames.get(entry.instanceId),
        session,
      })));
    return mergeAiSessionResourceMentionCatalog(terminal, buildControlPlaneAiSessionMentionCandidates({
      currentInstanceId: instanceId,
      currentSessionId: sessionId,
      query,
      sessions: sources,
    }));
  }

  aiSessionBrowserTargetMentionCatalog(instanceId: string, sessionId: string, query: string) {
    return this.aiSessionActionService.browserTargetMentionCatalog(instanceId, sessionId, query);
  }

  searchAiSessionMentionFiles(instanceId: string, sessionId: string, query: string) {
    return this.aiSessionActionService.searchMentionFiles(instanceId, sessionId, query);
  }

  executeAiSessionCommand(instanceId: string, sessionId: string, input: AiSessionCommandInput) {
    return this.aiSessionActionService.executeCommand(instanceId, sessionId, input);
  }

  aiSessionQueue(instanceId: string, sessionId: string, resourceMentions = false, browserTargetMentions = false, instanceMentions = false) {
    return this.aiSessionActionService.queue(instanceId, sessionId, resourceMentions, browserTargetMentions, instanceMentions);
  }

  getAiSessionDetail(instanceId: string, sessionId: string, revision?: string, resourceMentions = false, browserTargetMentions = false, instanceMentions = false) {
    return this.aiSessionActionService.detail(instanceId, sessionId, revision, resourceMentions, browserTargetMentions, instanceMentions);
  }

  getAiSessionTurnIndex(instanceId: string, sessionId: string, revision?: string) {
    return this.aiSessionActionService.turnIndex(instanceId, sessionId, revision);
  }

  getAiSessionTurnBody(instanceId: string, sessionId: string, turnId: string, revision?: string, mentions = false, resourceMentions = false, browserTargetMentions = false, instanceMentions = false) {
    return this.aiSessionActionService.turnBody(instanceId, sessionId, turnId, revision, mentions, resourceMentions, browserTargetMentions, instanceMentions);
  }

  getAiSessionActiveMessage(instanceId: string, sessionId: string) {
    return this.aiSessionActionService.activeMessage(instanceId, sessionId);
  }

  steerAiSessionQueuedMessage(instanceId: string, sessionId: string, queueId: string) {
    return this.aiSessionActionService.steerQueuedMessage(instanceId, sessionId, queueId);
  }

  retryAiSessionQueuedMessage(instanceId: string, sessionId: string, queueId: string) {
    return this.aiSessionActionService.retryQueuedMessage(instanceId, sessionId, queueId);
  }

  removeAiSessionQueuedMessage(instanceId: string, sessionId: string, queueId: string) {
    return this.aiSessionActionService.removeQueuedMessage(instanceId, sessionId, queueId);
  }

  editAiSessionQueuedMessage(instanceId: string, sessionId: string, queueId: string, input: { expectedRevision: number; message: string }) {
    return this.aiSessionActionService.editQueuedMessage(instanceId, sessionId, queueId, input);
  }

  reorderAiSessionQueuedMessages(instanceId: string, sessionId: string, input: { expectedRevision: number; queueIds: string[] }) {
    return this.aiSessionActionService.reorderQueuedMessages(instanceId, sessionId, input);
  }

  setAiSessionQueuePaused(instanceId: string, sessionId: string, paused: boolean) {
    return this.aiSessionActionService.setQueuePaused(instanceId, sessionId, paused);
  }

  interruptAiSession(instanceId: string, sessionId: string) {
    return this.aiSessionActionService.interrupt(instanceId, sessionId);
  }

  async desktopRequest(instanceId: string, operation: DesktopManagedOperation, body: unknown) {
    return this.controlledInstanceGateway.desktopRequest(await this.requireControlledInstance(instanceId, true) as ControlledInstance, operation, body);
  }

  async desktopAttach(instanceId: string, socket: NodeAgentWebSocket) {
    this.controlledInstanceGateway.desktopAttach(await this.requireControlledInstance(instanceId, true) as ControlledInstance, socket);
  }

  async desktopFallback(instanceId: string, role: "media" | "control", socket: NodeAgentWebSocket, headers: Record<string, string>) {
    this.controlledInstanceGateway.desktopFallback(
      await this.requireControlledInstance(instanceId, true) as ControlledInstance,
      role,
      socket,
      headers,
    );
  }

  async thctlInstanceConnectionsRequest(instanceId: string, path: string, init: ProxyHttpInit = {}) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    await this.ensureControlPlanePairingIdentity(instance);
    return this.controlledInstanceGateway.thctlInstanceConnectionsRequest(instance, path, init);
  }

  async thctlInstanceConnectionsWebSocket(instanceId: string, socket: NodeAgentWebSocket, path: string, protocols?: string | string[], headers: Record<string, string> = {}) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    await this.ensureControlPlanePairingIdentity(instance);
    this.controlledInstanceGateway.thctlInstanceConnectionsWebSocket(instance, socket, path, protocols, headers);
  }

  async prepareNodeAgentSenderIdentity(nodeId: string) {
    await this.ensureNodeAgentPairingIdentity(this.requireNode(nodeId));
  }

  /**
   * Pairings created before canonical identity binding stored a transport id
   * instead of the local Control Plane installation id. The HMAC still
   * authenticates the pairing, so bind it once before message provenance,
   * approvals or managed thctl use that identity.
   */
  private ensureControlPlanePairingIdentity(instance: ControlledInstance) {
    return this.ensureNodeAgentPairingIdentity(this.requireNode(instance.nodeId));
  }

  private ensureNodeAgentPairingIdentity(node: Node) {
    if (node.auth.mode !== "paired-hmac" || !node.auth.keyId) return Promise.resolve();
    const controlPlaneId = this.proxyPrivateStore.controlPlaneId();
    const key = `${node.id}\0${node.auth.keyId}\0${controlPlaneId}`;
    const existing = this.controlPlanePairingIdentityBindings.get(key);
    if (existing) return existing;
    const repair = this.nodeAgentGateway
      .bindControlPlanePairingIdentity(node, controlPlaneId)
      .then(() => undefined)
      .catch((error: unknown) => {
        if (error && typeof error === "object" && "statusCode" in error && error.statusCode === 404) return;
        this.controlPlanePairingIdentityBindings.delete(key);
        throw error;
      });
    this.controlPlanePairingIdentityBindings.set(key, repair);
    return repair;
  }

  async proxyInstanceHttp(instanceId: string, path: string, init: ProxyHttpInit = {}) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    return this.controlledInstanceGateway.proxyHttp(instance, path, init);
  }

  async proxyInstanceWebSocket(instanceId: string, socket: NodeAgentWebSocket, path: string, protocols?: string | string[], headers: Record<string, string> = {}) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    this.controlledInstanceGateway.proxyWebSocket(instance, socket, path, protocols, headers);
  }

  async proxyNodeAgentWebSocket(instanceId: string, socket: NodeAgentWebSocket, route: string, protocols?: string | string[]) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    if (!instance.target.web || (instance.connectionStatus !== "online" && instance.agentStatus !== "online")) {
      throw Object.assign(new Error(`Instance ${instance.name} is not reachable.`), {
        statusCode: 409,
        code: "INSTANCE_UNREACHABLE",
      });
    }
    const node = this.requireNode(instance.nodeId);
    this.resolveNodeAgentTransport(node).proxyWebSocket(node, socket, route, protocols);
  }

  private async requireConfigSyncInstance(instanceId: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    if (instanceFolderAccess(instance) === "host" && !instanceProjectFolderSource(instance)) {
      throw Object.assign(new Error("Choose a primary folder in instance settings before syncing configuration."), {
        statusCode: 409, code: "CONFIG_SYNC_PRIMARY_FOLDER_REQUIRED",
      });
    }
    return instance;
  }

  async instanceConfigSyncState(instanceId: string) {
    const instance = await this.requireConfigSyncInstance(instanceId);
    const programs = z.array(ConfigSyncProgramSchema).parse(await this.instanceRequest(instance, "/config-sync/programs"));
    return ConfigSyncStateSchema.parse({
      programs,
      preferences: this.configSyncPreferences.get(instanceId)?.preferences || defaultConfigSyncPreferences(),
    });
  }

  async listInstanceConfigSyncFolders(instanceId: string, input: { path?: string; depth?: number } = {}) {
    const instance = await this.requireConfigSyncInstance(instanceId);
    const params = new URLSearchParams();
    if (input.path) params.set("path", input.path);
    if (input.depth !== undefined) params.set("depth", String(input.depth));
    return z.array(NodeFolderTreeEntrySchema).parse(
      await this.instanceRequest(instance, `/config-sync/folders${params.size ? `?${params}` : ""}`),
    );
  }

  async syncInstanceConfigs(instanceId: string, input: unknown) {
    const request: ConfigSyncRequest = ConfigSyncRequestSchema.parse(input);
    const instance = await this.requireConfigSyncInstance(instanceId);
    if (request.direction === "export" && !instanceProjectFolderSource(instance)) {
      const error = new Error("Exporting instance config is only available for local folder projects.");
      Object.assign(error, { statusCode: 400, code: "CONFIG_SYNC_EXPORT_REQUIRES_LOCAL_PROJECT" });
      throw error;
    }
    const workspaceFolder = normalizeConfigSyncWorkspaceFolder(request.workspaceFolder);
    const project = instanceProjectFolderSource(instance);
    const normalizedRequest = { ...request, workspaceFolder };
    if (instanceFolderAccess(instance) === "host" && project?.path) {
      const expected = request.expectedPrimaryFolder;
      if (expected && (expected.path !== project.path || expected.localFolderId !== project.localFolderId)) {
        throw Object.assign(new Error("The primary folder changed. Reopen configuration sync."), {
          statusCode: 409, code: "CONFIG_SYNC_PRIMARY_FOLDER_CHANGED",
        });
      }
      normalizedRequest.expectedPrimaryFolder = { localFolderId: project.localFolderId, path: project.path };
    }
    const result = parseResponse(ConfigSyncBatchResultSchema, await this.instanceRequest(instance, "/config-sync", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(normalizedRequest),
    }));
    const timestamp = now();
    const current = this.configSyncPreferences.get(instanceId);
    this.configSyncPreferences.put({
      id: instanceId,
      preferences: {
        ...(current?.preferences || defaultConfigSyncPreferences()),
        [request.direction]: workspaceFolder,
      },
      createdAt: current?.createdAt || timestamp,
      updatedAt: timestamp,
    });
    return result;
  }

  searchInstanceAiSessionHistory(instance: ControlledInstance, query: string, signal: AbortSignal) {
    return this.instanceRequest(instance, "/ai-sessions/history/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query }),
      signal,
    });
  }

  private async instanceRequest(
    instance: ControlledInstance,
    route: string,
    init: RequestInit = {},
    onTiming?: (diagnostics: RequestTimingDiagnostics) => void,
  ) {
    return this.controlledInstanceGateway.request(instance, route, init, onTiming);
  }

  private async syncInstanceModels(instanceId: string) {
    const instance = await this.requireControlledInstance(instanceId, true) as ControlledInstance;
    await this.nodeAgentGateway.syncInstanceModels(this.requireNode(instance.nodeId), instance.id);
  }

  private async reportInstanceHeartbeat(instance: ControlledInstance, input: ControlledInstanceHeartbeat) {
    await this.controlledInstanceGateway.reportHeartbeat(instance, input);
  }

  private async observeDirectNodeAgentRequest(request: NodeAgentTransport["request"], node: Node, route: string, init: RequestInit = {}) {
    try {
      const response = await request(node, route, init);
      if (!init.signal?.aborted) this.nodeConnectionRuntime?.observedReachable(node);
      return response;
    } catch (error) {
      if (!init.signal?.aborted && !isAbortError(error)) {
        this.nodeConnectionRuntime?.observedFailure(node, errorMessage(error));
      }
      throw error;
    }
  }

  private readCachedNodeInstances() {
    return this.nodeAgentGateway.readFleetInstances(this.listNodes().map((node) => this.projectNodeConnection(node)));
  }

  private refreshCachedNodeInstances() {
    const nodes = this.listNodes().map((node) => this.projectNodeConnection(node));
    const previousRevisions = new Map(this.nodeAgentGateway.readFleetInstances(nodes).nodeStates.map((state) => [state.nodeId, state.revision]));
    void this.nodeAgentGateway.refreshFleetInstances(nodes).then(() => {
      const result = this.nodeAgentGateway.readFleetInstances(nodes);
      const refreshedNodeIds = new Set(result.nodeStates
        .filter((state) => state.phase === "ready" && previousRevisions.get(state.nodeId) !== state.revision)
        .map((state) => state.nodeId));
      if (!refreshedNodeIds.size) return;
      return this.controlPlaneTriggerService.reconcileInstanceTriggerPresence(
        result.items.filter((instance) => refreshedNodeIds.has(instance.nodeId)),
      );
    }).catch((error) => {
      this.logWarn({ error: errorMessage(error) }, "control plane instance directory refresh failed");
    });
  }

  private async listCachedNodeInstances() {
    const result = this.readCachedNodeInstances();
    this.refreshCachedNodeInstances();
    return result.items;
  }

  private async listBootstrapNodeInstances() {
    const nodes = this.listNodes().map((node) => this.projectNodeConnection(node));
    await this.nodeAgentGateway.refreshFleetInstances(nodes);
    return this.nodeAgentGateway.readFleetInstances(nodes).items;
  }

  /**
   * Session bootstrap and recovery are the only paths that need the complete
   * Session summary. Normal fleet refreshes use the directory projection so
   * Session activity cannot invalidate the whole instance directory.
   */
  private async listBootstrapNodeInstancesWithAiSessions() {
    const nodes = this.listNodes().map((node) => this.projectNodeConnection(node));
    const items = await Promise.all(nodes.map(async (node) => {
      try {
        return await this.nodeAgentGateway.listInstancesWithAiSessions(node);
      } catch (error) {
        this.logWarn({ nodeId: node.id, error: errorMessage(error) }, "control plane AI Session bootstrap instance refresh failed");
        return this.nodeAgentGateway.readFleetInstances([node]).items;
      }
    }));
    return items.flat();
  }

  private async listTriggerMutationInstances(options: { refresh?: boolean } = {}) {
    const nodes = this.listNodes().map((node) => this.projectNodeConnection(node));
    // Join an in-flight first load, but respect the gateway's retry backoff for
    // nodes already known to be unavailable. Trigger mutations are best-effort:
    // only ready node snapshots participate in fan-out.
    if (options.refresh !== false) await this.nodeAgentGateway.refreshFleetInstances(nodes);
    const result = this.nodeAgentGateway.readFleetInstances(nodes);
    const readyNodeIds = new Set(result.nodeStates
      .filter((state) => state.phase === "ready")
      .map((state) => state.nodeId));
    const partialFailures: ControlPlaneTriggerMutationFailure[] = result.nodeStates
      .filter((state) => state.phase !== "ready")
      .map((state) => ({
        scope: "node" as const,
        nodeId: state.nodeId,
        code: state.error?.code || "TRIGGER_NODE_DIRECTORY_UNAVAILABLE",
        message: state.error?.message || `Node ${state.nodeId} instance directory is ${state.phase}; trigger deployment changes were skipped.`,
      }));
    return {
      items: result.items.filter((instance) => readyNodeIds.has(instance.nodeId)),
      partialFailures,
    };
  }

  private async listNodeInstancesWithDiagnostics(signal?: AbortSignal, progressive = false) {
    const nodes = this.listNodes().map((node) => this.projectNodeConnection(node));
    if (!progressive) return this.nodeAgentGateway.listFleetInstances(nodes, { signal });
    void this.nodeAgentGateway.refreshFleetInstances(nodes).catch((error) => {
      this.logWarn({ error: errorMessage(error) }, "control plane instance directory refresh failed");
    });
    return this.nodeAgentGateway.readFleetInstances(nodes);
  }

  private async requireNodeInstance(id: string, refresh = false) {
    return this.requireNodeInstanceFromNodes(id, this.listNodes(), refresh);
  }

  private async requireNodeInstanceFromNodes(id: string, nodes: Node[], refresh = false) {
    const cached = this.nodeAgentGateway.instanceFromSnapshot(nodes, id);
    if (cached && refresh) {
      const node = nodes.find((candidate) => candidate.id === cached.nodeId);
      if (node) {
        await this.nodeAgentGateway.refreshFleetInstances([node], {}, true);
        const refreshed = this.nodeAgentGateway.instanceFromSnapshot([node], id);
        if (refreshed) return refreshed;
        const state = this.nodeAgentGateway.readFleetInstances([node]).nodeStates.find((candidate) => candidate.nodeId === node.id);
        if (state?.phase === "ready") {
          throwNotFound("CONTROLLED_INSTANCE_NOT_FOUND", `Controlled instance ${id} was not found.`);
        }
      }
    }
    if (cached) return cached;
    const refreshed = await this.nodeAgentGateway.listFleetInstances(nodes);
    const instance = refreshed.items.find((item) => item.id === id);
    if (instance) return instance;
    throwNotFound("CONTROLLED_INSTANCE_NOT_FOUND", `Controlled instance ${id} was not found.`);
  }

  private async assertInstanceRuntimeOperation(instance: ControlledInstance, operation: NodeAgentKubernetesOperation) {
    // Older runtimes keep their existing API semantics; Kubernetes additionally
    // needs the current Agent's independently extensible operation capability.
    if (instance.runtime.kind !== 'kubernetes') return;
    const runtime = await this.requireNodeRuntimeOnNode(instance.nodeId, instance.runtimeId);
    const agent = this.requireNode(instance.nodeId).capabilities.agent as { capabilities?: unknown } | undefined;
    if (!supportsNodeRuntimeOperation(agent?.capabilities, runtime, operation)) {
      throw Object.assign(new Error(`Runtime does not currently allow ${operation}.`), { code: 'CAPABILITY_UNAVAILABLE', statusCode: 409 });
    }
  }

  private async requireNodeRuntimeOnNode(nodeId: string, runtimeId: string) {
    const runtime = (await this.listNodeRuntimes(nodeId)).find((item) => item.id === runtimeId);
    if (!runtime) {
      throwNotFound("NODE_RUNTIME_NOT_FOUND", `Runtime ${runtimeId} was not found on node ${nodeId}.`);
    }
    return runtime;
  }

  private async requireNodeLocalFolder(node: Node, folderId: string) {
    return this.nodeAgentGateway.requireLocalFolder(node, folderId);
  }

  private async resolveAppLaunchOptions(instance: ControlledInstance, options: Record<string, unknown>) {
    const cwdFolderId = typeof options.cwdFolderId === "string" ? options.cwdFolderId.trim() : "";
    const launchOptions = { ...options };
    delete launchOptions.cwdFolderId;
    if (!cwdFolderId) {
      return launchOptions;
    }
    return {
      ...launchOptions,
      cwd: await this.runtimeCwdForFolderId(instance, cwdFolderId),
    };
  }

  private async runtimeCwdForFolderId(instance: ControlledInstance, cwdFolderId: string) {
    const node = this.requireNode(instance.nodeId);
    const folder = await this.requireNodeLocalFolder(node, cwdFolderId);
    if (folder.nodeId !== instance.nodeId) {
      const error = new Error(`Local folder ${folder.id} belongs to node ${folder.nodeId}, not ${instance.nodeId}.`);
      Object.assign(error, { statusCode: 400, code: "LOCAL_FOLDER_REQUIRES_INSTANCE_NODE" });
      throw error;
    }
    const runtime = await this.requireNodeRuntimeOnNode(instance.nodeId, instance.runtimeId);
    return this.appLaunchCwdForFolder(instance, folder, runtime);
  }

  private async workspaceRuntimeCwd(instance: ControlledInstance, cwdFolderId?: string) {
    return cwdFolderId
      ? this.runtimeCwdForFolderId(instance, cwdFolderId)
      : instance.runtime.workspacePath || instance.workspace.path || workspacePolicyForSource(instance.source).path || "/workspace";
  }

  private appLaunchCwdForFolder(instance: ControlledInstance, folder: NodeLocalFolder, runtime: NodeRuntime) {
    const cwd = runtimeCwdForNodePath(instance, folder.path, runtime);
    if (cwd) return cwd;
    if (isManagedWorkspace(instance) || instance.source.type !== "local-folder") {
      const error = new Error(`App cwd folder selection is only supported for local-folder instances.`);
      Object.assign(error, { statusCode: 400, code: "APP_CWD_REQUIRES_LOCAL_FOLDER_SOURCE" });
      throw error;
    }
    const error = new Error(`Local folder ${folder.path} is outside the instance workspace ${instance.source.path}.`);
    Object.assign(error, { statusCode: 400, code: "APP_CWD_OUTSIDE_WORKSPACE" });
    throw error;
  }

  requireProject(id: string) {
    return this.catalogService.requireProject(id);
  }

  requireModel(id: string, includeSecret = false) {
    return this.modelService.require(id, includeSecret);
  }

  requireImage(id: string) {
    return this.catalogService.requireImage(id);
  }

  requireNode(id: string) {
    const record = this.nodes.get(id);
    if (!record) {
      throwNotFound("NODE_NOT_FOUND", `Node ${id} was not found.`);
    }
    return record;
  }

  requirePublicNode(id: string) {
    return publicNode(this.projectNodeConnection(this.requireNode(id)));
  }

  async requireControlledInstance(id: string, includeSecret = false, refresh = false) {
    const record = await this.requireNodeInstance(id, refresh);
    return includeSecret ? record : publicInstanceWithAccess(record, this.requireNode(record.nodeId));
  }

  requireControlledInstanceForAuthorization(id: string, allowedNodeIds?: ReadonlySet<string>) {
    const nodes = allowedNodeIds ? this.listNodes().filter((node) => allowedNodeIds.has(node.id)) : this.listNodes();
    const instance = this.nodeAgentGateway.instanceFromSnapshot(nodes, id);
    if (!instance) throwNotFound("CONTROLLED_INSTANCE_NOT_FOUND", `Controlled instance ${id} was not found.`);
    return publicInstanceWithAccess(instance);
  }
}

function requireAiSessionHistoryLimitSupport(node: Node, instance: ControlledInstance) {
  const agent = node.capabilities.agent;
  const agentCapabilities = agent && typeof agent === "object" && !Array.isArray(agent)
    ? (agent as Record<string, unknown>).capabilities
    : undefined;
  const nodeSupported = Boolean(
    agentCapabilities
    && typeof agentCapabilities === "object"
    && !Array.isArray(agentCapabilities)
    && (agentCapabilities as Record<string, unknown>).aiSessionHistoryLimit === true,
  );
  if (!nodeSupported || !supportsAiSessionPersistenceSettings(instance.capabilities)) {
    throw Object.assign(new Error("This instance does not support managed AI session history retention settings."), {
      statusCode: 409,
      code: "AI_SESSION_HISTORY_LIMIT_UNSUPPORTED",
    });
  }
}

function requireAiSessionAttachmentRetentionSupport(node: Node, instance: ControlledInstance) {
  const agent = node.capabilities.agent;
  const agentCapabilities = agent && typeof agent === "object" && !Array.isArray(agent)
    ? (agent as Record<string, unknown>).capabilities
    : undefined;
  const nodeSupported = Boolean(
    agentCapabilities
    && typeof agentCapabilities === "object"
    && !Array.isArray(agentCapabilities)
    && (agentCapabilities as Record<string, unknown>).aiSessionAttachmentRetention === true,
  );
  if (!nodeSupported || instance.capabilities.features.aiSessionConversationAttachments?.retentionSettings !== true) {
    throw Object.assign(new Error("This instance does not support managed AI session attachment retention settings."), {
      statusCode: 409,
      code: "AI_SESSION_ATTACHMENT_RETENTION_UNSUPPORTED",
    });
  }
}

function requireAiSessionFileAttachmentLimitSupport(node: Node, instance: ControlledInstance) {
  const agent = node.capabilities.agent;
  const agentCapabilities = agent && typeof agent === "object" && !Array.isArray(agent)
    ? (agent as Record<string, unknown>).capabilities
    : undefined;
  const nodeSupported = supportsNodeAiSessionFileAttachmentLimit(agentCapabilities);
  if (!nodeSupported || !supportsAiSessionFileSizeLimitSettings(instance.capabilities)) {
    // Compatibility for v0.0.21: older node agents reject the additive instance
    // config field and older controlled instances cannot enforce it locally.
    throw Object.assign(new Error("This instance does not support managed AI session file attachment limits."), {
      statusCode: 409,
      code: "AI_SESSION_FILE_ATTACHMENT_LIMIT_UNSUPPORTED",
    });
  }
}

function requireCodexManagedSettingsSupport(node: Node, instance: ControlledInstance) {
  const agent = node.capabilities.agent;
  const agentCapabilities = agent && typeof agent === "object" && !Array.isArray(agent)
    ? (agent as Record<string, unknown>).capabilities
    : undefined;
  if (!supportsNodeCodexManagedSettings(agentCapabilities)
    || !supportsControlledInstanceCodexManagedSettings(instance.capabilities)) {
    // Compatibility for v0.0.28: both peers must accept and enforce the additive settings model.
    throw Object.assign(new Error("This instance does not support managed Codex settings."), {
      statusCode: 409,
      code: "CODEX_MANAGED_SETTINGS_UNSUPPORTED",
    });
  }
}

function requireAiSessionNextInputSuggestionSupport(node: Node, instance: ControlledInstance) {
  const agent = node.capabilities.agent;
  const agentCapabilities = agent && typeof agent === "object" && !Array.isArray(agent)
    ? (agent as Record<string, unknown>).capabilities
    : undefined;
  if (!supportsNodeAiSessionNextInputSuggestion(agentCapabilities)
    || !supportsAiSessionNextInputSuggestion(instance.capabilities)) {
    throw Object.assign(new Error("This instance does not support next-input suggestions."), {
      statusCode: 409,
      code: "AI_SESSION_NEXT_INPUT_SUGGESTION_UNSUPPORTED",
    });
  }
}

function requireAiSessionNextInputSuggestionReasoningEffortSupport(node: Node, instance: ControlledInstance) {
  const agent = node.capabilities.agent;
  const agentCapabilities = agent && typeof agent === "object" && !Array.isArray(agent)
    ? (agent as Record<string, unknown>).capabilities
    : undefined;
  if (!supportsNodeAiSessionNextInputSuggestionReasoningEffort(agentCapabilities)
    || !supportsAiSessionNextInputSuggestionReasoningEffort(instance.capabilities)) {
    throw Object.assign(new Error("This instance does not support next-input suggestion reasoning modes."), {
      statusCode: 409,
      code: "AI_SESSION_NEXT_INPUT_SUGGESTION_REASONING_EFFORT_UNSUPPORTED",
    });
  }
}

function requireAiSessionNextInputSuggestionModelSelectionSupport(node: Node, instance: ControlledInstance) {
  const agent = node.capabilities.agent;
  const agentCapabilities = agent && typeof agent === "object" && !Array.isArray(agent)
    ? (agent as Record<string, unknown>).capabilities
    : undefined;
  if (!supportsNodeAiSessionNextInputSuggestionModelSelection(agentCapabilities)
    || !supportsAiSessionNextInputSuggestionModelSelection(instance.capabilities)) {
    throw Object.assign(new Error("This instance does not support a custom next-input suggestion model."), {
      statusCode: 409,
      code: "AI_SESSION_NEXT_INPUT_SUGGESTION_MODEL_SELECTION_UNSUPPORTED",
    });
  }
}

type ProxyHttpInit = Omit<RequestInit, "body"> & {
  body?: RequestInit["body"] | Buffer;
};

export function runtimeCwdForNodePath(instance: ControlledInstance, nodePath: string, runtime: NodeRuntime) {
  const access = instanceFolderAccess(instance, runtime.type);
  if (access === "host") return resolveNodePath(nodePath);
  if (access !== "mapped" || instance.source.type !== "local-folder") return undefined;
  const relativeSegments = relativeNodePathSegments(instance.source.path, nodePath);
  if (!relativeSegments) return undefined;
  const workspacePath = instance.runtime.workspacePath || instance.workspace.path || workspacePolicyForSource(instance.source).path || "/workspace";
  return relativeSegments.length ? path.posix.join(workspacePath, ...relativeSegments) : workspacePath;
}

function isAbortError(error: unknown) {
  return error instanceof Error
    && (error.name === "AbortError" || (error as Error & { code?: string }).code === "ABORT_ERR");
}

function cloudRelayNodeIdentityMismatch(nodeHandle: string, localNodeId: string, reportedNodeId: string) {
  return Object.assign(new Error(
    `Cloud relay handle ${nodeHandle} is bound to node ${localNodeId}, but the node agent reported ${reportedNodeId}.`,
  ), {
    statusCode: 409,
    code: "CLOUD_RELAY_NODE_ID_MISMATCH",
  });
}

function rejectHiddenFileAccessScope(input: unknown) {
  if (process.env.TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED === "1") return;
  const root = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const config = root.config && typeof root.config === "object" && !Array.isArray(root.config) ? root.config as Record<string, unknown> : undefined;
  const scope = config?.fileAccessScope;
  if (scope === undefined) return;
  const mode = scope && typeof scope === "object" && !Array.isArray(scope) ? (scope as Record<string, unknown>).mode : undefined;
  if (mode === undefined || mode === "unrestricted") return;
  throw Object.assign(new Error("Instance file access scope is not enabled for this deployment."), {
    code: "FILE_ACCESS_SCOPE_FEATURE_DISABLED",
    statusCode: 403,
  });
}
