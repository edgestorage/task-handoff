import type {
  AiSessionDeltaResponse as ProtocolAiSessionDeltaResponse,
  AiSessionEventMeta as ProtocolAiSessionEventMeta,
  AiSessionHistoryItem,
  AiSessionHistoryList,
  AiSessionHistoryDetail,
  AiSessionTimeline,
  AiSessionTurnTimeline,
  AiSessionMentionCandidate,
  AiSessionMentionCatalog,
  AiSessionCreationMentionFileSearch,
  AiSessionMentionDiagnostic,
  AiSessionMentionFileSearch,
  AiSessionReference,
  AiSessionResumeResult,
  AiSessionCreateResult,
  AiSessionForkResult,
  AiSessionOpenAppResult,
  AiSessionCloseResult,
  AiSessionPermissionMode,
  AiSessionNextInputSuggestionReasoningEffort,
  AiSessionModelSelection,
  AiSessionLifecycle as ProtocolAiSessionLifecycle,
  AiSessionMessageAttachmentRef as ProtocolAiSessionAttachmentRef,
  AiSessionMessageDeltaEvent as ProtocolAiSessionMessageDeltaEvent,
  AiSessionPhase as ProtocolAiSessionPhase,
  AiSessionPatchEvent as ProtocolAiSessionPatchEvent,
  AiSessionQueuedMessage as ProtocolAiSessionQueuedMessage,
  AiSessionQueue as ProtocolAiSessionQueue,
  AiSessionRemovedEvent as ProtocolAiSessionRemovedEvent,
  AiSessionSnapshotEvent as ProtocolAiSessionSnapshotEvent,
  AiSessionSource as ProtocolAiSessionSource,
  AiSessionTool as ProtocolAiSessionTool,
  AiSessionToolActivityWindow,
  AiSessionTurn as ProtocolAiSessionTurn,
} from "@task-handoff/protocol/ai-sessions";
import { AiSessionEventType as ProtocolAiSessionEventType } from "@task-handoff/protocol/ai-sessions";
import type { AiSessionSubAgent as ProtocolAiSessionSubAgent } from "@task-handoff/protocol/ai-sessions";
import type {
  ControlPlaneTriggerMutationFailure,
  ControlPlaneTriggerTemplate as ProtocolControlPlaneTriggerTemplate,
  TriggerPolicy as ProtocolTriggerPolicy,
  TriggerSourceV2 as ProtocolTriggerSourceV2,
  TriggerTemplate as ProtocolTriggerTemplate,
  TriggerTemplateInput as ProtocolTriggerTemplateInput,
} from "@task-handoff/protocol/triggers";
import type { ControlPlaneNodeFleetState } from "@task-handoff/protocol/control-plane-directory";
import type {
  AppSessionDeltaResponse as ProtocolAppSessionDeltaResponse,
  AppSessionPatchEvent as ProtocolAppSessionPatchEvent,
  AppSessionRecord as ProtocolAppSession,
  AppSessionRemovedEvent as ProtocolAppSessionRemovedEvent,
  AppSessionSnapshotEvent as ProtocolAppSessionSnapshotEvent,
  AppSessionsSnapshot as ProtocolAppSessionsSnapshot,
} from "@task-handoff/protocol/app-sessions";
import { AppSessionEventType as ProtocolAppSessionEventType } from "@task-handoff/protocol/app-sessions";
import type {
  EnvironmentSource,
  EnvironmentTemplate,
  ImagePullProgress,
  GitProvisioningProgress,
  GitWorkspaceProvisioningStatus,
  ApplyUpdateRequest,
  CodexInstanceSettings,
  NodeRolloutSummary,
  ControlPlaneSecurityWarning,
  NodeAgentEventTransportHealth as ProtocolNodeAgentEventTransportHealth,
  NodeUpdateImpact,
  RuntimeVersionState,
  UpdateCheckResult as ProtocolUpdateCheckResult,
  UpdateJob as ProtocolUpdateJob,
} from "@task-handoff/protocol/control-plane";
import type {
  AiSessionUploadedAttachment as SharedAiSessionUploadedAttachment,
  ControlPlaneAiSessionSummary as SharedControlPlaneAiSessionSummary,
  ControlPlaneAiSessions as SharedControlPlaneAiSessions,
  ControlPlaneAiSessionsSnapshot as SharedControlPlaneAiSessionsSnapshot,
  ControlPlaneAuthSession as SharedControlPlaneAuthSession,
} from "@task-handoff/control-plane-client";

export type { AiSessionCloseResult, AiSessionCreateResult, AiSessionCreationMentionFileSearch, AiSessionForkResult, AiSessionHistoryDetail, AiSessionHistoryItem, AiSessionHistoryList, AiSessionMentionCandidate, AiSessionMentionCatalog, AiSessionMentionDiagnostic, AiSessionMentionFileSearch, AiSessionOpenAppResult, AiSessionReference, AiSessionResumeResult, AiSessionTimeline, AiSessionToolActivityWindow, AiSessionTurnTimeline };

export type HealthResponse = {
  ok: boolean;
  role?: "control-plane" | string;
  protocolVersion?: string;
  build?: BuildInfo;
  dataDir?: string;
  serverTime?: string;
};

export const AiSessionEventType = ProtocolAiSessionEventType;
export const AppSessionEventType = ProtocolAppSessionEventType;

export type AiSessionEventType = (typeof AiSessionEventType)[keyof typeof AiSessionEventType];

export type AppSessionEventType = (typeof AppSessionEventType)[keyof typeof AppSessionEventType];

export type ControlPlaneStatusResponse = {
  protocolVersion: string;
  build?: BuildInfo;
  storage: Record<string, string>;
  securityWarnings?: ControlPlaneSecurityWarning[];
};

export type ControlPlaneSettings = {
  publicBaseUrl?: string;
  updateChannel: UpdateChannel;
  mentionTrigger: string;
  commandTrigger: string;
  diagnosticLogs: boolean;
  embeddedBrowser?: import("@task-handoff/protocol/embedded-browser-control").BrowserAutomationPolicy;
};

export type CloudConnectivity = {
  version: 1;
  serviceOrigin: string;
  status: "unbound" | "pending-claim" | "active" | "pending-revocation" | "clone-conflict";
  /** Account-device access. Node relay follows the active binding. */
  scopes: { deviceAccess: boolean };
  remoteAccessEnabled: boolean;
  accountId?: string;
  bindingId?: string;
  bindingRevision?: number;
  updatedAt: string;
  identity: { controlPlaneId: string; algorithm: "Ed25519"; publicKey: string; fingerprint: string };
  cloudControlPlaneId?: string;
  hasBackgroundCredential: boolean;
  remoteResult?: "confirmed" | "unknown";
};

/** Account node directory projection; the handle stays internal to the API layer. */
export type CloudAccountNode = {
  nodeHandle: string;
  displayName?: string;
  publicKeyFingerprint: string;
  status: "active" | "suspended" | "revoked";
  revision: number;
  createdAt: string;
  updatedAt: string;
  access?: { kind: "owner" } | { kind: "shared"; shareId: string; revision: number; role: "use"; expiresAt: string };
};

export type CloudNodeRelayState = {
  channels: Array<{ nodeHandle: string; nodeId: string; allocationId: string; connectedAt: string; connected: boolean }>;
  claims: Array<{ nodeHandle: string; requestedAt: string }>;
  errors: Array<{ nodeHandle: string; code: string; message: string; at: string }>;
  /** Onboarding hints: nodes generated by this Control Plane that finished binding. */
  onboarding: Array<{ nodeHandle: string; tokenId?: string; at: string }>;
  /** Settings-only trust outcome for an incomplete relay enrollment. Not a managed node. */
  trust: CloudNodeRelayTrust[];
};

export type CloudNodeRelayTrust = {
  nodeHandle: string;
  nodeId: string;
  displayName?: string;
  state: "pending" | "rejected" | "expired";
  reason: string;
  controlPlaneId: string;
  controlPlaneFingerprint: string;
  comparisonCode: string;
  requestId?: string;
  requestedAt: string;
  expiresAt?: string;
  observedAt: string;
};

export type CloudAccountNodes = {
  signedIn: boolean;
  nodeRelay: CloudNodeRelayState;
  items: CloudAccountNode[];
};

/** One token, two commands; the plaintext token is shown exactly once. */
export type CloudNodeBindingToken = {
  tokenId: string;
  expiresAt: string;
  command: string;
  installCommand: string;
};

export type CloudAccountRequest = {
  requestId: string;
  scope: string;
  expiresAt: string;
  authorizationUrl: string;
};

export type CloudAccountSession = {
  signedIn: boolean;
  accountId?: string;
  email?: string;
  sessionExpiresAt?: string;
  reauthRequired?: boolean;
  pendingRequest?: { requestId: string; authorizationUrl?: string; scope?: string; expiresAt?: string };
  requestFailure?: { requestId: string; scope?: string; code: string };
};

export type CloudBindingChallenge = {
  challengeCode: string;
  authorizationUrl: string;
  payload: { controlPlaneId: string; publicKeyFingerprint: string; expiresAt: string; hostname?: string };
  signature: string;
};

export type BuildInfo = {
  component: "control-plane" | "node-agent" | "controlled-instance";
  packageName?: string;
  packageVersion?: string;
  protocolVersion?: string;
  buildId?: string;
  builtAt?: string;
  gitCommit?: string;
  imageRef?: string;
  imageDigest?: string;
};

export type UpdateChannel = "stable" | "beta" | "alpha";
export type UpdateCheckResult = ProtocolUpdateCheckResult;
export type UpdateJob = ProtocolUpdateJob;
export type { NodeRolloutSummary, NodeUpdateImpact, RuntimeVersionState };
export type { ApplyUpdateRequest };
export type { EnvironmentSource, EnvironmentTemplate };

export type AuthSession = SharedControlPlaneAuthSession;

export type ProjectSource =
  | { type: "local-folder"; path: string; ownerNodeId?: string; localFolderId?: string }
  | {
      type: "git-repository";
      repositoryId?: string;
      url: string;
      provider?: string;
      ref?: { type: "branch" | "tag" | "commit"; name?: string; commit?: string };
      auth?: { type: "none" | "ssh-key" | "https-token"; secretId?: string };
      clone?: { depth?: number; submodules?: boolean; lfs?: boolean; subdirectory?: string };
    };

export type WorkspacePolicy = {
  mode: "local-bind" | "git-clone" | "empty-volume" | "persistent-volume";
  path: string;
  volumeName?: string;
  readOnly?: boolean;
};

export type Project = {
  id: string;
  name: string;
  source: ProjectSource;
  defaultImageSelection?: ImageSelection;
  defaultNodeId?: string;
  workspacePolicy: WorkspacePolicy;
  labels: Record<string, string>;
  createdAt: string;
  updatedAt: string;
};

export type ModelApp = "codex" | "claude" | "opencode";
export type ModelProtocol = "openai-responses" | "openai-chat-completions" | "anthropic-messages" | "google-generative-ai";
/** `upstreamName` is omitted while it equals the external `name`. */
export type ModelNameEntry = { name: string; upstreamName?: string; order: number };
/** Relay-only rewrite from a client-requested model name to an upstream name. */
export type ModelRequestMapping = { name: string; upstreamName: string; order: number };

export type ModelConfig = {
  id: string;
  name: string;
  endpoint: string;
  model: string;
  /** Content revision of the record; edits advance it while the id stays stable. */
  revision?: string;
  modelNames?: ModelNameEntry[];
  mappings?: ModelRequestMapping[];
  protocols?: ModelProtocol[];
  capabilities?: { image: boolean };
  app: ModelApp;
  enabled: boolean;
  order: number;
  labels: Record<string, string>;
  keyPreview?: string;
  keySet?: boolean;
  createdAt: string;
  updatedAt: string;
  locations?: ModelLocation[];
  referenceCount?: number;
};

export type { CodexInstanceSettings };

export type ModelLocation =
  | { type: "control-plane"; name: string; enabled: boolean; order: number; revision?: string }
  | { type: "node"; nodeId: string; name: string; enabled: boolean; order: number; referenceCount: number; revision?: string };

export type ModelLocationSyncState = "synced" | "pending" | "unsupported" | "error";

export type ModelLocationSyncResult = {
  nodeId: string;
  state: ModelLocationSyncState;
  code?: string;
  message?: string;
};

export type ModelMutationResult = {
  model: Omit<ModelConfig, "locations" | "referenceCount">;
  locations: ModelLocationSyncResult[];
};

export type ModelMergeLocationResult = {
  nodeId: string;
  merged: boolean;
  reassignedInstances: string[];
  code?: string;
  message?: string;
};

export type ModelMergeResult = {
  modelId: string;
  targetModelId: string;
  merged: boolean;
  locations: ModelMergeLocationResult[];
};

export type FederatedModelRegistry = {
  models: Array<{
    id: string;
    model: Omit<ModelConfig, "locations" | "referenceCount">;
    locations: ModelLocation[];
    referenceCount: number;
  }>;
  nodeDiagnostics: Array<{ nodeId: string; code: string; message: string }>;
  updatedAt: string;
};

export type ImageSelection = {
  imageId: string;
  tag?: string;
};

export type ImageCover =
  | { kind: "builtin"; key: string }
  | { kind: "remote"; url: string; sha256?: string };

export type CustomImageProfile = {
  id: string;
  origin: "custom";
  name: string;
  description?: string;
  localizedDescriptions?: Record<string, string>;
  cover?: ImageCover;
  reference: string;
  repository: string;
  tag?: string;
  digest?: string;
  pullPolicy: "if-not-present";
  capabilities: string[];
  optionalApps: string[];
  defaultEnv: Record<string, string>;
  labels: Record<string, string>;
  createdAt: string;
  updatedAt: string;
};

/** @deprecated Use CustomImageProfile for editable records or SelectableImage for choices. */
export type ImageProfile = CustomImageProfile;

export type MarketImageTag = {
  name: string;
  reference: string;
  platforms: Array<{
    os: string;
    architecture: string;
    variant?: string;
    digest?: string;
    downloadSizeBytes?: number;
    unpackedSizeBytes?: number;
  }>;
  status: "active" | "deprecated" | "yanked";
};

export type MarketImage = {
  id: string;
  publisher: string;
  slug: string;
  name: string;
  description: string;
  localizedDescriptions?: Record<string, string>;
  cover?: ImageCover;
  repository: string;
  defaultTag: string;
  tags: MarketImageTag[];
  capabilities: string[];
  optionalApps: string[];
  defaultEnv: Record<string, string>;
  labels: Record<string, string>;
  status: "active" | "deprecated" | "yanked";
};

export type MarketCatalog = {
  catalog: {
    protocolVersion: string;
    catalogId: string;
    revision: string;
    source: "embedded" | "remote" | "cache";
    generatedAt: string;
    items: MarketImage[];
  };
  status: {
    source: "embedded" | "remote" | "cache";
    state: "ready" | "stale" | "failed";
    revision?: string;
    updatedAt: string;
    error?: string;
  };
};

export type SelectableImage = {
  id: string;
  origin: "market" | "custom";
  name: string;
  description?: string;
  localizedDescriptions?: Record<string, string>;
  cover?: ImageCover;
  repository: string;
  tag?: string;
  reference: string;
  digest?: string;
  lifecycleStatus?: "active" | "deprecated" | "yanked";
  availableTags: Array<{
    name: string;
    version?: string;
    reference: string;
    manifestDigest?: string;
    status: "active" | "deprecated" | "yanked";
  }>;
  downloadSizeBytes?: number;
  unpackedSizeBytes?: number;
  capabilities: string[];
  optionalApps: string[];
  defaultEnv: Record<string, string>;
  labels: Record<string, string>;
  readOnly: boolean;
  market?: { catalogId: string; catalogRevision: string; publisher: string; version?: string };
};

export type LocalDockerImage = {
  repository: string;
  tag: string;
  id: string;
  createdSince?: string;
  size?: string;
  sizeBytes?: number;
  reference: string;
  repoDigests: string[];
};

export type NodeImageAvailability = {
  image: SelectableImage;
  status: "available" | "pull-required" | "unknown";
  localImage?: LocalDockerImage;
  localSizeBytes?: number;
  downloadSizeBytes?: number;
  unpackedSizeBytes?: number;
  error?: string;
};

export type InstanceImageSnapshot = {
  id: string;
  origin: "market" | "custom";
  name: string;
  description?: string;
  localizedDescriptions?: Record<string, string>;
  cover?: ImageCover;
  repository: string;
  tag?: string;
  pullPolicy: "if-not-present";
  capabilities: string[];
  optionalApps: string[];
  defaultEnv: Record<string, string>;
  labels: Record<string, string>;
  requestedReference: string;
  resolvedDigest?: string;
  resolvedReference?: string;
  catalogId?: string;
  catalogRevision?: string;
};

export type ImageProvisioning = {
  phase: "checking-image" | "pulling-image" | "resolving-image" | "ready" | "failed";
  requestedReference: string;
  generation: number;
  error?: string;
  startedAt: string;
  updatedAt: string;
};

export type Node = {
  id: string;
  name: string;
  connectionMode: "local-ipc" | "local-loopback" | "direct-http" | "reverse-wss" | "control-plane-proxy" | "cloud-relay";
  connectionEnabled?: boolean;
  connectionPath?:
    | { kind: "direct" }
    | { kind: "cloud-relay"; nodeHandle: string }
    | {
        kind: "control-plane-proxy";
        proxyId: string;
        proxyBindingId: string;
        targetNodeId: string;
      };
  proxyState?: {
    reachability: "unknown" | "reachable" | "unreachable";
    bindingStatus: "unknown" | "active" | "revoked";
    bindingRevision?: number;
    streamId?: string;
    revision?: number;
    observedAt?: string;
    target?: {
      id: string;
      name: string;
      status: "unknown" | "online" | "offline" | "degraded";
      health: "unknown" | "ok" | "degraded" | "failed";
      lastSeenAt?: string;
      capabilities: Record<string, unknown>;
    };
    lastError?: ControlPlaneProxyError;
    updatedAt: string;
  };
  auth?: {
    mode: "local-static-key" | "paired-hmac" | "proxy-binding";
    keyId?: string;
    pairedAt?: string;
    pairing?: {
      status: "pending" | "paired" | "expired";
      expiresAt?: string;
    };
  };
  endpoint?: string;
  controlEndpoint?: string;
  containerEndpoint?: string;
  publicWebBase?: string;
  status: "unknown" | "online" | "offline" | "degraded";
  health: "unknown" | "ok" | "degraded" | "failed";
  connectionPhase?: "connecting" | "handshaking" | "healthy" | "reconnecting" | "suspect" | "offline";
  connectionDiagnostics?: {
    pingRttMs?: number;
    pingRttP95Ms?: number;
    consecutiveReconnects: number;
    nextRetryAt?: string;
  };
  capabilities: Record<string, unknown>;
  labels: Record<string, string>;
  lastSeenAt?: string;
  createdAt: string;
  updatedAt: string;
};

export type ControlPlaneProxyError = {
  code: string;
  message: string;
  retryable: boolean;
  details?: Record<string, unknown>;
};

export type PublicProxyInvite = {
  id: string;
  targetNodeId: string;
  status: "active" | "revoked";
  createdBy: string;
  expiresAt: string;
  revokedAt?: string;
  createdAt: string;
  updatedAt: string;
};

export type CreateProxyInviteResult = {
  invite: PublicProxyInvite;
  token: string;
  proxyOrigin: string;
  protocolVersion: string;
};

export type PublicProxyBinding = {
  id: string;
  claimId: string;
  sourceControlPlaneId: string;
  targetNodeId: string;
  bindingKeyId: string;
  status: "active" | "revoked";
  revision: number;
  lastError?: ControlPlaneProxyError;
  revokedAt?: string;
  createdAt: string;
  updatedAt: string;
};

export type ControlPlaneProxyDiagnostic = {
  bindingId: string;
  activeHttp: number;
  activeStreams: number;
  activeWebSockets: number;
};

export type PublicPendingProxyClaim = {
  id: string;
  claimId: string;
  proxyOrigin: string;
  sourceControlPlaneId: string;
  targetNodeId?: string;
  bindingKeyId: string;
  status: "pending" | "compensation-required";
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
};

export type ClaimProxyNodeResult = {
  node: Node;
  binding: PublicProxyBinding;
};

export type CancelProxyClaimResult = {
  deleted: boolean;
  compensationRequired: boolean;
  remoteRevoke: "not-required" | "not-created" | "already-revoked" | "revoked";
  /** Added after v0.0.21; absent for normal compensation and older servers. */
  forced?: true;
  orphanRisk?: boolean;
};

export type DeleteNodeResult = {
  deleted: boolean;
  revoke: {
    mode: "not-proxied" | "revoked" | "forced";
    orphanRisk: boolean;
  };
};

export type NodeAgentExternalListener = {
  bindScope: "loopback" | "all-ipv4";
  host: "127.0.0.1" | "0.0.0.0";
  port: number;
  status: "listening" | "error";
  source: "bootstrap" | "persisted";
  error?: string;
};

export type UpdateNodeAgentExternalListener = Pick<NodeAgentExternalListener, "bindScope" | "port">;

export type NodeAgentModelRelay = {
  enabled: boolean;
  /** Additive: absent on node-agents that predate the unknown-model policy. */
  unknownModelPolicy?: NodeAgentModelRelayUnknownModelPolicy;
  /** Additive: absent on node-agents that predate image pruning. */
  imagePruning?: NodeAgentModelRelayImagePruning;
  /** "default" means the switch was never persisted and relay stays on. */
  source: "default" | "persisted";
};

export type NodeAgentModelRelayUnknownModelPolicy = "passthrough" | "reject";

export type NodeAgentModelRelayImagePruning = {
  enabled: boolean;
  triggerBodyBytes: number;
  keepLatestImages: number;
  maxInspectBytes: number;
  onTooLarge: "reject" | "passthrough";
};

export type UpdateNodeAgentModelRelay = Pick<NodeAgentModelRelay, "enabled"> & {
  unknownModelPolicy?: NodeAgentModelRelayUnknownModelPolicy;
  imagePruning?: NodeAgentModelRelayImagePruning;
};

export type NodeRuntime = {
  id: string;
  nodeId: string;
  name: string;
  // Mirrors the protocol runtime types (add-wsl-runtime D1).
  type: "docker" | "kubernetes" | "local" | "wsl";
  status: "unknown" | "online" | "offline" | "degraded";
  accessStrategy: "node-proxy" | "direct-port" | "kubernetes-ingress" | "kubernetes-port-forward";
  capabilities: Record<string, unknown>;
  labels: Record<string, string>;
  createdAt: string;
  updatedAt: string;
};

export type NodeAgentScopedError = {
  nodeId: string;
  route: string;
  method: string;
  code: string;
  message: string;
  statusCode?: number;
  issues?: Array<{
    path?: Array<string | number>;
    message: string;
  }>;
};

export type NodeDiagnosticsMeta = {
  nodeErrors?: NodeAgentScopedError[];
  nodeStates?: NodeFleetResourceState[];
};

export type NodeFleetResourceState = ControlPlaneNodeFleetState;

export type NodeRuntimesPayload = {
  data: NodeRuntime[];
  meta?: NodeDiagnosticsMeta;
};

export type NodeLocalFolder = {
  id: string;
  nodeId: string;
  name: string;
  path: string;
  /** `builtin` folders are materialized by the node agent from a product-shipped built-in project; absent means `user`. */
  origin?: "user" | "builtin";
  /** Locale-keyed names for product-shipped built-in projects; `name` is the fallback. */
  localizedNames?: Record<string, string>;
  labels: Record<string, string>;
  createdAt: string;
  updatedAt: string;
};

export type NodeFolderTreeEntry = {
  name: string;
  path: string;
  children: NodeFolderTreeEntry[];
};

export type NodeFolderPlace = {
  kind: "home" | "root";
  name: string;
  path: string;
};

export type NodeStatus = {
  id: string;
  status: "online" | "offline" | "unsupported" | string;
  checkedAt: string;
  error?: string;
  agent?: Record<string, unknown>;
};

export type NodeAgentEventTransportHealth = ProtocolNodeAgentEventTransportHealth;

export type NodePairingInvite = {
  nodeId: string;
  joinToken: string;
  expiresAt: string;
};

export type NodeJoinInvite = {
  id: string;
  joinToken: string;
  expiresAt: string;
};

export type CreateNodeControlPlaneConnectionInput = {
  controlPlaneUrl: string;
  joinToken: string;
  controlPlaneName?: string;
  activate?: boolean;
};

export type NodeControlPlaneConnectionCreateResult = {
  pairing: {
    id: string;
    keyId: string;
    name?: string;
    pairedAt: string;
    updatedAt?: string;
    current?: boolean;
  };
  connection: {
    id: string;
    pairingKeyId: string;
    name?: string;
    url: string;
    enabled: boolean;
    createdAt: string;
    updatedAt: string;
  };
  tunnel: {
    status: "disabled" | "saved" | "connecting" | "connected" | "failed";
    error?: string;
  };
};

export type NodeControlPlanePairing = {
  id: string;
  keyId: string;
  name?: string;
  pairedAt: string;
  updatedAt: string;
  current: boolean;
};

export type NodeControlPlaneConnection = {
  id: string;
  pairingKeyId: string;
  name?: string;
  url: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  status: "disabled" | "connecting" | "connected" | "reconnecting" | "failed";
  pingRttMs?: number;
  pingRttP95Ms?: number;
  consecutiveReconnects?: number;
  nextRetryAt?: string;
  lastConnectedAt?: string;
  lastDisconnectedAt?: string;
  error?: string;
};

export type InstanceAccess = {
  strategy: "control-plane-proxy" | "direct-port" | "node-proxy" | "kubernetes-ingress" | "kubernetes-port-forward" | string;
  web?: string;
  api?: string;
  ws?: string;
  status: "unknown" | "reachable" | "endpoint-unreachable";
};

export type InstanceAppInventoryItem = {
  id: string;
  name: string;
  kind: "tty" | "gui" | "web";
  source: "builtin" | "custom";
  availability: "available" | "missing-dependency";
  capabilities: {
    automation?: "cdp";
    supportsCwdSelection: boolean;
    supportsProfiles: boolean;
  };
  diagnosticCode?: "APP_EXECUTABLE_NOT_FOUND";
};

export type InstanceAppInventory = {
  items: InstanceAppInventoryItem[];
  observedAt: string;
  issues: Array<{
    code: "APP_CATALOG_INVALID";
    message: string;
  }>;
};

export type ControlledInstance = {
  id: string;
  name: string;
  projectId?: string;
  source: ProjectSource;
  sourceSnapshot: Record<string, unknown>;
  modelSelection: ModelSelection;
  nodeId: string;
  runtimeId: string;
  imageSelection?: ImageSelection;
  environmentSource?: EnvironmentSource;
  imageSnapshot?: InstanceImageSnapshot;
  imageProvisioning?: ImageProvisioning;
  stateRevision: number;
  processIncarnationId?: string;
  status: "created" | "provisioning" | "starting" | "registering" | "registered" | "running" | "stopping" | "stopped" | "deleting" | "failed" | "unhealthy";
  health: "unknown" | "ok" | "degraded" | "failed";
  connectionStatus: "unknown" | "online" | "offline" | "endpoint-unreachable";
  controlMode: "standalone" | "controlled";
  protocolVersion?: string;
  instanceVersion?: string;
  build?: BuildInfo;
  runtimeVersion?: RuntimeVersionState;
  ready: boolean;
  capabilities: Record<string, unknown>;
  appInventory?: InstanceAppInventory;
  config: {
    autoImportAgentConfigs: boolean;
    codexConfigEnabled: boolean;
    codexHomeMode: "default" | "taskhandoff";
    defaultCodexPermissionMode: AiSessionPermissionMode;
    codexSettings?: CodexInstanceSettings;
    aiSessionHistoryLimit: number;
    aiSessionAttachmentRetentionDays: number;
    aiSessionMaxFileAttachmentBytes: number;
    aiSessionNextInputSuggestionEnabled: boolean;
    aiSessionNextInputSuggestionReasoningEffort: AiSessionNextInputSuggestionReasoningEffort;
    aiSessionNextInputSuggestionModelSelection?: AiSessionModelSelection;
    fileAccessScope?: { mode: "unrestricted" | "instance-directory" };
  };
  workspace: {
    mode?: WorkspacePolicy["mode"];
    status: "unknown" | "pending" | "ready" | "failed";
    path?: string;
    resolvedCommit?: string;
    error?: string;
    gitProvisioning?: GitWorkspaceProvisioningStatus;
  };
  access: InstanceAccess;
  apps: {
    runningCount: number;
    problemCount: number;
    updatedAt?: string;
    revision?: number;
  };
  aiSessions: AiSessionsSnapshot;
  triggers?: {
    revision?: number;
    activeSessionTriggerSessionIds?: string[];
    configs: Array<{
      configHash: string;
      config: TriggerConfig;
      deployments: TriggerDeployment[];
      runtime: TriggerRuntimeState[];
    }>;
    recentRuns: TriggerRun[];
    updatedAt: string;
  };
  runtime: {
    kind?: string;
    containerName?: string;
    containerId?: string;
    workspacePath?: string;
    pid?: number;
    port?: number;
    labels: Record<string, string>;
  };
  lastHeartbeatAt?: string;
  createdAt: string;
  updatedAt: string;
};

export type ModelSelection = {
  modelEntityIds?: string[];
  codexModelHash?: string | null;
  claudeModelHash?: string | null;
  opencodeModelHash?: string | null;
};

export type {
  AppInstallEffectiveSources,
  AppInstallEnvironment,
  AppInstallEnvironmentTestCheck,
  AppInstallEnvironmentTestResponse,
  AppInstallEnvironmentUpdateResponse,
  AppInstallNodeToolchain,
  AppInstallSourceCustom,
  AppInstallSourceProfile,
  AppInstallSourceSettings,
  AppInstallSourceUpdate,
  AppManagementError,
  AppManagementEvent,
  AppManagementJob,
  AppManagementJobResponse,
  AppManagementOperation,
  AppManagementSnapshot,
  AppManagementUpdateCheckResponse,
  InstanceResourceMetrics,
  ManagedAppProjection,
  ManagedAppUpdateCheck,
  ManagedAppUpdateState,
} from "@task-handoff/protocol/control-plane";

export type TriggerSource = ProtocolTriggerSourceV2;
export type TriggerTemplateSource = ProtocolTriggerSourceV2;
export type TriggerTemplate = ProtocolTriggerTemplate;
export type TriggerTemplateInput = ProtocolTriggerTemplateInput;
export type ControlPlaneTriggerTemplate = ProtocolControlPlaneTriggerTemplate;

export type TriggerSessionStatus = "running" | "waiting" | "idle" | "failed";
export type TriggerSessionPhase = "thinking" | "tool" | "editing" | "approval" | "responding" | "unknown";

export type TriggerTarget = { type: "ai-session"; aiSessionId: string };

export type TriggerConfig = {
  configHash: string;
  name: string;
  description?: string;
  source: TriggerSource;
  action: { promptTemplate: string };
  policy: ProtocolTriggerPolicy;
  createdAt: string;
  updatedAt: string;
};

export type TriggerDeployment = {
  configHash: string;
  deploymentId?: string;
  instanceId: string;
  origin: "control-plane" | "controlled-instance";
  enabled: boolean;
  target: TriggerTarget;
  localName?: string;
  createdAt: string;
  updatedAt: string;
};

export type TriggerRuntimeState = {
  configHash: string;
  deploymentId?: string;
  instanceId: string;
  status: "idle" | "running" | "disabled" | "error";
  lastTriggeredAt?: string;
  lastCompletedAt?: string;
  lastSkippedAt?: string;
  lastError?: string;
  runCount: number;
  skippedCount: number;
};

export type TriggerRun = {
  id: string;
  configHash: string;
  deploymentId?: string;
  instanceId: string;
  instanceName?: string;
  eventType: "manual" | "schedule" | "file-change" | "ai-session";
  status: "started" | "completed" | "failed" | "skipped";
  target: TriggerTarget;
  promptPreview: string;
  eventSummary?: string;
  error?: string;
  startedAt: string;
  completedAt?: string;
};

export type InstanceTriggerMutationResult = {
  config: TriggerConfig;
  deployment: TriggerDeployment;
  runtime?: TriggerRuntimeState;
};

export type InstanceTriggerIndex = {
  schemaVersion: 1;
  revision?: number;
  activeSessionTriggerSessionIds?: string[];
  configs: TriggerConfig[];
  deployments: TriggerDeployment[];
  runtime: TriggerRuntimeState[];
  recentRuns: TriggerRun[];
};

export type ControlPlaneTrigger = {
  templateId?: string;
  configHash: string;
  config: TriggerConfig;
  deploymentCount: number;
  enabledCount: number;
  runningCount: number;
  errorCount: number;
  ownedByControlPlane?: boolean;
  controlPlaneDeploymentCount?: number;
  deployments: Array<{
    instanceId: string;
    instanceName: string;
    deployment: TriggerDeployment;
    runtime?: TriggerRuntimeState;
  }>;
  recentRuns: TriggerRun[];
};

export type ControlPlaneTriggers = {
  updatedAt: string;
  triggers: ControlPlaneTrigger[];
};

export type AppSessionsSnapshot = ProtocolAppSessionsSnapshot;
export type AppSessionSnapshotEvent = ProtocolAppSessionSnapshotEvent;
export type AppSessionPatchEvent = ProtocolAppSessionPatchEvent;
export type AppSessionRemovedEvent = ProtocolAppSessionRemovedEvent;
export type AppSessionDeltaResponse = ProtocolAppSessionDeltaResponse;

export type ControlPlaneAppSessions = {
  updatedAt: string;
  instances: Array<{
    instanceId: string;
    streamId: string;
    appSessions: AppSessionsSnapshot;
    revision?: number;
    lastEventAt?: string;
  }>;
};

export type CreateControlPlaneTriggerInput = {
  name: string;
  description?: string;
  source: TriggerTemplateSource;
  action: { promptTemplate: string };
  policy?: Partial<TriggerConfig["policy"]>;
};

export type ControlPlaneTriggerMutationResult = Record<string, unknown> & {
  partialFailures?: ControlPlaneTriggerMutationFailure[];
};

export type AiSessionLifecycle = ProtocolAiSessionLifecycle;
export type AiSessionPhase = ProtocolAiSessionPhase;
export type AiSessionSource = ProtocolAiSessionSource;

export type AiSessionUploadedAttachment = SharedAiSessionUploadedAttachment;

export type AiSessionAttachmentRef = ProtocolAiSessionAttachmentRef;

export type AiSessionTurn = ProtocolAiSessionTurn;
export type AiSessionQueuedMessage = ProtocolAiSessionQueuedMessage;
export type AiSessionQueue = ProtocolAiSessionQueue;
export type AiSessionTool = ProtocolAiSessionTool;

export type AiSessionSubAgent = ProtocolAiSessionSubAgent;

export type AiSessionSummary = SharedControlPlaneAiSessionSummary;


export type AiSessionsSnapshot = SharedControlPlaneAiSessionsSnapshot;

export type InstanceBoardAiSummary = {
  runningCount: number;
  waitingCount: number;
  staleCount: number;
  idleCount: number;
  problemCount: number;
  updatedAt: string;
  revision?: number;
};

export type ControlPlaneAiSessions = SharedControlPlaneAiSessions;

export type AiSessionEventMeta = ProtocolAiSessionEventMeta;
export type AiSessionSnapshotEvent = ProtocolAiSessionSnapshotEvent;
export type AiSessionPatchEvent = ProtocolAiSessionPatchEvent;
export type AiSessionRemovedEvent = ProtocolAiSessionRemovedEvent;
export type AiSessionMessageDeltaEvent = ProtocolAiSessionMessageDeltaEvent;
export type AiSessionDeltaResponse = ProtocolAiSessionDeltaResponse;

export type ChatChannel = "web" | "telegram" | "wechat" | "dingding" | "lark";

export type ChatBridgeConfig = {
  id: string;
  channel: ChatChannel;
  name: string;
  enabled: boolean;
  tokenSet?: boolean;
  defaultChatId?: string;
  allowedUserIds: string[];
  pollIntervalMs: number;
  settings: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type ChatGatewayStatus = {
  running: boolean;
  bridges: Array<{
    id: string;
    channel: ChatChannel;
    name: string;
    running: boolean;
    tokenSet: boolean;
    defaultChatId?: string;
    lastUpdateId?: number;
    error?: string;
  }>;
};

export type CreateChatBridgeInput = {
  channel: ChatChannel;
  name?: string;
  enabled?: boolean;
  token?: string;
  defaultChatId?: string;
  allowedUserIds?: string[];
  pollIntervalMs?: number;
  settings?: Record<string, unknown>;
};

export type UpdateChatBridgeInput = {
  name?: string;
  enabled?: boolean;
  token?: string;
  defaultChatId?: string;
  allowedUserIds?: string[];
  pollIntervalMs?: number;
  settings?: Record<string, unknown>;
};

export type AppSession = ProtocolAppSession;

export type InstanceBoardItem = Omit<ControlledInstance, "aiSessions"> & {
  aiSessions: InstanceBoardAiSummary;
  heartbeatAgeMs?: number;
  project?: Project;
  image?: SelectableImage | InstanceImageSnapshot;
  node?: Node;
  runtime?: NodeRuntime;
  protocolCompatible: boolean;
  imagePullProgress?: ImagePullProgress;
  gitProvisioningProgress?: GitProvisioningProgress;
};

export type InstanceBoardItemWithAppSessions = Omit<InstanceBoardItem, "apps"> & {
  apps: InstanceBoardItem["apps"] & {
    sessions: Array<Record<string, unknown>>;
  };
};

export type InstanceWithAiSessions = Omit<InstanceBoardItemWithAppSessions, "aiSessions"> & {
  aiSessions: AiSessionsSnapshot & InstanceBoardAiSummary;
};

export type InstanceBoardPayload = {
  data: InstanceBoardItem[];
  meta?: NodeDiagnosticsMeta;
};

export type CreateControlledInstanceInput = {
  name?: string;
  projectId?: string;
  source?: ProjectSource;
  sourceSnapshot?: Record<string, unknown>;
  imageSelection?: ImageSelection;
  environmentSource?: EnvironmentSource;
  nodeId: string;
  runtimeId: string;
  config?: {
    autoImportAgentConfigs?: boolean;
    codexConfigEnabled?: boolean;
    codexHomeMode?: "default" | "taskhandoff";
    defaultCodexPermissionMode?: AiSessionPermissionMode;
    codexSettings?: CodexInstanceSettings;
    aiSessionHistoryLimit?: number;
    aiSessionAttachmentRetentionDays?: number;
    aiSessionMaxFileAttachmentBytes?: number;
    aiSessionNextInputSuggestionEnabled?: boolean;
    aiSessionNextInputSuggestionReasoningEffort?: AiSessionNextInputSuggestionReasoningEffort;
    aiSessionNextInputSuggestionModelSelection?: AiSessionModelSelection;
  };
  modelSelection?: ModelSelection;
  gitCredentialRetention?: "operation-only" | "instance-retained";
  start?: boolean;
};

export type CreateControlledInstanceResult = InstanceBoardItem & {
  registrationToken?: string;
  startOutcome: {
    status: "not-requested" | "started" | "failed";
    error?: { code: string; message: string };
  };
};

export type UpdateControlledInstanceInput = {
  name?: string;
  config?: {
    autoImportAgentConfigs?: boolean;
    codexConfigEnabled?: boolean;
    codexHomeMode?: "default" | "taskhandoff";
    defaultCodexPermissionMode?: AiSessionPermissionMode;
    codexSettings?: CodexInstanceSettings;
    aiSessionHistoryLimit?: number;
    aiSessionAttachmentRetentionDays?: number;
    aiSessionMaxFileAttachmentBytes?: number;
    aiSessionNextInputSuggestionEnabled?: boolean;
    aiSessionNextInputSuggestionReasoningEffort?: AiSessionNextInputSuggestionReasoningEffort;
    aiSessionNextInputSuggestionModelSelection?: AiSessionModelSelection | null;
    fileAccessScope?: { mode: "unrestricted" | "instance-directory" };
  };
  modelSelection?: ModelSelection;
};

export type CreateProjectInput = {
  name: string;
  source: ProjectSource;
  defaultImageSelection?: ImageSelection;
  defaultNodeId?: string;
};

export type CreateModelInput = {
  name: string;
  endpoint: string;
  key: string;
  model: string;
  modelNames?: ModelNameEntry[];
  mappings?: ModelRequestMapping[];
  protocols?: ModelProtocol[];
  app: ModelApp;
  enabled?: boolean;
  order?: number;
  labels?: Record<string, string>;
};

export type UpdateModelInput = Partial<CreateModelInput>;

export type CopyModelInput = Omit<CreateModelInput, "key"> & { key?: string };

export type ModelEndpointDraft = {
  endpoint: string;
  key?: string;
  existingModelId?: string;
  protocol?: ModelProtocol;
};

export type DiscoveredModel = {
  id: string;
  ownedBy?: string;
};

export type ModelDiscoveryResult = {
  models: DiscoveredModel[];
  latencyMs: number;
};

export type ModelTestResult = {
  success: true;
  latencyMs: number;
};

export type UpdateProjectInput = Partial<CreateProjectInput>;

export type CreateImageInput = {
  name: string;
  reference: string;
  pullPolicy?: "if-not-present";
  capabilities?: string[];
  optionalApps?: string[];
  defaultEnv?: Record<string, string>;
  labels?: Record<string, string>;
};

export type CreateNodeInput = {
  name: string;
  connectionMode?: Node["connectionMode"];
  joinToken?: string;
  endpoint?: string;
  controlEndpoint?: string;
  containerEndpoint?: string;
  publicWebBase?: string;
  labels?: Record<string, string>;
};

export type UpdateNodeInput = Partial<Pick<Node, "name" | "connectionEnabled">>;

export type CreateNodeLocalFolderInput = {
  name: string;
  path: string;
  labels?: Record<string, string>;
};

export type UpdateNodeLocalFolderInput = Pick<NodeLocalFolder, "name">;

export type CreateNodeRuntimeInput = {
  id?: string;
  name: string;
  type: NodeRuntime["type"];
  status?: NodeRuntime["status"];
  accessStrategy?: NodeRuntime["accessStrategy"];
  capabilities?: Record<string, unknown>;
  labels?: Record<string, string>;
};

export type LaunchAppSessionInput = {
  appId?: string;
  cwdFolderId?: string;
  options?: Record<string, unknown>;
};
