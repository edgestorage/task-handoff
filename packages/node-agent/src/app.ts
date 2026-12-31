import { isPodStartupFailure, orphanedResources } from "./runtimes/kubernetes/observation.ts";
import { instanceSelector } from "./runtimes/kubernetes/ownership.ts";
import { KubernetesBootstrapSupervisor } from "./runtimes/kubernetes/bootstrap.ts";
import { KubernetesRuntimeAdapter } from "./runtimes/kubernetes/adapter.ts";
import { registerRetainedStorage } from './runtimes/kubernetes/retained-storage.ts';
import { KubernetesRuntimeSupervisor } from "./runtimes/kubernetes/supervisor.ts";
import { inClusterKubernetesClient, kubernetesDeploymentReady, KUBERNETES_WATCH_KINDS } from "./runtimes/kubernetes/client.ts";
import { kubernetesRuntimeEnabled, loadKubernetesDeploymentConfig } from "./runtimes/kubernetes/profile.ts";
import { KubernetesAdmission } from './runtimes/kubernetes/admission.ts';
import { KubernetesRuntimeAccess, kubernetesOperations, syncKubernetesAccess } from './runtimes/kubernetes/runtime-access.ts';
import { verifyAgentAccess, verifyAgentFilesystem } from './runtimes/kubernetes/preflight.ts';
import { NODE_AGENT_CAPABILITIES_CHANGED_EVENT_TYPE, supportsNodeRuntimeOperation, type NodeAgentKubernetesOperation } from "@task-handoff/protocol/node-agent-capabilities";
import { registerManagedDesktopRoutes } from "./instances/remote-desktop-routes.ts";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import websocket from "@fastify/websocket";
import { TASK_HANDOFF_WEBSOCKET_SERVER_OPTIONS } from "@task-handoff/protocol/websocket-bridge";
import WebSocket from "ws";
import type { FastifyServerOptions } from "fastify";
import { z } from "zod";
import { processStartIdentity } from "@task-handoff/core/core/process-singleton-lock";
import { nowIso as now } from "@task-handoff/core/core/time";
import { DEFAULT_MAINTENANCE_INTERVAL_MS } from "@task-handoff/core/storage/retention";
import { installLogStreamErrorHandlers, withSafeLogDestination } from "@task-handoff/core/storage/log-sink";
import { selectModelNameEntry } from "@task-handoff/core/core/instance-private-model-catalog";
import {
  CONTROL_PLANE_PROTOCOL_VERSION,
  ControlledInstanceSchema,
  InstanceImageSnapshotSchema,
  InstanceResourceMetricsEventType,
  controlledInstanceAcceptsTraffic,
  instanceProjectFolderSource,
  sanitizeCrossVersionControlledInstanceHeartbeat,
  sanitizeCrossVersionControlledInstanceRegister,
  supportsGitCliCredentialBroker,
  supportsAiSessionNextInputSuggestionReasoningEffort,
  supportsAiSessionNextInputSuggestionModelSelection,
  supportsControlledInstanceNodeAgentConnectionUpdate,
  supportsThctlInstanceConnections,
  UpdateControlledInstanceNodeAgentConnectionSchema,
  type BuildInfo,
  type ControlledInstance,
  type InstanceResourceMetrics,
  type NodeRuntime,
} from "@task-handoff/protocol/control-plane";
import {
  DOCKER_AGENT_RUN_SHARED_ROOT,
  containerNameForInstance,
  defaultCommandRunner,
  LocalDockerExecutor,
  listLocalDockerImages,
  type CommandRunner,
  type ExecutorContext,
} from "./runtimes/docker.ts";
import { materializeDockerBootstrapAssets } from "./runtimes/bootstrap-assets.ts";
import { loadBuiltinProjectDefinitions, packagedBuiltinProjectsDir, type BuiltinProjectDefinition } from "./builtin-projects/assets.ts";
import { createBuiltinProjectFolderProjection } from "./builtin-projects/catalog.ts";
import { DockerImageService } from "./docker-images.ts";
import { NodeAgentInstanceEventForwarder } from "./events.ts";
import { createThrottledResourceMetricsPublisher, DockerRuntimeMetricsCollector } from "./runtime-metrics.ts";
import { folderPlaces, listFolderPage, listFolderTree } from "./folders.ts";
import { nodeAgentStorePaths, type NodeAgentStorePaths } from "./persistence/paths.ts";
import { NodeAgentPersistenceMaintenance } from "./persistence/maintenance.ts";
import { acquireNodeAgentSingletonLock, defaultNodeAgentSingletonLockPath } from "./process/singleton-lock.ts";
import type { TerminalCommandRunner } from "@task-handoff/runtime-shared/process/terminal-command-runner";
import { nodeAgentIpcEndpoint, nodeAgentIpcPath, prepareNodeAgentIpcPath } from "@task-handoff/runtime-shared/transport/node-agent-ipc";
import { RuntimeArtifactResolver, type ResolvedRuntimeArtifact } from "./runtime-artifacts.ts";
import { resolveBundledRuntimeArtifact, resolvePublishedRuntimeArtifact, type PublishedRuntimeArtifact } from "./runtime-release-source.ts";
import { RuntimeConvergenceCoordinator, instanceGitPreparationPending, instanceImagePreparationPending, reportedVersion } from "./runtime-convergence.ts";
import {
  NodeAgentState,
  runtimeUsesManagedArtifacts,
  type DefaultWorkspaceInstanceInitializationResult,
} from "./state.ts";
import { ConfigSyncPrimaryFolderSchema } from "@task-handoff/protocol/config-sync";
import { registerNodeModelRoutes } from "./models/routes.ts";
import { NodeModelRelaySettings, registerNodeModelRelaySettingsRoutes } from "./models/relay-settings.ts";
import { NodeModelRelayResolver, parseModelRelayRoutePathname } from "./models/relay-routes.ts";
import { createModelRelayAdapters } from "./models/relay/adapters/index.ts";
import { ModelRelayService } from "./models/relay/server.ts";
import type { InstancePrivateModelCatalog } from "./models/private-catalog.ts";
import { registerNodeGitCredentialRoutes } from "./git-credentials/routes.ts";
import { registerNodeStoryRoutes } from "./stories/routes.ts";
import { registerSessionTriggerSourceAuthorizationRoutes } from "./session-trigger-source-authorization.ts";
import { ThMiniAppService } from "./th-mini-apps/service.ts";
import { registerThMiniAppRoutes } from "./th-mini-apps/routes.ts";
import { createThMiniAppEventPublisher } from "./th-mini-apps/events.ts";
import { ThMiniAppDebugService } from "./th-mini-apps/debug-service.ts";
import { thMiniAppDebugFeatureEnabled } from "./runtimes/runtime-feature-environment.ts";
import { registerNodeAgentDefinitionRoutes, registerNodeAgentOrchestrationRoutes, registerNodeAgentRunRoutes, registerNodeStoryAgentEntryRoutes } from "./agents/routes.ts";
import { AgentDefinitionService } from "./agents/service.ts";
import { AgentOrchestrationService } from "./agents/orchestration-service.ts";
import { AgentRunService } from "./agents/run-service.ts";
import { AgentRunCoordinator } from "./agents/run-coordinator.ts";
import { AgentRunMemberSessionClient } from "./agents/member-session-client.ts";
import { AgentRunSharedSpaceService } from "./agents/agent-run-shared-space.ts";
import { DockerAgentRunStorage } from "./agents/docker-agent-run-storage.ts";
import { WorkspaceMaterializerRegistry } from "./agents/workspace-materializer.ts";
import { StoryAgentEntryService } from "./agents/story-entry-service.ts";
import { NodeStoryStore } from "./stories/store.ts";
import { StoryAutomationStore } from "./stories/automation-store.ts";
import { StoryCommandService } from "./stories/command-service.ts";
import { StoryScheduler } from "./stories/scheduler.ts";
import { StoryToolPolicyService } from "./stories/tool-policy-service.ts";
import { StoryToolPolicyInvalidationNotifier } from "./stories/tool-policy-invalidation.ts";
import { StoryActionExecutionService } from "./stories/action-execution-service.ts";
import { StoryAiSessionReadService } from "./stories/ai-session-read-service.ts";
import { StoryContextSettingsService } from "./stories/context-settings-service.ts";
import { StoryContextResolutionService } from "./stories/story-context-resolution-service.ts";
import { StoryAiSessionCloseService } from "./stories/ai-session-close-service.ts";
import { StoryDecisionCommandService } from "./stories/decision-service.ts";
import { openNodeAgentDatabase } from "./persistence/database.ts";
import { NodeNotificationStore } from "./notifications/store.ts";
import { createNodeNotifications, registerNotificationRoutes } from "./notifications/routes.ts";
import { createNodeAgentRepository } from "./persistence/repository.ts";
import { InstanceIdleSessionRetentionCoordinator, StoryIdleSessionRetentionCoordinator } from "./stories/idle-retention.ts";
import { AssistantStoryService, type AssistantStoryInitializationResult } from "./stories/assistant-service.ts";
import { resolveAssistantWorkspacePath } from "./assistant-workspace.ts";
import { AssistantProfileManager, resolveAssistantProfileBaselineDir } from "./assistant-profile/manager.ts";
import { StoryChangedEventType, StoryDecisionChangedEventType } from "@task-handoff/protocol/stories";
import { AssistantStoryChangedEventType } from "@task-handoff/protocol/assistant-stories";
import { registerRuntimeRoutes } from "./runtimes/routes.ts";
import { registerInstanceManagementRoutes } from "./instances/routes.ts";
import { mergeControlledInstanceConfig } from "./instances/config-patch.ts";
import { assertCodexBuiltinProviderTransition } from "./instances/codex-builtin-provider.ts";
import { registerInstanceLifecycleRoutes } from "./instances/lifecycle-routes.ts";
import { InstanceImageProvisioningController } from "./instances/image-provisioning.ts";
import { InstanceGitWorkspaceProvisioningController } from "./instances/git-provisioning.ts";
import { InstanceOperationGate } from "./instances/instance-operation-gate.ts";
import { syncAiSessionNextInputSuggestionSettings as syncAiSessionNextInputSuggestionSettingsRequest } from "./instances/ai-session-next-input-settings.ts";
import { EnvironmentTemplateService } from "./environment-templates/service.ts";
import { registerEnvironmentTemplateRoutes } from "./environment-templates/routes.ts";
import {
  createInstanceProxyMetrics,
  registerInstanceProxyRoutes,
} from "./instances/proxy-routes.ts";
import { browserControlIdentityHeaders } from "./instances/browser-control-proxy-headers.ts";
import { AI_SESSION_SENDER_CONTROL_PLANE_HEADER, isAiSessionSenderControlPlanePath } from "@task-handoff/protocol/ai-sessions";
import { trustedAiSessionSenderControlPlaneId } from "./instances/ai-session-sender.ts";
import { registerThctlInstanceConnectionRoutes } from "./instances/thctl-instance-connection-routes.ts";
import { THCTL_APP_ID, ThctlManagedAppConvergence } from "./instances/thctl-managed-app-convergence.ts";
import { resolveAuthoritativeInstanceWeb, nodeLocalInstanceWebBase } from "./instance-target.ts";
import {
  allocateNodeAgentExternalListener,
  NodeAgentExternalListenerManager,
  registerExternalListenerSettingsRoutes,
} from "./external-listener-manager.ts";
import { NodeAgentPairedHmacVerifier } from "./identity/hmac-verifier.ts";
import { NodeAgentIdentityService } from "./identity/service.ts";
import { startCloudNodeInstallClaim, startNodeInstallClaim } from "./identity/install-client.ts";
import { registerNodeAgentIdentityRoutes } from "./identity/routes.ts";
import { NodeUpdateController, registerNodeUpdateRoutes } from "./node-update-controller.ts";
import { NODE_AGENT_RELEASE_OBSERVED_EVENT, NODE_AGENT_UPDATE_COMMITTED_EVENT } from "@task-handoff/protocol/node-agent-updates";
import { NodeAgentRecoverySupervisor } from "./recovery-supervisor.ts";
import { RuntimeAvailabilityMonitor, runtimeAvailabilityIntervalMs } from "./runtime-availability.ts";
import { connectReverseTunnel } from "./reverse-tunnel/client.ts";
import { createReverseTunnelManager } from "./reverse-tunnel/manager.ts";
import { NodeAgentCloudRelayClient } from "./cloud-relay/client.ts";
import { registerNodeAgentCloudRelayRoutes } from "./cloud-relay/routes.ts";
import {
  NODE_AGENT_CONTROL_PLANE_TRUST_CHANGED_EVENT_TYPE,
  type NodeAgentControlPlaneTrustChangedEvent,
} from "@task-handoff/protocol/node-agent-control-plane-trust";
import { resolveCloudDiscovery, type CloudDiscovery } from "../../../shared/cloud-environments.cjs";
import {
  DockerRuntimeAdapter,
  RuntimeAdapterRegistry,
  finalComputerPlatform,
  isManagedRuntimeAdapter,
  type ManagedRuntimeAdapter,
} from "./runtimes/adapters.ts";
import {
  LocalhostRuntimeAdapter,
  configuredLocalControlledCommand,
} from "./runtimes/local-adapter.ts";
import { WslRuntimeAdapter } from "./runtimes/wsl-adapter.ts";
import { WslExecutor } from "./runtimes/wsl-executor.ts";
import { WSL_UNIT_NAME } from "./runtimes/wsl-lifecycle.ts";
import {
  WslDistroIndexStore,
  WslDistroProvisioner,
  defaultWslBaseTemplateSourceDirs,
} from "./runtimes/wsl-provisioning.ts";
import { WslSessionSupervisor } from "./runtimes/wsl-session-supervisor.ts";
import { WslGitWorkspaceProvisioner } from "./runtimes/wsl-git-provisioning.ts";
import {
  bootstrapExternalListener,
  createRuntimeSettingsFile,
} from "./runtime-settings.ts";
import {
  desiredControlledInstanceVersion,
  runtimeVersionStateForActual,
} from "./runtime-version-state.ts";

export { mergeRuntimeLifecycleResult } from "./instance-lifecycle-state.ts";
export { runtimeVersionStateForActual } from "./runtime-version-state.ts";
export { NodeAgentExternalListenerManager } from "./external-listener-manager.ts";
export { LocalhostRuntimeAdapter } from "./runtimes/local-adapter.ts";
export { resolvedDockerImageUpdatePatch } from "./instances/image-provisioning.ts";
export { connectReverseTunnel, createReverseTunnelManager };

declare module "fastify" {
  interface FastifyInstance {
    nodeAgentState?: NodeAgentState;
    nodeAgentIdentityService?: NodeAgentIdentityService;
    nodeAgentEventForwarder?: NodeAgentInstanceEventForwarder;
    nodeAgentRuntimeMetrics?: DockerRuntimeMetricsCollector;
    nodeAgentReverseTunnels?: ReturnType<typeof createReverseTunnelManager>;
    nodeAgentCloudRelay?: NodeAgentCloudRelayClient;
    nodeAgentListenerManager?: NodeAgentExternalListenerManager;
    nodeAgentEnsureDefaultWorkspaceInstance?: () => DefaultWorkspaceInstanceInitializationResult;
    nodeAgentEnsureDefaultAssistant?: (defaultInstanceId?: string) => Promise<AssistantStoryInitializationResult>;
    nodeAgentAssistantProfile?: AssistantProfileManager;
    nodeAgentRestoreManagedInstances?: () => Promise<void>;
    nodeAgentRecoverManagedInstances?: () => Promise<void>;
    nodeAgentStartRecoverySupervisor?: () => void;
    nodeAgentStartRuntimeAvailabilityMonitor?: () => void;
    nodeAgentStartWslSessionSupervisor?: () => void;
    nodeAgentPrefetchWslBaseTemplate?: () => Promise<void>;
    nodeAgentResolveInstanceNodeAgentUrl?: (instance: ControlledInstance) => Promise<string>;
    nodeAgentModelRelay?: ModelRelayService;
  }

  interface FastifyRequest {
    nodeAgentAuthKeyId?: string;
    nodeAgentLocalManagerAuth?: boolean;
  }
}

const AUTO_IMPORT_AGENT_CONFIG_PRESETS = ["codex", "claude"] as const;
const DEFAULT_AUTO_IMPORT_AGENT_CONFIG_TIMEOUT_MS = 5_000;
const ACTIVE_LOG_MAINTENANCE_INTERVAL_MS = 60_000;
const CONTROL_PLANE_TRUST_SWEEP_INTERVAL_MS = 15_000;
const DEFAULT_STORY_DRAIN_DIAGNOSTIC_MS = 30_000;
const NODE_AGENT_PROCESS_START_IDENTITY = processStartIdentity(process.pid);
// Container IPC is a separate trust boundary from the full-access local control socket.
const containerIpcRequests = new WeakSet<http.IncomingMessage>();

function optionalEnv(name: string) {
  const value = process.env[name]?.trim();
  return value || undefined;
}

function buildInfo(component: BuildInfo["component"]): BuildInfo {
  return {
    component,
    packageName: component === "node-agent" ? "@task-handoff/node-agent" : undefined,
    packageVersion: desiredControlledInstanceVersion(),
    protocolVersion: CONTROL_PLANE_PROTOCOL_VERSION,
    buildId: optionalEnv("TASK_HANDOFF_BUILD_ID"),
    builtAt: optionalEnv("TASK_HANDOFF_BUILT_AT"),
    gitCommit: optionalEnv("TASK_HANDOFF_GIT_COMMIT"),
    imageRef: optionalEnv("TASK_HANDOFF_IMAGE_REF"),
    imageDigest: optionalEnv("TASK_HANDOFF_IMAGE_DIGEST"),
  };
}

export type CreateNodeAgentAppOptions = {
  token?: string;
  remoteSecret?: string;
  remoteKeyId?: string;
  connectionMode?: "local-ipc" | "local-loopback";
  ipcPath?: string;
  containerIpcPath?: string;
  port?: number | string;
  containerUrl?: string;
  nodeId?: string;
  dataDir?: string;
  logger?: FastifyServerOptions["logger"];
  dockerCommandRunner?: CommandRunner;
  dockerTerminalCommandRunner?: TerminalCommandRunner;
  updateCommandRunner?: CommandRunner;
  /** Test-only managed-update capability override. */
  managedUpdateSupport?: (selection: { packageName: string; installPrefix: string }) => { supported: boolean; reason?: string };
  fetchImpl?: typeof fetch;
  /** Test-only Relay /probe injection; ordinary Cloud API calls keep using fetchImpl. */
  relayProbeFetch?: typeof fetch;
  cloudDiscovery?: CloudDiscovery;
  discoveryCachePath?: string;
  /** Test-only Relay socket injection for the cloud relay client. */
  webSocket?: typeof import("ws").default;
  /** Test-only Node Relay control socket injection; false disables wake events. */
  cloudRelayControlWebSocket?: typeof import("ws").default | false;
  /** Test-only override for the lifecycle liveness coalescing window. */
  instanceLifecycleHeartbeatIntervalMs?: number;
  /** Test-only override for the Relay attach acknowledgement timeout. */
  cloudRelayAttachTimeoutMs?: number;
  platform?: NodeJS.Platform;
  arch?: NodeJS.Architecture;
  /** Test-only built-in project catalog override. Production always reads the shipped bundle. */
  builtinProjectsDir?: string;
  /** Test-only assistant workspace override. Production uses the config-root th-assistant directory. */
  assistantWorkspacePath?: string;
  /** Test-only assistant profile bundle override. Production reads the shipped node-agent baseline. */
  assistantProfileDir?: string;
  /** Test-only assistant profile distribution override. */
  assistantProfileUrl?: string;
  assistantProfileRefreshIntervalMs?: number;
  assistantProfileInitialDelayMs?: number;
  /** Test-only lock-path injection. Production always uses the host-user global lock. */
  localControlledInstanceLockPath?: string;
  resolveRuntimeArtifactRelease?: (version: string, platform: string, arch: string) => Promise<PublishedRuntimeArtifact>;
  resolveRuntimeArtifact?: (version: string, platform: string, arch: string) => Promise<ResolvedRuntimeArtifact>;
};

export type RunNodeAgentServerOptions = CreateNodeAgentAppOptions & {
  host: string;
  port: number;
  controlPlaneTunnelUrl?: string;
};

function installGracefulShutdown(app: Awaited<ReturnType<typeof createNodeAgentApp>>, cleanup?: () => void) {
  let closing = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (closing) {
      return;
    }
    closing = true;
    cleanup?.();
    try {
      await app.close();
    } finally {
      process.exitCode = signal ? 0 : process.exitCode;
    }
  };
  const onSigint = () => {
    void shutdown("SIGINT");
  };
  const onSigterm = () => {
    void shutdown("SIGTERM");
  };
  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);
  app.addHook("onClose", async () => {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
  });
}

function errorPayload(error: unknown) {
  if (error instanceof z.ZodError) {
    return {
      statusCode: 400,
      code: "VALIDATION_ERROR",
      message: error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; "),
      details: {
        issues: error.issues.map((issue) => ({
          path: issue.path.map(String),
          code: issue.code,
          message: issue.message,
        })),
      },
    };
  }
  const record = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
  return {
    statusCode: typeof record.statusCode === "number" ? record.statusCode : 500,
    code: typeof record.code === "string" ? record.code : "NODE_AGENT_ERROR",
    message: error instanceof Error ? error.message : String(error),
    ...(record.details && typeof record.details === "object" && !Array.isArray(record.details) ? { details: record.details } : {}),
    ...(typeof record.retryable === "boolean" ? { retryable: record.retryable } : {}),
  };
}

function bearerToken(headers: Record<string, unknown>) {
  const authorization = headers.authorization;
  return typeof authorization === "string" && authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length).trim() : undefined;
}

function isLoopbackAddress(value: unknown) {
  if (typeof value !== "string") {
    return false;
  }
  const address = value.trim().toLowerCase();
  return address === "localhost" || address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function isLocalStaticKeyConnection(request: { ip?: string; socket: { remoteAddress?: string; remoteFamily?: string } }) {
  return isLoopbackAddress(request.ip)
    || isLoopbackAddress(request.socket.remoteAddress)
    || (!request.ip && !request.socket.remoteAddress && !request.socket.remoteFamily);
}

function isUnixSocketRequest(request: { ip?: string; socket: { remoteAddress?: string; remoteFamily?: string } }) {
  return !request.ip
    && !request.socket.remoteAddress
    && !request.socket.remoteFamily;
}

function isInstanceReportRoute(url: string, method: string) {
  const path = url.split("?")[0];
  return /^\/api\/node-agent\/instances\/[^/]+\/(register|heartbeat|capabilities|config-sync-root)$/.test(path)
    || (method === "POST" && /^\/api\/node-agent\/instances\/[^/]+\/ai-sessions\/[^/]+\/notifications$/.test(path))
    || /^\/api\/node-agent\/instances\/[^/]+\/session-trigger-agent-tools\/authorize$/.test(path)
    || /^\/api\/node-agent\/instances\/[^/]+\/git-credentials\//.test(path)
    || /^\/api\/node-agent\/instances\/[^/]+\/stories\/[^/]+\/context\/resolve$/.test(path)
    || /^\/api\/node-agent\/instances\/[^/]+\/assistant-story-policy$/.test(path)
    || /^\/api\/node-agent\/instances\/[^/]+\/story-agent-tools$/.test(path)
    || /^\/api\/node-agent\/instances\/[^/]+\/instance-agent-tools$/.test(path)
    || /^\/api\/node-agent\/instances\/[^/]+\/ai-sessions\/[^/]+\/th-mini-app-agent-tools\/[^/]+$/.test(path)
    || /^\/api\/node-agent\/instances\/[^/]+\/ai-sessions\/[^/]+\/story-agent-tools$/.test(path)
    || /^\/api\/node-agent\/instances\/[^/]+\/ai-sessions\/[^/]+\/story-agent-tools\/[^/]+$/.test(path)
    || /^\/api\/node-agent\/instances\/[^/]+\/ai-sessions\/[^/]+\/agent-runs$/.test(path)
    || /^\/api\/node-agent\/agent-runs\/[^/]+\/members\/[^/]+\/ai-sessions\/[^/]+\/agent-runs$/.test(path)
    || /^\/api\/node-agent\/instances\/[^/]+\/ai-sessions\/[^/]+\/story-content(?:\/|$)/.test(path);
}

function isPairingCompleteRoute(url: string) {
  return url.split("?")[0] === "/api/node-agent/pairing/complete";
}

function isPairingSelfRevokeRoute(url: string) {
  return url.split("?")[0] === "/api/node-agent/pairing/current";
}


function envFlag(value: string | undefined) {
  return ["1", "true", "yes", "on"].includes(String(value || "").trim().toLowerCase());
}

function nodeAgentDiagnosticLogsEnabled() {
  return envFlag(process.env.TASK_HANDOFF_DIAGNOSTIC_LOGS);
}

/** Runtime adapters report their availability detail inside runtime capabilities. */
function runtimeDaemonError(runtime: NodeRuntime) {
  const capabilities = runtime.capabilities as Record<string, unknown> | undefined;
  // 每个 runtime 类型把自己的在线/离线诊断放在同名子域（docker → `daemon`，wsl → `wsl`）。
  for (const domain of ["daemon", "wsl"]) {
    const value = capabilities?.[domain];
    if (!value || typeof value !== "object") continue;
    const error = (value as Record<string, unknown>).error;
    if (typeof error === "string" && error.trim()) return error;
  }
  return undefined;
}

type ResolveInstanceWeb = (instance: ControlledInstance) => Promise<string>;

async function probeInstanceEndpoint(fetchImpl: typeof fetch, instance: ControlledInstance, resolveInstanceWeb: ResolveInstanceWeb) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2_000);
  try {
    const response = await fetchImpl(`${await resolveInstanceWeb(instance)}/api/health`, { signal: controller.signal });
    return response.ok ? "reachable" as const : "endpoint-unreachable" as const;
  } catch {
    return "endpoint-unreachable" as const;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchWithTimeout(fetchImpl: typeof fetch, url: string, init: RequestInit, timeoutMs: number) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

export async function syncControlledInstanceNodeAgentConnection(
  fetchImpl: typeof fetch,
  instance: ControlledInstance,
  nodeAgentUrl: string,
  resolveInstanceWeb: ResolveInstanceWeb = async (value) => nodeLocalInstanceWebBase(value),
) {
  if (!instance.registrationToken) return "unavailable" as const;
  const input = UpdateControlledInstanceNodeAgentConnectionSchema.parse({ nodeAgentUrl });
  const response = await fetchWithTimeout(fetchImpl, `${await resolveInstanceWeb(instance)}/api/internal/node-agent-connection`, {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${instance.registrationToken}`,
    },
    body: JSON.stringify(input),
  }, 5_000);
  // Compatibility for older controlled instances: endpoint updates are additive.
  if (response.status === 404) return "unsupported" as const;
  if (!response.ok) {
    throw Object.assign(new Error(`Controlled instance rejected the node-agent connection update (HTTP ${response.status}).`), {
      code: "NODE_AGENT_CONNECTION_UPDATE_FAILED",
      statusCode: response.status,
    });
  }
  return "applied" as const;
}

/**
 * Loads the built-in project catalog shipped with this node agent. The catalog
 * is static for the process lifetime, so a missing or invalid bundle degrades to
 * a diagnostic without built-in folders instead of failing node-agent startup.
 */
function loadBuiltinProjectsForApp(loggers: NodeAgentLifecycleLoggers, sourceDir?: string): BuiltinProjectDefinition[] | undefined {
  const catalogDir = sourceDir ?? packagedBuiltinProjectsDir();
  try {
    const definitions = loadBuiltinProjectDefinitions(catalogDir);
    if (definitions.length) return definitions;
    loggers.diagnostic({ sourceDir: catalogDir }, "node agent built-in project catalog is empty");
  } catch (error) {
    loggers.diagnostic({
      sourceDir: catalogDir,
      error: error instanceof Error ? error.message : String(error),
    }, "node agent built-in project catalog unavailable");
  }
  return undefined;
}

export async function autoImportAgentConfig(fetchImpl: typeof fetch, instance: ControlledInstance, action: "start" | "restart", loggers: NodeAgentLifecycleLoggers, resolveInstanceWeb: ResolveInstanceWeb) {
  if (!instance.config.autoImportAgentConfigs || (instance.runtime?.kind === "local" && !instanceProjectFolderSource(instance))) {
    loggers.diagnostic({ instanceId: instance.id, action }, "node instance config auto-import skipped");
    return;
  }
  if (instance.targetStatus !== "reachable") {
    return;
  }
  const instanceBase = await resolveInstanceWeb(instance);
  const timeoutMs = Number(process.env.TASK_HANDOFF_CONFIG_AUTO_IMPORT_TIMEOUT_MS || DEFAULT_AUTO_IMPORT_AGENT_CONFIG_TIMEOUT_MS);
  for (const preset of AUTO_IMPORT_AGENT_CONFIG_PRESETS) {
    try {
      const response = await fetchWithTimeout(fetchImpl, `${instanceBase}/api/config-sync/import/${encodeURIComponent(preset)}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      }, Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_AUTO_IMPORT_AGENT_CONFIG_TIMEOUT_MS);
      if (!response.ok) {
        loggers.warn({ instanceId: instance.id, action, preset, statusCode: response.status }, "node instance config auto-import failed");
        continue;
      }
      loggers.diagnostic({ instanceId: instance.id, action, preset }, "node instance config auto-import completed");
    } catch (error) {
      loggers.warn({ instanceId: instance.id, action, preset, error: error instanceof Error ? error.message : String(error) }, "node instance config auto-import failed");
    }
  }
}

export async function syncAssignedModelEnvironment(
  fetchImpl: typeof fetch,
  state: NodeAgentState,
  instanceId: string,
  warn?: (data: Record<string, unknown>, message: string) => void,
  resolveInstanceWeb: ResolveInstanceWeb = async (instance) => nodeLocalInstanceWebBase(instance),
) {
  const instance = state.requireInstance(instanceId);
  const modelEnvironment = state.resolvedAssignedModelEnvironment(instanceId);
  const modelCatalog = state.modelRegistry.privateCatalog(instanceId);
  state.materializeInstancePrivateConfig(instance, modelEnvironment);
  if (instance.runtime?.kind === "kubernetes"
    && (instance.status !== "running" || instance.targetStatus !== "reachable")) return false;
  // Materializing the private config is what applies a model change on the next
  // instance start. The live push instead makes the instance rebuild its shared
  // codex/opencode app-server, so it is withheld while sessions are bound to that
  // process: a model change on a busy instance is answered with an instance
  // restart, never by tearing down sessions someone else is running.
  const boundSessionCount = instance.aiSessions?.sessions?.length ?? 0;
  const runningSessionCount = instance.aiSessions?.runningCount ?? 0;
  if (boundSessionCount > 0 || runningSessionCount > 0) {
    warn?.({
      instanceId,
      reason: "sessions-bound",
      boundSessionCount,
      runningSessionCount,
    }, "node instance model environment live sync deferred");
    return false;
  }
  // Materializing the private config to disk is not enough: the running instance
  // keeps its own in-memory catalog, so a skipped live push leaves it resolving
  // models against a stale catalog while AI session resume/send reports those
  // models as removed. Always attempt the push; status only affects reachability.
  let instanceBase: string;
  try {
    instanceBase = await resolveInstanceWeb(instance);
  } catch (error) {
    warn?.({
      instanceId,
      error: error instanceof Error ? error.message : String(error),
    }, "node instance model environment live sync deferred");
    return false;
  }
  let response: Response;
  try {
    response = await fetchWithTimeout(fetchImpl, `${instanceBase}/api/internal/model-environment`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${instance.registrationToken}`,
      },
      body: JSON.stringify(modelEnvironment),
    }, DEFAULT_AUTO_IMPORT_AGENT_CONFIG_TIMEOUT_MS);
  } catch (error) {
    warn?.({
      instanceId,
      targetWeb: instance.target.web,
      error: error instanceof Error ? error.message : String(error),
    }, "node instance model environment live sync deferred");
    return false;
  }
  if (!response.ok) {
    warn?.({
      instanceId,
      targetWeb: instance.target.web,
      statusCode: response.status,
    }, "node instance model environment live sync deferred");
    return false;
  }
  // The environment push alone is not convergence for instances that resolve
  // models from the private catalog: a rejected catalog push leaves the running
  // process on the snapshot it started with, so report it as unsynced and let
  // the caller retry instead of claiming the instance was updated.
  return await pushInstancePrivateModelCatalog(fetchImpl, instanceBase, instance, modelCatalog, warn);
}

async function readInstanceModelCatalogDiagnostic(
  fetchImpl: typeof fetch,
  instanceBase: string,
  registrationToken: string,
) {
  try {
    const response = await fetchWithTimeout(fetchImpl, `${instanceBase}/api/internal/model-catalog`, {
      headers: { authorization: `Bearer ${registrationToken}` },
    }, DEFAULT_AUTO_IMPORT_AGENT_CONFIG_TIMEOUT_MS);
    if (!response.ok) return undefined;
    const payload = await response.json() as {
      data?: { source?: unknown; loadedAt?: unknown; catalog?: { entities?: Array<{ id?: unknown }> } | null };
    };
    const entities = payload.data?.catalog?.entities;
    return {
      source: typeof payload.data?.source === "string" ? payload.data.source : undefined,
      loadedAt: typeof payload.data?.loadedAt === "string" ? payload.data.loadedAt : undefined,
      modelEntityIds: Array.isArray(entities)
        ? entities.map((entity) => typeof entity?.id === "string" ? entity.id : "unknown")
        : undefined,
    };
  } catch {
    return undefined;
  }
}

async function pushInstancePrivateModelCatalog(
  fetchImpl: typeof fetch,
  instanceBase: string,
  instance: ControlledInstance,
  modelCatalog: InstancePrivateModelCatalog,
  warn?: (data: Record<string, unknown>, message: string) => void,
) {
  let response: Response;
  try {
    response = await fetchWithTimeout(fetchImpl, `${instanceBase}/api/internal/model-catalog`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${instance.registrationToken}`,
      },
      body: JSON.stringify(modelCatalog),
    }, DEFAULT_AUTO_IMPORT_AGENT_CONFIG_TIMEOUT_MS);
  } catch (error) {
    warn?.({ instanceId: instance.id, error: error instanceof Error ? error.message : String(error) }, "node instance model catalog live sync deferred");
    return false;
  }
  if (response.ok) return true;
  const diagnostic = await readInstanceModelCatalogDiagnostic(fetchImpl, instanceBase, instance.registrationToken);
  warn?.({
    instanceId: instance.id,
    statusCode: response.status,
    assignedModelEntityIds: modelCatalog.entities.map((entity) => entity.id),
    instanceModelEntityIds: diagnostic?.modelEntityIds,
    instanceModelCatalogSource: diagnostic?.source,
    instanceModelCatalogLoadedAt: diagnostic?.loadedAt,
  }, "node instance model catalog live sync deferred");
  return false;
}

/**
 * A running instance resolves models against the catalog its process loaded at
 * startup, and that startup snapshot is materialized before the instance
 * declares the capabilities the relay projection needs. A first start can
 * therefore freeze a catalog the assignment has already outgrown, and writing
 * the private config again cannot heal it.
 *
 * Healing it means pushing a new model environment, and a controlled instance
 * answers a changed environment by tearing down its shared codex/opencode
 * app-server, which every bound AI session runs inside. Convergence is therefore
 * restricted to the window where that cannot disturb anyone: a process this node
 * agent started itself, before the instance reports anything bound to it. Model
 * changes outside that window keep following the product rule that they apply on
 * an instance restart.
 */
export function createAssignedModelEnvironmentConvergence(
  syncAssignedModelEnvironment: (instanceId: string) => Promise<boolean>,
  warn: (data: Record<string, unknown>, message: string) => void,
) {
  // instanceId -> the process incarnation that was live before this start. Only a
  // replacement process still has a startup snapshot worth correcting.
  const pendingStarts = new Map<string, string>();
  const boundSessions = (instance: ControlledInstance) => instance.aiSessions?.sessions?.length ?? 0;
  const runningSessions = (instance: ControlledInstance) => instance.aiSessions?.runningCount ?? 0;
  return {
    /** Arms convergence for the process this start or restart is about to create. */
    arm(instance: Pick<ControlledInstance, "id" | "processIncarnationId">) {
      pendingStarts.set(instance.id, instance.processIncarnationId || "");
    },
    /**
     * Converges an armed instance. A registration carries no session snapshot of
     * its own, so the idle check runs on the heartbeat that follows it, and a
     * process that already has sessions bound is left for an instance restart
     * instead of being torn down underneath them.
     */
    async converge(instance: ControlledInstance, report: "register" | "heartbeat") {
      const startedFrom = pendingStarts.get(instance.id);
      if (startedFrom === undefined) return;
      if ((instance.processIncarnationId || "") === startedFrom) {
        // The instance kept its process, so no startup snapshot needs correcting.
        pendingStarts.delete(instance.id);
        return;
      }
      if (report !== "heartbeat") return;
      if (boundSessions(instance) > 0 || runningSessions(instance) > 0) {
        pendingStarts.delete(instance.id);
        warn({
          instanceId: instance.id,
          reason: "sessions-bound",
          boundSessionCount: boundSessions(instance),
          runningSessionCount: runningSessions(instance),
        }, "node instance model environment convergence abandoned");
        return;
      }
      try {
        if (await syncAssignedModelEnvironment(instance.id)) pendingStarts.delete(instance.id);
      } catch (error) {
        warn({
          instanceId: instance.id,
          error: error instanceof Error ? error.message : String(error),
        }, "node instance model environment convergence deferred");
      }
    },
  };
}

function appSessionsFromCrossVersionSnapshot(payload: unknown) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  const data = (payload as Record<string, unknown>).data;
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return [];
  const snapshot = (data as Record<string, unknown>).snapshot;
  const source = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) ? snapshot : data;
  const sessions = (source as Record<string, unknown>).sessions;
  return Array.isArray(sessions) ? sessions : [];
}

export async function requestRuntimeAppSessionDrain(fetchImpl: typeof fetch, instance: ControlledInstance, resolveInstanceWeb: ResolveInstanceWeb = async (value) => nodeLocalInstanceWebBase(value)) {
  const instanceBase = await resolveInstanceWeb(instance);
  if (instance.registrationToken) {
    const internalResponse = await fetchWithTimeout(fetchImpl, `${instanceBase}/api/internal/node-agent/drain`, {
      method: "POST",
      headers: { authorization: `Bearer ${instance.registrationToken}` },
    }, 10_000);
    if (internalResponse.ok) {
      return { requested: instance.apps.runningCount, failures: [] as Array<{ sessionId: string; error: string }> };
    }
  }
  const listResponse = await fetchWithTimeout(fetchImpl, `${instanceBase}/api/apps/sessions`, {
    method: "GET",
    headers: { "cache-control": "no-cache" },
  }, 5_000);
  if (!listResponse.ok) {
    throw new Error(`Could not list app sessions for runtime drain (HTTP ${listResponse.status}).`);
  }
  const sessions = appSessionsFromCrossVersionSnapshot(await listResponse.json());
  const runningSessionIds = sessions.flatMap((session) => {
    if (!session || typeof session !== "object" || Array.isArray(session)) return [];
    const record = session as Record<string, unknown>;
    return record.status === "running" && typeof record.id === "string" && record.id ? [record.id] : [];
  });
  const results = await Promise.all(runningSessionIds.map(async (sessionId) => {
    try {
      const response = await fetchWithTimeout(fetchImpl, `${instanceBase}/api/apps/sessions/${encodeURIComponent(sessionId)}/stop`, {
        method: "POST",
      }, 5_000);
      return response.ok ? undefined : { sessionId, error: `HTTP ${response.status}` };
    } catch (error) {
      return { sessionId, error: error instanceof Error ? error.message : String(error) };
    }
  }));
  return {
    requested: runningSessionIds.length,
    failures: results.filter((result): result is { sessionId: string; error: string } => Boolean(result)),
  };
}

export async function releaseRuntimeAppSessionDrain(fetchImpl: typeof fetch, instance: ControlledInstance, resolveInstanceWeb: ResolveInstanceWeb = async (value) => nodeLocalInstanceWebBase(value)) {
  if (!instance.registrationToken) return false;
  const response = await fetchWithTimeout(fetchImpl, `${await resolveInstanceWeb(instance)}/api/internal/node-agent/resume`, {
    method: "POST",
    headers: { authorization: `Bearer ${instance.registrationToken}` },
  }, 5_000);
  return response.ok;
}


type NodeAgentDiagnosticLogger = (data: Record<string, unknown>, message: string) => void;
type NodeAgentLifecycleLoggers = {
  diagnostic: NodeAgentDiagnosticLogger;
  warn: NodeAgentDiagnosticLogger;
};


async function startNodeInstance(
  state: NodeAgentState,
  runtimeAdapters: RuntimeAdapterRegistry,
  fetchImpl: typeof fetch,
  id: string,
  loggers: NodeAgentLifecycleLoggers,
  resolveInstanceWeb: ResolveInstanceWeb,
  reason: "request" | "restore" | "update" | "image-ready" | "git-ready" = "request",
  signal?: AbortSignal,
) {
  const current = state.requireInstance(id);
  if (current.imageProvisioning && current.imageProvisioning.phase !== "ready" && state.requireRuntime(current.runtimeId).type === "docker") {
    loggers.diagnostic({ instanceId: id, action: "start", reason, runtimeId: current.runtimeId, imageId: current.imageSelection?.imageId, imagePhase: current.imageProvisioning.phase }, "node instance start queued until image provisioning completes");
    return state.controlledInstances.put(ControlledInstanceSchema.parse({
      ...current,
      status: "starting",
      updatedAt: now(),
    }));
  }
  if (current.source.type !== "local-folder" && instanceGitPreparationPending(current) && state.requireRuntime(current.runtimeId).type === "docker") {
    loggers.diagnostic({ instanceId: id, action: "start", reason, runtimeId: current.runtimeId, gitPhase: current.workspace.gitProvisioning?.phase }, "node instance start queued until git workspace provisioning completes");
    return state.controlledInstances.put(ControlledInstanceSchema.parse({
      ...current,
      status: "starting",
      updatedAt: now(),
    }));
  }
  loggers.diagnostic({ instanceId: id, action: "start", reason, runtimeId: current.runtimeId, imageId: current.imageSelection?.imageId }, "node instance start requested");
  const starting = state.applyInstanceLifecycle(id, { type: "start-requested" });
  const adapter = runtimeAdapters.forRuntime(state.requireRuntime(starting.runtimeId));
  const result = await adapter.start({ ...state.context(starting), signal });
  const observed = ControlledInstanceSchema.parse({
    ...starting,
    ...result,
    target: { ...starting.target, ...result.target },
    workspace: result.workspace ? { ...starting.workspace, error: undefined, ...result.workspace } : starting.workspace,
    runtime: result.runtime ? { ...starting.runtime, ...result.runtime } : starting.runtime,
    updatedAt: now(),
  });
  const runtimeType = state.requireRuntime(starting.runtimeId).type;
  const probedEndpointStatus = result.target?.web || runtimeType === "kubernetes"
    ? await probeInstanceEndpoint(fetchImpl, observed, resolveInstanceWeb)
    : "unknown" as const;
  if (runtimeType === "docker" && probedEndpointStatus === "reachable") {
    const nodeAgentUrl = await adapter.resolveNodeAgentUrl?.(state.context(observed)) || state.containerUrl;
    void syncControlledInstanceNodeAgentConnection(fetchImpl, observed, nodeAgentUrl, resolveInstanceWeb).then((syncStatus) => {
      loggers.diagnostic({ instanceId: id, action: "node-agent-connection.sync", reason, syncStatus, nodeAgentUrl }, "node instance connection endpoint synchronized");
    }).catch((error) => {
      loggers.warn({ instanceId: id, action: "node-agent-connection.sync", reason, error: error instanceof Error ? error.message : String(error) }, "node instance connection endpoint sync deferred");
    });
  }
  const stored = state.applyInstanceLifecycle(id, {
    type: "runtime-lifecycle-completed",
    baseline: starting,
    observation: {
      ...result,
      target: result.target ? { ...result.target, status: probedEndpointStatus } : undefined,
      workspace: result.workspace ? { error: undefined, ...result.workspace } : undefined,
      targetStatus: probedEndpointStatus,
      uiAccessStatus: probedEndpointStatus,
    },
  });
  loggers.diagnostic({ instanceId: id, action: "start", reason, status: stored.status, connectionStatus: stored.connectionStatus, targetStatus: stored.targetStatus, targetWeb: stored.target.web, containerName: stored.runtime.containerName }, "node instance start completed");
  return stored;
}


function isEmbeddedBrowserControlProxyPath(path: string) {
  return path.startsWith("/api/browser-control/");
}

export async function createNodeAgentApp(options: CreateNodeAgentAppOptions = {}) {
  const token = options.token || process.env.TASK_HANDOFF_NODE_AGENT_TOKEN;
  const port = Number(options.port || process.env.TASK_HANDOFF_NODE_AGENT_PORT || "8091");
  const endpoint = `http://127.0.0.1:${port}`;
  const containerUrl = options.containerUrl || process.env.TASK_HANDOFF_NODE_AGENT_CONTAINER_URL;
  const paths = nodeAgentStorePaths(options.dataDir);
  const cloudDiscovery = options.cloudDiscovery ?? resolveCloudDiscovery();
  const discoveryCachePath = options.discoveryCachePath ?? path.join(paths.dataDir, "cloud-discovery.json");
  const resolveDeployment = await loadKubernetesDeploymentConfig(paths.dataDir);
  const storyDatabase = await openNodeAgentDatabase(paths);
  try {
  const storyRepository = createNodeAgentRepository(storyDatabase);
  const persistedKubernetesProfile = storyRepository.topology.kubernetesProfile.get();
  const kubernetesDeployment = resolveDeployment?.(persistedKubernetesProfile?.profile);
  if (persistedKubernetesProfile && (!kubernetesDeployment || !storyRepository.access.readIdentity()?.nodeId)) {
    throw new Error("Persisted Kubernetes runtime requires its original node identity and private deployment profile.");
  }
  const remoteSecretOverride = options.remoteSecret || process.env.TASK_HANDOFF_NODE_AGENT_REMOTE_SECRET;
  const remoteKeyIdOverride = options.remoteKeyId || process.env.TASK_HANDOFF_NODE_AGENT_REMOTE_KEY_ID;
  const identity = new NodeAgentIdentityService(paths, storyRepository.access);
  const nodeId = identity.resolveNodeId(options.nodeId || process.env.TASK_HANDOFF_NODE_ID);
  const connectionMode = options.connectionMode || (process.env.TASK_HANDOFF_NODE_AGENT_CONNECTION_MODE === "local-ipc" ? "local-ipc" : "local-loopback");
  const ipcPath = options.ipcPath || process.env.TASK_HANDOFF_NODE_AGENT_IPC_PATH || nodeAgentIpcPath(paths.dataDir);
  const controlEndpoint = connectionMode === "local-ipc" ? nodeAgentIpcEndpoint(ipcPath) : endpoint;
  const platform = options.platform || process.platform;
  const arch = options.arch || process.arch;
  const state = new NodeAgentState(paths, nodeId, endpoint, containerUrl, port, platform, storyRepository, !kubernetesDeployment);
  const assistantWorkspacePath = resolveAssistantWorkspacePath(paths.dataDir, options.assistantWorkspacePath);
  state.node.connectionMode = connectionMode;
  state.node.controlEndpoint = controlEndpoint;
  state.node.endpoint = controlEndpoint;
  state.init();
  const kubernetesRuntime = kubernetesDeployment ? state.configureKubernetesRuntime(kubernetesDeployment.profile, kubernetesDeployment.agentClaimUid) : undefined;
  const stories = new NodeStoryStore(paths, nodeId, storyRepository);
  await stories.init();
  const storyToolPolicy = new StoryToolPolicyService(storyRepository);
  const storyAutomations = new StoryAutomationStore(storyRepository);
  await storyAutomations.init();
  const dockerCommandRunner = options.dockerCommandRunner || defaultCommandRunner;
  const dockerImageService = new DockerImageService(dockerCommandRunner, options.dockerTerminalCommandRunner);
  // New containers bind one node-owned directory inode so npm upgrades can update
  // bootstrap files in place. Existing containers retain their original bind and transport.
  const dockerBootstrapDir = materializeDockerBootstrapAssets(paths.dockerBootstrapDir);
  const dockerExecutor = new LocalDockerExecutor(dockerCommandRunner, {
    publishHost: "127.0.0.1",
    imageService: dockerImageService,
    terminalCommandRunner: options.dockerTerminalCommandRunner,
    launcherAssetsDir: dockerBootstrapDir,
    nodeAgentContainerIpcPath: options.containerIpcPath,
  });
  let recoverySupervisor!: NodeAgentRecoverySupervisor;
  // 成员表驱动（refactor-runtime-adapter-registry D1）：新增 runtime 只在这里注册一个成员。
  const runtimeAdapters = new RuntimeAdapterRegistry(kubernetesDeployment ? [] : [
    { type: "docker", adapter: new DockerRuntimeAdapter(dockerExecutor, dockerCommandRunner, platform, arch, [
      paths.instancePrivateConfigsDir, dockerBootstrapDir, ...(options.containerIpcPath ? [path.dirname(options.containerIpcPath)] : []),
    ]) },
    {
      type: "local",
      adapter: new LocalhostRuntimeAdapter(
        options.dockerCommandRunner || defaultCommandRunner,
        paths,
        () => state.localNodeAgentUrl,
        configuredLocalControlledCommand(),
        options.localControlledInstanceLockPath || process.env.TASK_HANDOFF_LOCAL_CONTROLLED_INSTANCE_LOCK_PATH,
        (event) => recoverySupervisor.handleUnexpectedLocalExit(
          event.instanceId,
          new Error(`Local controlled instance exited unexpectedly (pid=${event.pid ?? "unknown"}, code=${event.code ?? "none"}, signal=${event.signal ?? "none"}).`),
        ),
        (error, event) => app.log.error({ error, instanceId: event.instanceId, pid: event.pid }, "local controlled instance exit recovery failed"),
      ),
    },
  ]);
  // D14：`wsl` runtime 只在 win32 且节点级开关已开启（state.init 已发布 builtin 记录）时注册成员。
  // 关闭时既不发布也不注册，旧 Control Plane 不会因闭合枚举让 `/runtimes` 整表失败。
  const wslExecutor = state.nodeRuntimes.get("runtime_wsl_host") ? new WslExecutor({ platform }) : undefined;
  const wslIndex = new WslDistroIndexStore(paths.wslDistroIndexPath);
  const wslProvisioner = wslExecutor
    ? new WslDistroProvisioner({
      executor: wslExecutor,
      nodeId,
      distroRoot: paths.wslDistrosDir,
      baseTemplateCacheDir: paths.wslBaseTemplateCacheDir,
      index: wslIndex,
      baseTemplateSourceDirs: defaultWslBaseTemplateSourceDirs(),
      // Docker 式拉取（10.8）：以本节点的发布版本为锚，本地没有该版本时从发布通道取 base 模板。
      expectedBaseTemplateVersion: desiredControlledInstanceVersion(),
      expectedArch: arch,
      fetchImpl: options.fetchImpl || fetch,
      logger: (message, data) => app.log.info(data, message),
    })
    : undefined;
  if (wslExecutor && wslProvisioner) {
    runtimeAdapters.register("wsl", new WslRuntimeAdapter(wslExecutor, {
      platform,
      hostArch: arch,
      provisioner: wslProvisioner,
      listenerPort: port,
      bootstrapDir: dockerBootstrapDir,
      fallbackNodeAgentUrl: state.containerUrl,
      // 回连不可达时把实际绑定地址写进诊断：loopback 绑定下 distro 只能经宿主网关回连。
      listenerHost: () => app.nodeAgentListenerManager?.current().host,
      logger: (message, data) => app.log.info(data, message),
    }));
  }
  const resolveInstanceWeb: ResolveInstanceWeb = async (instance) => {
    const adapter = runtimeAdapters.forRuntime(state.requireRuntime(instance.runtimeId));
    return resolveAuthoritativeInstanceWeb(instance, {
      authoritativeWeb: await adapter.resolveInstanceWeb(state.context(instance)),
      adapterOriginAuthorized: adapter.webOriginScope === "adapter",
    });
  };
  const updateCommandRunner = options.updateCommandRunner || options.dockerCommandRunner || defaultCommandRunner;
  const fetchImpl = options.fetchImpl || fetch;
  const thctlManagedAppConvergence = new ThctlManagedAppConvergence({
    resolveInstanceWeb: (instance) => resolveInstanceWeb(state.requireInstance(instance.id)),
    fetchImpl,
    logger: {
      info: (data, message) => app.log.info(data, message),
      warn: (data, message) => app.log.warn(data, message),
    },
  });
  const storyIdleRetention = new StoryIdleSessionRetentionCoordinator(
    state,
    stories,
    fetchImpl,
    resolveInstanceWeb,
    (data, message) => app.log.warn(data, message),
  );
  const instanceIdleRetention = new InstanceIdleSessionRetentionCoordinator(
    state,
    fetchImpl,
    resolveInstanceWeb,
    (data, message) => app.log.warn(data, message),
  );
  const storyToolPolicyInvalidation = new StoryToolPolicyInvalidationNotifier(
    state,
    fetchImpl,
    resolveInstanceWeb,
    (data, message) => app.log.warn(data, message),
  );
  const aiSessionPersistenceSyncKeys = new Map<string, string>();
  // A lifecycle probe can race container startup and record a transient
  // endpoint-unreachable result. Reconcile that projection once the instance
  // sends its authoritative online report, without probing on every heartbeat.
  const endpointProbePromises = new Map<string, Promise<void>>();
  const reconcileReportedEndpoint = (instance: ControlledInstance) => {
    if (instance.targetStatus !== "endpoint-unreachable"
      || instance.connectionStatus !== "online"
      || instance.agentStatus !== "online"
      || endpointProbePromises.has(instance.id)) return;
    const processIncarnationId = instance.processIncarnationId;
    const probe = (async () => {
      const status = await probeInstanceEndpoint(fetchImpl, instance, resolveInstanceWeb);
      if (status !== "reachable") return;
      const current = state.requireInstance(instance.id);
      if (current.processIncarnationId !== processIncarnationId
        || current.connectionStatus !== "online"
        || current.agentStatus !== "online") return;
      state.controlledInstances.put(ControlledInstanceSchema.parse({
        ...current,
        target: { ...current.target, status: "reachable" },
        targetStatus: "reachable",
        uiAccessStatus: "reachable",
        updatedAt: now(),
      }));
      eventForwarder.syncNow();
    })().catch((error) => {
      app.log.debug({ instanceId: instance.id, error }, "node instance endpoint reconciliation probe failed");
    }).finally(() => {
      endpointProbePromises.delete(instance.id);
    });
    endpointProbePromises.set(instance.id, probe);
  };
  const syncAiSessionPersistenceSettings = async (id: string) => {
    const instance = state.requireInstance(id);
    if ((instance.runtime?.kind === "kubernetes" && instance.status !== "running")
      || instance.targetStatus !== "reachable"
      || !instance.registrationToken) return false;
    const syncKey = `${instance.processIncarnationId || "unknown"}:${instance.config.aiSessionHistoryLimit}:${instance.config.aiSessionAttachmentRetentionDays}:${instance.config.aiSessionMaxFileAttachmentBytes}`;
    if (aiSessionPersistenceSyncKeys.get(id) === syncKey) return true;
    let response: Response;
    try {
      response = await fetchWithTimeout(fetchImpl, `${await resolveInstanceWeb(instance)}/api/internal/ai-session-persistence-settings`, {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${instance.registrationToken}`,
        },
        body: JSON.stringify({
          historyLimit: instance.config.aiSessionHistoryLimit,
          attachmentRetentionDays: instance.config.aiSessionAttachmentRetentionDays,
          maxFileAttachmentBytes: instance.config.aiSessionMaxFileAttachmentBytes,
        }),
      }, DEFAULT_AUTO_IMPORT_AGENT_CONFIG_TIMEOUT_MS);
    } catch (error) {
      lifecycleLoggers.warn({
        instanceId: id,
        error: error instanceof Error ? error.message : String(error),
      }, "node instance AI session persistence settings live sync deferred");
      return false;
    }
    if (!response.ok) {
      lifecycleLoggers.warn({ instanceId: id, statusCode: response.status }, "node instance AI session persistence settings live sync deferred");
      return false;
    }
    aiSessionPersistenceSyncKeys.set(id, syncKey);
    return true;
  };
  const openCodeSettingsSyncKeys = new Map<string, string>();
  const syncProviderSettings = async (instance: ControlledInstance, provider: "codex" | "opencode", settings: object) => {
    const id = instance.id;
    if ((instance.runtime?.kind === "kubernetes" && instance.status !== "running")
      || instance.targetStatus !== "reachable"
      || !instance.registrationToken) return false;
    try {
      const response = await fetchWithTimeout(fetchImpl, `${await resolveInstanceWeb(instance)}/api/internal/${provider}-settings`, {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${instance.registrationToken}`,
        },
        body: JSON.stringify(settings),
      }, DEFAULT_AUTO_IMPORT_AGENT_CONFIG_TIMEOUT_MS);
      if (!response.ok) {
        lifecycleLoggers.warn({ instanceId: id, provider, statusCode: response.status }, "node instance provider settings live sync deferred");
        return false;
      }
      return true;
    } catch (error) {
      lifecycleLoggers.warn({ instanceId: id, provider, error: error instanceof Error ? error.message : String(error) }, "node instance provider settings live sync deferred");
      return false;
    }
  };
  const syncManagedProviderSettings = async (id: string) => {
    const instance = state.requireInstance(id);
    state.materializeInstancePrivateConfig(instance);
    const { codexSettings, openCodeBriefToolUpdates } = instance.config;
    const syncKey = `${instance.processIncarnationId}:${openCodeBriefToolUpdates}`;
    await Promise.all([
      codexSettings && syncProviderSettings(instance, "codex", codexSettings),
      openCodeSettingsSyncKeys.get(id) !== syncKey && syncProviderSettings(instance, "opencode", { briefToolUpdates: openCodeBriefToolUpdates })
        .then((applied) => { if (applied) openCodeSettingsSyncKeys.set(id, syncKey); }),
    ]);
  };
  const aiSessionNextInputSuggestionSyncKeys = new Map<string, string>();
  const syncAiSessionNextInputSuggestionSettings = async (id: string) => {
    const instance = state.requireInstance(id);
    if (instance.targetStatus !== "reachable" || !instance.registrationToken) return false;
    try {
      return await syncAiSessionNextInputSuggestionSettingsRequest({
        instanceId: id,
        webUrl: await resolveInstanceWeb(instance),
        registrationToken: instance.registrationToken,
        enabled: instance.config.aiSessionNextInputSuggestionEnabled === true,
        reasoningEffort: instance.config.aiSessionNextInputSuggestionReasoningEffort,
        reasoningEffortSupported: supportsAiSessionNextInputSuggestionReasoningEffort(instance.capabilities),
        modelSelection: instance.config.aiSessionNextInputSuggestionModelSelection,
        modelSelectionSupported: supportsAiSessionNextInputSuggestionModelSelection(instance.capabilities),
        processIncarnationId: instance.processIncarnationId,
        syncKeys: aiSessionNextInputSuggestionSyncKeys,
        request: (url, init) => fetchWithTimeout(fetchImpl, url, init, DEFAULT_AUTO_IMPORT_AGENT_CONFIG_TIMEOUT_MS),
        warn: (data, message) => lifecycleLoggers.warn(data, message),
      });
    } catch (error) {
      lifecycleLoggers.warn({ instanceId: id, error: error instanceof Error ? error.message : String(error) }, "node instance next-input suggestion settings live sync deferred");
      return false;
    }
  };
  const convergeAssignedModelEnvironment = createAssignedModelEnvironmentConvergence(
    (id) => syncAssignedModelEnvironment(fetchImpl, state, id, lifecycleLoggers.warn, resolveInstanceWeb),
    (data, message) => lifecycleLoggers.warn(data, message),
  );
  const artifactResolver = new RuntimeArtifactResolver({ cacheDir: path.join(paths.dataDir, "runtime-artifacts"), fetchImpl });
  const releaseResolver = options.resolveRuntimeArtifactRelease
    || ((version: string, targetPlatform: string, targetArch: string) => resolvePublishedRuntimeArtifact(version, targetPlatform, targetArch, fetchImpl));
  const resolveArtifactForAdapter = async (version: string, adapter: ManagedRuntimeAdapter, context?: ExecutorContext) => {
    const target = await adapter.artifactTarget(context);
    if (options.resolveRuntimeArtifact) return options.resolveRuntimeArtifact(version, target.platform, target.arch);
    const published = await releaseResolver(version, target.platform, target.arch);
    if (published.identity.launcherAbi > target.launcherAbi) {
      throw Object.assign(
        new Error(`Runtime requires launcher ABI ${published.identity.launcherAbi}, but ${target.platform}-${target.arch} provides ABI ${target.launcherAbi}.`),
        { code: "INSTANCE_BASE_RUNTIME_INCOMPATIBLE", retryable: false },
      );
    }
    return artifactResolver.resolve(published.identity, published.source);
  };
  let onKubernetesChange: ((labels?: ReadonlySet<string>) => void) | undefined;
  let kubernetesBootstrapReady = false;
  const kubernetesClient = kubernetesDeployment && kubernetesRuntime ? inClusterKubernetesClient({
    profile: kubernetesDeployment.profile, nodeId, runtimeId: kubernetesRuntime.id,
    changed: (_kind, _snapshot, labels) => onKubernetesChange?.(labels),
  }) : undefined;
  const kubernetesReady = () => kubernetesDeploymentReady(kubernetesBootstrapReady, kubernetesClient);
  const kubernetesAccess = kubernetesDeployment && kubernetesClient ? new KubernetesRuntimeAccess({
    admission: kubernetesDeployment.admissionMode === 'standard' ? 'standard' : new KubernetesAdmission(kubernetesDeployment),
    enabled: kubernetesRuntimeEnabled, ready: kubernetesReady,
    verifyAccess: () => verifyAgentAccess(kubernetesDeployment.pod.namespace, kubernetesDeployment.profile.namespace, kubernetesDeployment.agentClaim),
    verifyFilesystem: () => verifyAgentFilesystem(paths.dataDir),
    changed: () => onKubernetesChange?.(),
    failed: reason => {
      if (reason === 'admission') app.log.warn({ code: 'KUBERNETES_ACCEPTANCE_REQUIRED' }, 'Verify cluster evidence, current authorization and legacy acceptance; existing resources remain manageable');
      else app.log.warn({ code: 'KUBERNETES_PREFLIGHT_FAILED' }, 'Check Agent PVC filesystem and ServiceAccount permissions; verification will retry');
    },
  }) : undefined;
  let bundledKubernetesArtifact: Promise<ResolvedRuntimeArtifact> | undefined;
  const resolveKubernetesArtifact = () => bundledKubernetesArtifact ??= (async () => {
    const published = await resolveBundledRuntimeArtifact(desiredControlledInstanceVersion());
    if (!published) throw new Error("Kubernetes Node Agent image is missing its same-version bundled runtime artifact.");
    return artifactResolver.resolve(published.identity, published.source);
  })().catch((error) => { bundledKubernetesArtifact = undefined; throw error; });
  let kubernetesBootstrapImage: Promise<string> | undefined;
  const resolveKubernetesBootstrapImage = () => kubernetesBootstrapImage ??= (async () => {
    const artifact = await resolveKubernetesArtifact();
    return kubernetesClient!.bootstrapImage(kubernetesDeployment!.pod, artifact.identity, desiredControlledInstanceVersion());
  })().catch((error) => { kubernetesBootstrapImage = undefined; throw error; });
  const kubernetesAdapter = kubernetesClient ? new KubernetesRuntimeAdapter({
    claims: state.persistence.topology.kubernetesClaims,
    client: kubernetesClient, profile: kubernetesDeployment!.profile,
    bootstrapImage: resolveKubernetesBootstrapImage, artifact: resolveKubernetesArtifact,
    nodeAgentUrl: kubernetesDeployment!.nodeAgentUrl,
    // Policy and observation are different authorities. Accepted operations
    // wait through watch reconnects; they must not mistake stale snapshots for
    // an administrator disabling Kubernetes after the old Pod was stopped.
    enabled: () => kubernetesAccess?.allowed() ?? false,
    operationCurrent: (context) => state.instanceOperationIntent(context.instance.id)?.requestRevision === context.operationIntent?.requestRevision,
    registered: (context, incarnation) => {
      const current = state.controlledInstances.get(context.instance.id);
      return Boolean(current && current.processIncarnationId === incarnation && current.agentStatus === "online"
        && (current.build?.packageVersion || current.instanceVersion) === desiredControlledInstanceVersion());
    },
    verifyActive: (pod) => kubernetesClient.verifyActive(pod),
  }) : undefined;
  if (kubernetesAdapter && kubernetesRuntime) runtimeAdapters.bind(kubernetesRuntime, kubernetesAdapter);
  const kubernetesCapabilities = () => kubernetesOperations(kubernetesAccess);
  const assertRuntimeOperation = (runtime: NodeRuntime, operation: NodeAgentKubernetesOperation) => {
    if (!supportsNodeRuntimeOperation({ kubernetes: kubernetesCapabilities() }, runtime, operation)) {
      throw Object.assign(new Error(`Runtime ${runtime.name} does not currently allow ${operation}.`), { statusCode: 409, code: "CAPABILITY_UNAVAILABLE" });
    }
  };
  const adapterForInstance = (instance: ControlledInstance) => runtimeAdapters.forRuntime(state.requireRuntime(instance.runtimeId));
  const resolveNodeAgentUrlForInstance = async (instance: ControlledInstance) => {
    // capability 驱动：任何 adapter 声明的权威 URL 优先；缺失时只按 runtime 类型回退到既有默认值。
    const adapter = adapterForInstance(instance);
    const resolved = await adapter.resolveNodeAgentUrl?.(state.context(instance));
    if (resolved) return resolved;
    const runtime = state.requireRuntime(instance.runtimeId);
    return runtime.type === "docker" ? state.containerUrl : state.localNodeAgentUrl;
  };
  const managedAdapterForInstance = (instance: ControlledInstance) => {
    const adapter = adapterForInstance(instance);
    return isManagedRuntimeAdapter(adapter) ? adapter : undefined;
  };
  const requireManagedAdapterForInstance = (instance: ControlledInstance) => {
    const adapter = managedAdapterForInstance(instance);
    if (adapter) return adapter;
    throw Object.assign(new Error(`Runtime for instance ${instance.id} does not use managed artifacts.`), {
      code: "INSTANCE_RUNTIME_ARTIFACT_UNMANAGED",
      retryable: false,
    });
  };
  const usesManagedArtifact = (instance: ControlledInstance) => Boolean(managedAdapterForInstance(instance));
  const resolveArtifactForInstance = (instance: ControlledInstance, version: string) => {
    const context = state.context(instance);
    return resolveArtifactForAdapter(version, requireManagedAdapterForInstance(instance), context);
  };
  const app = Fastify({ logger: withSafeLogDestination(options.logger) as FastifyServerOptions["logger"] });
  const assistantProfile = new AssistantProfileManager({
    workspacePath: assistantWorkspacePath,
    baselineDir: resolveAssistantProfileBaselineDir({
      override: options.assistantProfileDir,
      moduleUrl: import.meta.url || undefined,
    }),
    nodeAgentVersion: desiredControlledInstanceVersion(),
    url: options.assistantProfileUrl,
    fetchImpl,
    refreshIntervalMs: options.assistantProfileRefreshIntervalMs,
    initialDelayMs: options.assistantProfileInitialDelayMs,
    log: (message, details) => app.log.info(details || {}, message),
  });
  app.decorate("nodeAgentAssistantProfile", assistantProfile);
  // 定义行里出现当前版本未知的列只说明它由更高版本写入：读取时忽略并保留诊断，不阻断启动或读取。
  storyRepository.agents.definitions.setDiagnostic((message, details) => app.log.warn(details, message));
  storyRepository.agents.storyEntries.setDiagnostic((message, details) => app.log.warn(details, message));
  storyRepository.agents.orchestrations.setDiagnostic((message, details) => app.log.warn(details, message));
  const persistenceMaintenance = new NodeAgentPersistenceMaintenance(paths, {
    logger: (message, details) => app.log.warn(details, message),
  });
  const activeInstanceIds = () => state.listInstances().map((instance) => instance.id);
  const runPersistenceMaintenance = () => {
    try {
      persistenceMaintenance.run(activeInstanceIds());
    } catch (error) {
      app.log.warn({ error }, "node-agent persistence maintenance failed");
    }
  };
  const capOpenProcessLogs = () => {
    try {
      persistenceMaintenance.capNodeAgentLogs();
      persistenceMaintenance.capActiveInstanceLogs(activeInstanceIds());
    } catch (error) {
      app.log.warn({ error }, "node-agent open log maintenance failed");
    }
  };
  runPersistenceMaintenance();
  const persistenceMaintenanceTimer = setInterval(() => {
    runPersistenceMaintenance();
  }, DEFAULT_MAINTENANCE_INTERVAL_MS);
  persistenceMaintenanceTimer.unref();
  const activeLogMaintenanceTimer = setInterval(() => {
    capOpenProcessLogs();
  }, ACTIVE_LOG_MAINTENANCE_INTERVAL_MS);
  activeLogMaintenanceTimer.unref();
  const instanceProxyMetrics = createInstanceProxyMetrics();
  app.decorate("nodeAgentState", state);
  app.decorate("nodeAgentIdentityService", identity);
  app.decorate("nodeAgentResolveInstanceNodeAgentUrl", resolveNodeAgentUrlForInstance);
  await app.register(websocket, { options: TASK_HANDOFF_WEBSOCKET_SERVER_OPTIONS });
  const thMiniAppsEnabled = process.env.TASK_HANDOFF_TH_MINI_APPS_ENABLED === "1";
  const thMiniAppDebugEnabled = thMiniAppsEnabled && thMiniAppDebugFeatureEnabled(process.env);
  let thMiniAppDebug: ThMiniAppDebugService | undefined;
  const notifications = createNodeNotifications({
    store: new NodeNotificationStore(storyDatabase),
    authenticate: (instanceId, headers) => state.authenticateInstance(instanceId, bearerToken(headers)),
    sessions: (instanceId) => {
      const instance = state.requireInstance(instanceId);
      return (eventForwarder.aiSessionSnapshot(instanceId) ?? instance.aiSessions).sessions;
    },
    publish: (type, payload, instanceId) => eventForwarder.publish(type, payload, { nodeId, ...(instanceId && { instanceId }) }),
  });
  const eventForwarder = new NodeAgentInstanceEventForwarder(state, token, {
    logger: app.log,
    safetyIntervalMs: Number(process.env.TASK_HANDOFF_EVENT_CONNECTION_SAFETY_INTERVAL_MS) || undefined,
    lifecycleHeartbeatIntervalMs: options.instanceLifecycleHeartbeatIntervalMs,
    appManagement: {
      accepts: (instance) => supportsThctlInstanceConnections(instance.capabilities),
      prepareThctl: (instance) => {
        void thctlManagedAppConvergence.prepareForAccess(instance).catch((error) => {
          app.log.warn({ error, instanceId: instance.id }, "managed thctl preparation after access request failed");
        });
      },
      changed: (instanceId, job) => {
        if (job && job.appId !== THCTL_APP_ID) return;
        const instance = state.listInstances().find((candidate) => candidate.id === instanceId);
        if (!instance || !supportsThctlInstanceConnections(instance.capabilities)) return;
        void thctlManagedAppConvergence.appManagementChanged(instance, job?.id).catch((error) => {
          app.log.warn({ error, instanceId }, "managed thctl reconciliation after app management event failed");
        });
      },
    },
    aiSessionChanged: (instanceId, before, current) => notifications.service.sessionChanged(instanceId, before, current),
    aiSessionRemoval: {
      removed: (instanceId, sessionIds) => {
        thMiniAppDebug?.revokeAiSessions(instanceId, sessionIds);
        void thMiniApps.removeSessionWidgetsForSessions(instanceId, sessionIds);
      },
      snapshot: (instanceId, sessionIds) => thMiniAppDebug?.reconcileAiSessions(instanceId, sessionIds),
    },
    instanceEventDemand: {
      wants: (instance) => thMiniAppDebug?.wantsInstanceEvents(instance.id) === true
        || controlledInstanceAcceptsTraffic(instance),
    },
  });
  const assistantStories = new AssistantStoryService(state, stories, storyRepository, {
    workspacePath: assistantWorkspacePath,
    publish: (event) => eventForwarder.publish(AssistantStoryChangedEventType, event, { nodeId }),
  });
  const publishThMiniAppEvent = createThMiniAppEventPublisher(eventForwarder);
  const thMiniApps = new ThMiniAppService({
    state,
    repository: storyRepository.thMiniApps,
    fetchImpl,
    resolveInstanceWeb,
    publish: publishThMiniAppEvent,
    aiSessionProjection: eventForwarder,
    debuggingApps: () => thMiniAppDebug?.busyApps() ?? new Set<string>(),
    onAppChanged: (instanceId, appId) => {
      thMiniApps.revokeBridgeSessionsForApp(instanceId, appId);
      thMiniAppDebug?.revokeApp(instanceId, appId);
    },
  });
  if (thMiniAppDebugEnabled) {
    thMiniAppDebug = new ThMiniAppDebugService({
      state,
      repository: storyRepository.thMiniApps,
      bridgeSessions: thMiniApps,
      bridgeOperations: {
        invoke: (instanceId, appId, binding, input) => thMiniApps.invokeBridge(instanceId, appId, binding, input as never),
        invokeDebug: (instanceId, appId, binding, input) => thMiniApps.invokeBridgeDebug(instanceId, appId, binding, input as never),
        cancel: (instanceId, appId, binding, input) => thMiniApps.cancelBridge(instanceId, appId, binding, input as never),
        catalog: (instanceId, appId, binding) => thMiniApps.catalogBridge(instanceId, appId, binding),
      },
      publish: publishThMiniAppEvent,
      closeBridge: ({ instanceId, appId, binding }) => thMiniApps.closeBridgeSession(instanceId, appId, binding).then(() => undefined),
      onInstanceEventDemandChanged: () => eventForwarder.syncNow(),
    });
  }
  const convergence = new RuntimeConvergenceCoordinator(state.controlledInstances, desiredControlledInstanceVersion, {
    canConverge: instance => state.requireRuntime(instance.runtimeId).type !== 'kubernetes' || kubernetesAccess?.canRun() === true,
    isInstalled: async (instance, desiredVersion) => {
      if (state.requireRuntime(instance.runtimeId).type === "kubernetes") assertRuntimeOperation(state.requireRuntime(instance.runtimeId), "upgrade");
      const artifact = await resolveArtifactForInstance(instance, desiredVersion);
      const installed = await requireManagedAdapterForInstance(instance).inspectRuntime(state.context(instance), artifact.identity);
      return installed;
    },
    isRuntimeRunning: async (instance) => {
      const adapter = adapterForInstance(instance);
      if (!adapter.runtimeState) return true;
      const liveness = await adapter.runtimeState(state.context(instance));
      return liveness !== "stopped" && liveness !== "absent";
    },
    onDrainSkipped: (instance) => app.log.warn({ instanceId: instance.id }, "runtime is not running; skipping app session drain before runtime convergence"),
    beginDrain: async (instance) => {
      try {
        const result = await requestRuntimeAppSessionDrain(fetchImpl, instance, resolveInstanceWeb);
        if (result.failures.length) {
          app.log.warn({ instanceId: instance.id, requested: result.requested, failures: result.failures }, "runtime convergence could not stop every app session");
        } else {
          app.log.info({ instanceId: instance.id, requested: result.requested }, "runtime convergence requested app session drain");
        }
        return true;
      } catch (error) {
        app.log.warn({ instanceId: instance.id, error: error instanceof Error ? error.message : String(error) }, "runtime convergence could not request app session drain");
        return false;
      }
    },
    endDrain: async (instance) => {
      try {
        if (await releaseRuntimeAppSessionDrain(fetchImpl, instance, resolveInstanceWeb)) {
          app.log.info({ instanceId: instance.id }, "runtime convergence released app session drain");
        }
      } catch (error) {
        app.log.warn({ instanceId: instance.id, error: error instanceof Error ? error.message : String(error) }, "runtime convergence could not release app session drain");
      }
    },
    install: async (instance, desiredVersion) => {
      assertRuntimeOperation(state.requireRuntime(instance.runtimeId), "upgrade");
      const adapter = requireManagedAdapterForInstance(instance);
      await adapter.prepareRuntime(state.context(instance), await resolveArtifactForInstance(instance, desiredVersion));
    },
    restart: async (instance) => {
      const adapter = adapterForInstance(instance);
      const restartBoundary = state.applyInstanceLifecycle(instance.id, { type: "convergence-restart-requested" });
      const result = await adapter.restart(state.context(restartBoundary));
      const probeTarget = ControlledInstanceSchema.parse({
        ...restartBoundary,
        ...result,
        target: result.target ? { ...restartBoundary.target, ...result.target } : restartBoundary.target,
        runtime: result.runtime ? { ...restartBoundary.runtime, ...result.runtime } : restartBoundary.runtime,
        updatedAt: now(),
      });
      const targetStatus = await probeInstanceEndpoint(fetchImpl, probeTarget, resolveInstanceWeb);
      state.applyInstanceLifecycle(instance.id, {
        type: "runtime-lifecycle-completed",
        baseline: restartBoundary,
        observation: {
          ...result,
          target: result.target ? { ...result.target, status: targetStatus } : undefined,
          targetStatus,
          uiAccessStatus: targetStatus,
        },
      });
    },
    onForcedDrain: (instance) => app.log.warn({ instanceId: instance.id }, "runtime convergence drain deadline reached; restarting instance"),
  }, {
    drainTimeoutMs: Number(process.env.TASK_HANDOFF_RUNTIME_DRAIN_TIMEOUT_MS) || undefined,
    verificationTimeoutMs: Number(process.env.TASK_HANDOFF_RUNTIME_VERIFY_TIMEOUT_MS) || undefined,
    maxAttempts: Number(process.env.TASK_HANDOFF_RUNTIME_MAX_ATTEMPTS) || undefined,
  });
  state.controlledInstances.setOnStored((instance) => {
    eventForwarder.publishInstanceLifecycle(instance);
    kubernetesAdapter?.notify();
  });
  eventForwarder.start();
  app.decorate("nodeAgentEventForwarder", eventForwarder);
  const publishControlPlaneTrustInvalidation = (event: NodeAgentControlPlaneTrustChangedEvent) => {
    eventForwarder.publish(NODE_AGENT_CONTROL_PLANE_TRUST_CHANGED_EVENT_TYPE, event, { nodeId });
  };
  const publishControlPlaneTrustRequest = (request: {
    id: string;
    controlPlaneId: string;
    status: "pending" | "approved" | "rejected" | "expired";
    pinId?: string;
  }) => publishControlPlaneTrustInvalidation({
    controlPlaneId: request.controlPlaneId,
    requestId: request.id,
    state: request.status,
    ...(request.pinId ? { pinId: request.pinId } : {}),
  });
  const sweepControlPlaneTrust = () => {
    try {
      for (const request of identity.expireCloudControlPlaneTrustRequests()) {
        publishControlPlaneTrustRequest(request);
      }
    } catch (error) {
      app.log.warn({ error }, "node-agent Control Plane trust expiry sweep failed");
    }
  };
  const controlPlaneTrustSweepTimer = setInterval(sweepControlPlaneTrust, CONTROL_PLANE_TRUST_SWEEP_INTERVAL_MS);
  controlPlaneTrustSweepTimer.unref();
  app.addHook("onClose", () => clearInterval(controlPlaneTrustSweepTimer));
  // The account relay client owns every node-side relay channel; it starts
  // only after a binding exists and never touches local instances.
  const cloudRelay = new NodeAgentCloudRelayClient({
    identity,
    nodeId,
    host: {
      log: app.log,
      inject: (input) => app.inject(input),
      nodeAgentEventForwarder: eventForwarder,
      currentListenerPort: () => state.currentListenerPort,
    },
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.relayProbeFetch ? { relayProbeFetch: options.relayProbeFetch } : {}),
    ...(cloudDiscovery ? { cloudDiscovery } : {}),
    discoveryCachePath,
    ...(options.webSocket ? { webSocket: options.webSocket } : {}),
    ...(options.cloudRelayControlWebSocket === undefined ? {} : { controlWebSocket: options.cloudRelayControlWebSocket }),
    ...(options.cloudRelayAttachTimeoutMs ? { attachTimeoutMs: options.cloudRelayAttachTimeoutMs } : {}),
  });
  app.decorate("nodeAgentCloudRelay", cloudRelay);
  registerNodeAgentCloudRelayRoutes(app, { client: cloudRelay });
  const agentOrchestrations = new AgentOrchestrationService(
    storyRepository.agents.orchestrations,
    storyRepository.agents.definitions,
    (type, payload, scope) => eventForwarder.publish(type, payload, scope),
  );
  const agentDefinitions = new AgentDefinitionService(
    state,
    storyRepository.agents.definitions,
    agentOrchestrations,
    (type, payload, scope) => eventForwarder.publish(type, payload, scope),
  );
  // Phase 1 has one explicit, registered execution combination. Capability publication is
  // derived from this registry contract; transient provider/workspace failures are reported by
  // the run itself instead of hiding the feature for the whole Node Agent.
  const agentRunExecutionCombination = {
    runtime: "docker" as const,
    workspaceMaterializer: "overlay-copy-on-write" as const,
    processSandbox: "instance" as const,
    providerId: "codex",
  };
  const agentRuns = new AgentRunService(
    state,
    agentDefinitions,
    agentOrchestrations,
    storyRepository.agents.runs,
    (input) => input.runtimeType === agentRunExecutionCombination.runtime
      && input.providerId === agentRunExecutionCombination.providerId
      && input.executionPolicy.workspaceMaterializer === agentRunExecutionCombination.workspaceMaterializer
      && input.executionPolicy.processSandbox === agentRunExecutionCombination.processSandbox
      && input.permissionMode !== "full-access",
    (type, payload, scope) => eventForwarder.publish(type, payload, scope),
    storyRepository.agents.resources,
  );
  const agentRunMemberSessions = new AgentRunMemberSessionClient(fetchImpl, resolveInstanceWeb);
  const agentRunStorage = new DockerAgentRunStorage(
    dockerCommandRunner,
    storyRepository.agents.resources,
    (instanceId) => {
      const instance = state.requireInstance(instanceId);
      return {
        nodeId: state.node.id,
        runtimeId: instance.runtimeId,
        instanceId,
        containerName: instance.runtime.containerName || containerNameForInstance(instanceId),
        expectedContainerId: instance.runtime.containerId,
        providerReady: instance.ready
          && instance.status === "running"
          && instance.connectionStatus === "online"
          && instance.agentStatus === "online"
          && instance.targetStatus === "reachable",
      };
    },
    async (runId, memberId) => {
      const member = agentRuns.getMember(runId, memberId);
      await agentRunMemberSessions.close(state.requireInstance(member.instanceId), runId, memberId);
    },
  );
  const agentRunMaterializers = new WorkspaceMaterializerRegistry();
  agentRunMaterializers.register({
    runtimeType: "docker",
    workspaceMaterializer: "overlay-copy-on-write",
    processSandbox: "instance",
  }, agentRunStorage);
  const agentRunSharedSpaces = new AgentRunSharedSpaceService(
    storyRepository.agents.resources,
    agentRunStorage,
    DOCKER_AGENT_RUN_SHARED_ROOT,
  );
  const agentRunCoordinator = new AgentRunCoordinator({
    state,
    runs: agentRuns,
    materializers: agentRunMaterializers,
    sharedSpaces: agentRunSharedSpaces,
    resources: storyRepository.agents.resources,
    sessions: agentRunMemberSessions,
    reconcileInstanceResources: (instanceId) => agentRunStorage.reconcileInstance(instanceId),
  });
  agentRuns.setCoordinator(agentRunCoordinator);
  void agentRunCoordinator.reconcile().catch((error) => app.log.warn({ error }, "Agent Run startup reconciliation failed"));
  void agentRunSharedSpaces.reconcileExpired().catch((error) => app.log.warn({ error }, "Agent Run startup shared-space expiry reconciliation failed"));
  const agentRunReconcileTimer = setInterval(() => {
    void agentRunCoordinator.reconcile().catch((error) => app.log.warn({ error }, "Agent Run reconciliation retry failed"));
    void agentRunSharedSpaces.reconcileExpired().catch((error) => app.log.warn({ error }, "Agent Run shared-space expiry reconciliation failed"));
  }, 5_000);
  agentRunReconcileTimer.unref();
  const storyAgentEntries = new StoryAgentEntryService(
    stories,
    agentDefinitions,
    agentOrchestrations,
    storyRepository.agents.storyEntries,
    async ({ storyId }) => {
      const resolution = await storyToolPolicy.resolve(storyId);
      await storyToolPolicyInvalidation.notify({ storyId, revision: resolution.revision });
    },
  );
  const storyActionExecution = new StoryActionExecutionService(state, stories, fetchImpl, resolveInstanceWeb, assistantStories);
  const storyAiSessionRead = new StoryAiSessionReadService(state, fetchImpl, resolveInstanceWeb, eventForwarder);
  const storyAiSessionCloser = new StoryAiSessionCloseService(fetchImpl, resolveInstanceWeb);
  const storyContextSettings = new StoryContextSettingsService(
    storyRepository,
    state.node.id,
    state,
    async (storyId) => {
      const story = await stories.get(storyId);
      if (story) stories.notifyUpdated(story);
    },
    (storyId, error) => app.log.warn({ storyId, error }, "Story context changed event delivery failed after commit"),
  );
  const storyContextResolution = new StoryContextResolutionService({
    state,
    settings: storyContextSettings,
    fetchImpl,
    resolveInstanceWeb,
    listAgentRunMemberSessionIds: () => storyRepository.agents.runs.listAgentRunMemberSessionIds(),
    assistantPrompt: async (storyId) => (await assistantStories.isAssistantStory(storyId))
      ? assistantProfile.currentPrompt()
      : undefined,
  });
  agentRuns.setStoryContextResolver(({ storyId, initiatingInstanceId, initiatingAiSessionId }) => storyContextResolution.resolve({
    storyId,
    purpose: "agent-run",
    caller: {
      instanceId: initiatingInstanceId,
      ...(initiatingAiSessionId ? { sessionId: initiatingAiSessionId } : {}),
    },
    excludeSessionIds: [],
  }));
  const storyDecisions = new StoryDecisionCommandService(
    state,
    storyRepository,
    fetchImpl,
    resolveInstanceWeb,
    (event) => eventForwarder.publish(StoryDecisionChangedEventType, event, { nodeId: state.node.id }),
    eventForwarder,
  );
  storyIdleRetention.setSessionClosedHandler(async (sessionId) => {
    await storyDecisions.expireForSession(sessionId, {
      code: "AI_SESSION_CLOSED",
      message: "The AI Session that raised the decision was closed.",
    });
  });
  const storyScheduler = new StoryScheduler(
    state,
    stories,
    storyAutomations,
    fetchImpl,
    resolveInstanceWeb,
    (type, payload, scope) => eventForwarder.publish(type, payload, scope),
    undefined,
    storyActionExecution,
  );
  const storyCommands = new StoryCommandService(
    state,
    stories,
    storyAutomations,
    storyScheduler,
    storyRepository,
    storyAiSessionCloser,
    storyDecisions,
    (records) => {
      for (const record of records) {
        void thMiniApps.publishCurrentState(record.instanceId, record.id, record.stateRevision);
      }
    },
    assistantStories,
  );
  await storyCommands.init();
  await storyScheduler.start();
  stories.setOnChange((change, story) => {
    eventForwarder.publish(StoryChangedEventType, {
      storyId: story.id,
      nodeId: story.ownerNodeId,
      change,
    }, { nodeId: story.ownerNodeId });
    void storyIdleRetention.reconcile();
  });
  const runtimeMetricsBroadcastIntervalMs = Number(process.env.TASK_HANDOFF_NODE_AGENT_RESOURCE_METRICS_BROADCAST_INTERVAL_MS);
  const publishRuntimeMetrics = createThrottledResourceMetricsPublisher(
    (metrics: InstanceResourceMetrics) => eventForwarder.publish(InstanceResourceMetricsEventType.Snapshot, metrics, { instanceId: metrics.instanceId }),
    { intervalMs: Number.isFinite(runtimeMetricsBroadcastIntervalMs) ? runtimeMetricsBroadcastIntervalMs : undefined },
  );
  const runtimeMetrics = new DockerRuntimeMetricsCollector(
    dockerCommandRunner,
    () => state.listInstances().filter((instance) => state.requireRuntime(instance.runtimeId).type === "docker"),
    publishRuntimeMetrics,
  );
  runtimeMetrics.start();
  app.decorate("nodeAgentRuntimeMetrics", runtimeMetrics);
  const diagnosticLogsEnabled = nodeAgentDiagnosticLogsEnabled();
  const pairedHmac = new NodeAgentPairedHmacVerifier(identity, nodeId, remoteSecretOverride, remoteKeyIdOverride);
  const controlPlaneIdForRequest = (request: unknown) => {
    const keyId = (request as { nodeAgentAuthKeyId?: string }).nodeAgentAuthKeyId;
    if (!keyId) return undefined;
    return identity.canonicalControlPlaneIdForKey(keyId);
  };
  const senderControlPlaneIdForRequest = (request: unknown) => {
    const authenticatedControlPlaneId = controlPlaneIdForRequest(request);
    const localRequest = request as {
      headers?: Record<string, string | string[] | undefined>;
      nodeAgentLocalManagerAuth?: boolean;
    };
    return trustedAiSessionSenderControlPlaneId({
      headers: localRequest.headers || {},
      authenticatedControlPlaneId,
      localManagerAuth: localRequest.nodeAgentLocalManagerAuth === true,
    });
  };
  const logDiagnostic = (data: Record<string, unknown>, message: string) => {
    if (diagnosticLogsEnabled) {
      app.log.info(data, message);
    }
  };
  const lifecycleLoggers: NodeAgentLifecycleLoggers = {
    diagnostic: logDiagnostic,
    warn: (data, message) => app.log.warn(data, message),
  };
  const instanceOperations = new InstanceOperationGate();
  const environmentTemplates = new EnvironmentTemplateService(
    state.environmentTemplates,
    dockerExecutor,
    (id) => state.requireInstance(id),
    (id) => state.requireRuntime(id),
    (instanceId, operation) => instanceOperations.run(instanceId, operation),
    (instance) => [instance.registrationToken, ...state.modelRegistry.privateSecretValues(instance.id)]
      .filter((value): value is string => Boolean(value)),
    (imageId) => state.listInstances().some((instance) => instance.environmentTemplateOrigin?.imageId === imageId),
  );
  const sanitizeCrossVersionInstanceReport = (instanceId: string, report: "register" | "heartbeat", input: unknown) => {
    const protocolVersion = input && typeof input === "object" && !Array.isArray(input)
      ? (input as Record<string, unknown>).protocolVersion
      : undefined;
    if (typeof protocolVersion !== "string" || protocolVersion === CONTROL_PLANE_PROTOCOL_VERSION) {
      return input;
    }
    const onWarning = ({ field, action }: { field: string; action: "ignored" | "migrated" }) => app.log.warn({
      instanceId,
      report,
      protocolVersion,
      expectedProtocolVersion: CONTROL_PLANE_PROTOCOL_VERSION,
      field,
      action,
    }, "cross-version controlled instance report sanitized");
    return report === "register"
      ? sanitizeCrossVersionControlledInstanceRegister(input, onWarning)
      : sanitizeCrossVersionControlledInstanceHeartbeat(input, onWarning);
  };

  const needsGitWorkspaceProvisioning = (instance: ControlledInstance) =>
    instance.source.type !== "local-folder" && instanceGitPreparationPending(instance);

  const startInstanceWithFailureState = async (
    id: string,
    reason: "request" | "image-ready" | "git-ready",
    shouldContinue: () => boolean = () => true,
    signal?: AbortSignal,
  ) => {
    try {
      if (!shouldContinue()) return state.requireInstance(id);
      let current = state.requireInstance(id);
      convergeAssignedModelEnvironment.arm(current);
      if (current.runtimeVersion?.phase === "failed" && usesManagedArtifact(current)) {
        current = state.controlledInstances.put(ControlledInstanceSchema.parse({
          ...current,
          ready: false,
          runtimeVersion: runtimeVersionStateForActual(reportedVersion(current)),
          updatedAt: now(),
        }));
      }
      const runtime = state.requireRuntime(current.runtimeId);
      // The provisioning container runs the instance image, so Git materialization
      // must wait until image provisioning has resolved the reference. The
      // image-ready continuation re-enters this function once the image is ready.
      if (needsGitWorkspaceProvisioning(current) && runtime.type === "docker" && !instanceImagePreparationPending(current)) {
        provisionInstanceGit(current);
      }
      await startNodeInstance(state, runtimeAdapters, fetchImpl, id, lifecycleLoggers, resolveInstanceWeb, reason, signal);
      const started = state.requireInstance(id);
      if (runtime.type === "docker" && started.imageProvisioning && started.imageProvisioning.phase !== "ready") {
        eventForwarder.syncNow();
        return started;
      }
      if (runtime.type === "docker" && needsGitWorkspaceProvisioning(started)) {
        eventForwarder.syncNow();
        return started;
      }
      if (!shouldContinue()) return state.requireInstance(id);
      recoverySupervisor.markRestored(id);
      let instance = state.requireInstance(id);
      if (usesManagedArtifact(instance)) {
        try {
          instance = await convergence.schedule(id, { startRequested: true });
        } catch (error) {
          instance = state.requireInstance(id);
          lifecycleLoggers.warn({
            instanceId: id,
            action: "runtime.converge",
            reason,
            error: error instanceof Error ? error.message : String(error),
          }, "node instance runtime convergence failed after start");
        }
        if (instance.runtimeVersion?.phase !== "matched" && instance.runtimeVersion?.error) {
          lifecycleLoggers.warn({
            instanceId: id,
            action: "runtime.converge",
            reason,
            error: instance.runtimeVersion.error,
          }, "node instance started with pending runtime convergence");
        }
      }
      if (runtime.type === "docker" && instance.targetStatus === "reachable") {
        const nodeAgentUrl = await runtimeAdapters.forRuntime(runtime).resolveNodeAgentUrl?.(state.context(instance)) || state.containerUrl;
        void syncControlledInstanceNodeAgentConnection(fetchImpl, instance, nodeAgentUrl, resolveInstanceWeb).then((syncStatus) => {
          lifecycleLoggers.diagnostic({ instanceId: id, action: "node-agent-connection.sync", reason, syncStatus, nodeAgentUrl }, "node instance connection endpoint synchronized after runtime convergence");
        }).catch((error) => {
          lifecycleLoggers.warn({ instanceId: id, action: "node-agent-connection.sync", reason, error: error instanceof Error ? error.message : String(error) }, "node instance connection endpoint sync after runtime convergence deferred");
        });
      }
      if (!shouldContinue()) return state.requireInstance(id);
      await autoImportAgentConfig(fetchImpl, instance, "start", lifecycleLoggers, resolveInstanceWeb);
      eventForwarder.syncNow();
      return instance;
    } catch (error) {
      state.applyInstanceLifecycle(id, { type: "start-failed", error });
      eventForwarder.syncNow();
      lifecycleLoggers.warn({ instanceId: id, action: "start", reason, error: error instanceof Error ? error.message : String(error) }, "node instance start failed");
      throw error;
    }
  };

  const imageProvisioning = new InstanceImageProvisioningController(state, dockerImageService, {
    sync: () => eventForwarder.syncNow(),
    diagnostic: lifecycleLoggers.diagnostic,
    warn: lifecycleLoggers.warn,
    publish: (type, payload, instanceId) => eventForwarder.publish(type, payload, { instanceId }),
    runInstanceOperation: (instanceId, operation) => instanceOperations.run(instanceId, operation),
  });

  const provisionInstanceImage = (instance: ControlledInstance) => {
    const intent = instanceOperations.intent(instance.id);
    void imageProvisioning.provision(instance, async () => {
      await startInstanceWithFailureState(
        instance.id,
        "image-ready",
        () => instanceOperations.isIntentCurrent(instance.id, intent),
        instanceOperations.signal(instance.id, intent),
      ).catch(() => undefined);
    });
  };

  const wslGitProvisioning = wslExecutor
    ? new WslGitWorkspaceProvisioner({ executor: wslExecutor, bootstrapDir: dockerBootstrapDir, logger: (message, data) => app.log.debug(data, message) })
    : undefined;
  const gitProvisioning = new InstanceGitWorkspaceProvisioningController(state.controlledInstances, {
    context: (instance) => state.context(instance),
    run: (context, options) => {
      const runtime = state.requireRuntime(context.instance.runtimeId);
      if (runtime.type === "wsl") {
        if (!wslGitProvisioning || !wslProvisioner) {
          throw Object.assign(new Error(`The WSL runtime is not configured on this node; cannot provision the Git workspace for ${context.instance.id}.`), {
            statusCode: 503,
            code: "GIT_WORKSPACE_PROVISIONING_UNSUPPORTED",
          });
        }
        const distroName = wslProvisioner.distroNameForInstance({ id: context.instance.id, containerName: context.instance.runtime.containerName });
        return wslGitProvisioning.provision(context, distroName, { onOutput: options.onOutput, signal: options.signal });
      }
      return dockerExecutor.provisionGitWorkspaceStreaming(context, {
        onOutput: options.onOutput,
        signal: options.signal,
      });
    },
    sync: () => eventForwarder.syncNow(),
    diagnostic: lifecycleLoggers.diagnostic,
    warn: lifecycleLoggers.warn,
    publish: (type, payload, instanceId) => eventForwarder.publish(type, payload, { instanceId }),
    runInstanceOperation: (instanceId, operation) => instanceOperations.run(instanceId, operation),
  });

  const provisionInstanceGit = (instance: ControlledInstance) => {
    const intent = instanceOperations.intent(instance.id);
    void gitProvisioning.provision(instance, async () => {
      await startInstanceWithFailureState(
        instance.id,
        "git-ready",
        () => instanceOperations.isIntentCurrent(instance.id, intent),
        instanceOperations.signal(instance.id, intent),
      ).catch(() => undefined);
    });
  };

  // Built-in project content ships with this node agent and is materialized on
  // this node's host file system, so the catalog is static for the process
  // lifetime and the folders are derived from it: they are never persisted, and
  // an operator can never own or delete them.
  //
  // A node without a local runtime has no use for a host directory, so it is not
  // prepared there; a missing or mismatched bundle degrades to a diagnostic
  // instead of failing startup or instance creation.
  const builtinProjects = kubernetesDeployment ? undefined : loadBuiltinProjectsForApp(lifecycleLoggers, options.builtinProjectsDir);
  if (builtinProjects) {
    const builtinFolders = createBuiltinProjectFolderProjection({
      definitions: builtinProjects,
      targetsDir: paths.builtinProjectTargetsDir,
      nodeId,
    });
    state.attachBuiltinProjectFolders(builtinFolders);
    if (state.nodeRuntimes.list().some((runtime) => runtime.type === "local")) {
      for (const outcome of builtinFolders.prepare()) {
        if (outcome.status === "failed") {
          lifecycleLoggers.diagnostic({
            projectId: outcome.projectId,
            targetDir: outcome.targetDir,
            errorCode: outcome.code,
            error: outcome.message,
          }, "builtin project initialization failed");
          continue;
        }
        app.log.info({ projectId: outcome.projectId, status: outcome.status }, "builtin project ready");
      }
    }
  }

  recoverySupervisor = new NodeAgentRecoverySupervisor({
    state,
    runtimeAdapters,
    convergence,
    replayOperation: (id) => state.requireRuntime(state.requireInstance(id).runtimeId).type === "kubernetes" ? Promise.resolve() : lifecycleOperations.replay(id),
    restoreInstance: (id) => startNodeInstance(state, runtimeAdapters, fetchImpl, id, lifecycleLoggers, resolveInstanceWeb, "restore"),
    autoImport: (instance) => autoImportAgentConfig(fetchImpl, instance, "start", lifecycleLoggers, resolveInstanceWeb),
    provisionImage: provisionInstanceImage,
    provisionGit: provisionInstanceGit,
    stopImageProvisioning: () => imageProvisioning.stop(),
    stopGitProvisioning: () => gitProvisioning.stop(),
    usesManagedArtifact,
    warn: lifecycleLoggers.warn,
    error: (data, message) => app.log.error(data, message),
    runInstanceOperation: (instanceId, operation) => instanceOperations.run(instanceId, operation),
  });

  // Phase 8.6/8.7：WSL 保活会话监督。distro 生命周期由活跃 `wsl.exe` 会话决定（D13），
  // desired lifecycle 为 running 的实例 MUST 持有常驻会话；丢失时重建并等待单元与端点健康，
  // 并把「会话丢失/被回收」与「实例自身崩溃」区分开。
  const wslSessionSupervisor = wslExecutor && wslProvisioner && runtimeAdapters.has("wsl")
    ? new WslSessionSupervisor({
      listRunningInstances: () => state.listInstances()
        .filter((instance) => state.requireRuntime(instance.runtimeId).type === "wsl")
        .filter((instance) => ["registering", "registered", "running", "unhealthy"].includes(instance.status))
        .map((instance) => ({
          id: instance.id,
          distroName: wslProvisioner.distroNameForInstance({ id: instance.id, containerName: instance.runtime.containerName }),
        })),
      holdSession: (distroName) => wslExecutor.holdSession(distroName),
      sessionAlive: (distroName) => wslExecutor.sessionAlive(distroName),
      releaseSession: (distroName) => wslExecutor.releaseSession(distroName),
      distroState: (distroName) => wslExecutor.distroState(distroName),
      ensureDistroRunning: async (distroName) => {
        await wslExecutor.ensureDistroRunning(distroName);
      },
      unitActive: (distroName) => wslExecutor.unitActive(distroName, WSL_UNIT_NAME),
      waitForEndpointHealthy: async (id) => (await probeInstanceEndpoint(fetchImpl, state.requireInstance(id), resolveInstanceWeb)) === "reachable",
      onDiagnostic: (event) => {
        if (event.code === "WSL_SESSION_RECOVERED") app.log.info(event, event.message);
        else app.log.warn(event, event.message);
        eventForwarder.syncNow();
      },
      onSessionLost: (id, distroName) => {
        recoverySupervisor.allowRecovery(id);
        lifecycleLoggers.warn({ instanceId: id, distroName }, "wsl keep-alive session lost; the supervisor will rebuild it");
        eventForwarder.syncNow();
      },
    })
    : undefined;

  // Runtime availability is the authoritative explanation for instances whose
  // base runtime is gone. Probing it in the background keeps the persisted
  // runtime record fresh, resumes instance recovery as soon as the runtime comes
  // back, and stops recovery cycles from driving instance phases while it is down.
  const runtimeAvailability = new RuntimeAvailabilityMonitor({
    listTargets: () => state.nodeRuntimes.list().flatMap((runtime) => {
      let check: ((runtime: NodeRuntime) => Promise<Partial<NodeRuntime>>) | undefined;
      try {
        const adapter = runtimeAdapters.forRuntime(runtime);
        check = adapter.check?.bind(adapter);
      } catch {
        // Runtimes without a local adapter (for example kubernetes) are not probeable here.
        return [];
      }
      if (!check) return [];
      return [{
        runtime,
        probe: () => check(state.requireRuntime(runtime.id)),
      }];
    }),
    apply: (runtime, patch) => {
      state.recordRuntimeProbe(runtime.id, patch);
    },
    onAvailable: (next, previous) => {
      app.log.info({ runtimeId: next.id, runtimeType: next.type, previousStatus: previous.status }, "node runtime became available; resuming instance recovery");
      recoverySupervisor.notifyRuntimeAvailable();
    },
    onUnavailable: (next, previous) => {
      app.log.warn({
        runtimeId: next.id,
        runtimeType: next.type,
        previousStatus: previous.status,
        error: runtimeDaemonError(next),
      }, "node runtime is unavailable; instance recovery is paused until it returns");
    },
    onProbeError: (runtime, error) => {
      app.log.warn({ runtimeId: runtime.id, runtimeType: runtime.type, error }, "node runtime availability probe failed");
    },
    onCycleError: (error) => {
      app.log.warn({ error }, "node runtime availability cycle failed");
    },
  }, {
    intervalMs: runtimeAvailabilityIntervalMs(process.env.TASK_HANDOFF_RUNTIME_AVAILABILITY_INTERVAL_MS),
  });

  const updateController = new NodeUpdateController({
    nodeId,
    jobs: state.updateJobs,
    runCommand: updateCommandRunner,
    currentRuntimeVersion: desiredControlledInstanceVersion,
    listInstances: () => state.listInstances(),
    onReleaseObserved: (channel) => eventForwarder.publish(NODE_AGENT_RELEASE_OBSERVED_EVENT, { channel }, { nodeId }),
    moduleDir: import.meta.url ? path.dirname(fileURLToPath(import.meta.url)) : __dirname,
    desktopBundled: process.env.TASK_HANDOFF_DESKTOP_BUNDLED_RUNTIME === "1",
    managedUpdateSupport: options.managedUpdateSupport || ((selection) => {
      if (process.env.TASK_HANDOFF_DESKTOP_BUNDLED_RUNTIME === "1") {
        return { supported: false, reason: "This node is updated by the desktop installer." };
      }
      if ((options.platform || process.platform) !== "linux") {
        return { supported: false, reason: "Managed server updates require Linux and systemd." };
      }
      if (typeof process.getuid === "function" && process.getuid() !== 0) {
        return { supported: false, reason: "Managed server updates require the node agent to run as root." };
      }
      if (!fs.existsSync("/run/systemd/system")) {
        return { supported: false, reason: "Managed server updates require an active systemd host." };
      }
      if (selection.packageName === "@task-handoff/server" && !process.env.TASK_HANDOFF_CONTROL_PLANE_HEALTH_URL?.trim()) {
        return { supported: false, reason: "Managed server updates require a local control-plane health URL." };
      }
      if (!process.env.TASK_HANDOFF_NODE_AGENT_IPC_PATH?.trim()) {
        return { supported: false, reason: "Managed server updates require the node-agent IPC readiness endpoint." };
      }
      return { supported: true };
    }),
  });

  app.setErrorHandler((error, request, reply) => {
    const payload = errorPayload(error);
    if (diagnosticLogsEnabled || payload.statusCode >= 500) {
      const log = payload.statusCode >= 500 ? app.log.error.bind(app.log) : app.log.warn.bind(app.log);
      log(
        {
          method: request.method,
          url: request.url,
          statusCode: payload.statusCode,
          errorCode: payload.code,
          error: payload.message,
        },
        "node agent request failed",
      );
    }
    reply.code(payload.statusCode).send({
      error: {
        code: payload.code,
        message: payload.message,
        ...(payload.details ? { details: payload.details } : {}),
        ...(error && typeof error === "object" && typeof (error as { expectedVersion?: unknown }).expectedVersion === "string"
          ? { expectedVersion: (error as { expectedVersion: string }).expectedVersion }
          : {}),
        ...(error && typeof error === "object" && typeof (error as { actualVersion?: unknown }).actualVersion === "string"
          ? { actualVersion: (error as { actualVersion: string }).actualVersion }
          : {}),
        ...(error && typeof error === "object" && typeof (error as { phase?: unknown }).phase === "string"
          ? { phase: (error as { phase: string }).phase }
          : {}),
        ...(error && typeof error === "object" && typeof (error as { retryable?: unknown }).retryable === "boolean"
          ? { retryable: (error as { retryable: boolean }).retryable }
          : {}),
        ...(error && typeof error === "object" && typeof (error as { blockingInstanceCount?: unknown }).blockingInstanceCount === "number"
          ? { blockingInstanceCount: (error as { blockingInstanceCount: number }).blockingInstanceCount }
          : {}),
      },
    });
  });

  app.addHook("preHandler", async (request) => {
    if (containerIpcRequests.has(request.raw)) {
      if (isInstanceReportRoute(request.url, request.method)) return;
      const error = new Error("Container IPC only accepts instance-scoped node agent requests.");
      Object.assign(error, { statusCode: 401, code: "NODE_AGENT_CONTAINER_IPC_ROUTE_FORBIDDEN" });
      throw error;
    }
    // Relay routes authenticate the calling controlled instance with its
    // registration token, so they opt out of the node-agent management auth
    // hook and are handled by ModelRelayService instead.
    const relayPathname = request.url.split("?")[0];
    // Same-image Kubernetes readiness probe; local IPC only, no identity data.
    if (relayPathname === "/api/node-agent/ready" && isUnixSocketRequest(request)) return;
    if (parseModelRelayRoutePathname(relayPathname)) return;
    const hmacKeyId = pairedHmac.verify(request);
    if (hmacKeyId) {
      if (identity.isRevokedPairing(hmacKeyId) && !isPairingSelfRevokeRoute(request.url)) {
        const error = new Error("The node agent pairing used for this request has been revoked.");
        Object.assign(error, { statusCode: 401, code: "NODE_AGENT_HMAC_KEY_REVOKED" });
        throw error;
      }
      request.nodeAgentAuthKeyId = hmacKeyId;
      return;
    }
    if (isUnixSocketRequest(request)) {
      if (token && bearerToken(request.headers) !== token) {
        const error = new Error("Invalid node agent token.");
        Object.assign(error, { statusCode: 401, code: "NODE_AGENT_UNAUTHORIZED" });
        throw error;
      }
      request.nodeAgentLocalManagerAuth = true;
      return;
    }
    if (isPairingCompleteRoute(request.url)) {
      return;
    }
    if (isInstanceReportRoute(request.url, request.method)) {
      return;
    }
    if (pairedHmac.hasRemoteSecrets()) {
      const error = new Error("Node agent HMAC signature is required.");
      Object.assign(error, { statusCode: 401, code: "NODE_AGENT_HMAC_SIGNATURE_REQUIRED" });
      throw error;
    }
    if (!isLocalStaticKeyConnection(request)) {
      const error = new Error("Local node agent access is only accepted from loopback or local IPC connections.");
      Object.assign(error, { statusCode: 401, code: "NODE_AGENT_LOCAL_TOKEN_REQUIRES_LOOPBACK" });
      throw error;
    }
    if (token && bearerToken(request.headers) !== token) {
      const error = new Error("Invalid node agent token.");
      Object.assign(error, { statusCode: 401, code: "NODE_AGENT_UNAUTHORIZED" });
      throw error;
    }
    request.nodeAgentLocalManagerAuth = true;
  });

  app.addHook("onClose", async () => {
    stories.stopAccepting();
    storyRepository.stopAccepting();
    const drainDiagnosticMs = Number(process.env.TASK_HANDOFF_STORY_DRAIN_DIAGNOSTIC_MS) || DEFAULT_STORY_DRAIN_DIAGNOSTIC_MS;
    const drainDiagnostic = setTimeout(() => {
      app.log.warn({ pendingStoryIds: stories.coordinator.pendingStoryIds() }, "Story storage drain deadline reached; waiting for accepted operations and preserving recovery intents");
    }, drainDiagnosticMs);
    drainDiagnostic.unref();
    try {
      clearInterval(agentRunReconcileTimer);
      await agentRunCoordinator.stop();
      await storyScheduler.stop();
      clearInterval(persistenceMaintenanceTimer);
      clearInterval(activeLogMaintenanceTimer);
      runtimeMetrics.stop();
      runtimeAvailability.stop();
      assistantProfile.stop();
      eventForwarder.stop();
      await wslSessionSupervisor?.stop();
      await kubernetesAccess?.stop();
      await kubernetesBootstrapSupervisor?.stop();
      await kubernetesSupervisor?.stop();
      await kubernetesClient?.stop();
      await recoverySupervisor.stop();
      await stories.drain();
      await storyRepository.close();
    } finally {
      clearTimeout(drainDiagnostic);
    }
  });

  app.decorate("nodeAgentRestoreManagedInstances", () => recoverySupervisor.restoreManagedInstances());
  app.decorate("nodeAgentEnsureDefaultWorkspaceInstance", () => kubernetesDeployment
    ? { status: "already-initialized" }
    : state.ensureDefaultWorkspaceInstance());
  app.decorate("nodeAgentEnsureDefaultAssistant", async (defaultInstanceId?: string) => {
    try {
      await assistantProfile.initialize();
    } catch (error) {
      app.log.warn({ error }, "assistant profile initialization failed; the assistant session path will fail closed");
    }
    try {
      const result = await assistantStories.initialize(defaultInstanceId);
      eventForwarder.publish(NODE_AGENT_CAPABILITIES_CHANGED_EVENT_TYPE, {}, { nodeId });
      return result;
    } finally {
      assistantProfile.start();
    }
  });
  app.decorate("nodeAgentRecoverManagedInstances", () => recoverySupervisor.recoverManagedInstances());
  app.decorate("nodeAgentStartRecoverySupervisor", () => recoverySupervisor.start());
  app.decorate("nodeAgentStartRuntimeAvailabilityMonitor", () => runtimeAvailability.start());
  app.decorate("nodeAgentStartWslSessionSupervisor", () => wslSessionSupervisor?.start());
  // Docker 式拉取（10.8）：启动后在后台预热期望版本的 base 模板，避免把大体积下载放进创建请求。
  app.decorate("nodeAgentPrefetchWslBaseTemplate", async () => {
    await wslProvisioner?.prefetchBaseTemplate();
  });

  app.get("/api/node-agent/ready", async (request, reply) => {
    if (!isUnixSocketRequest(request)) return reply.code(403).send({ error: { code: "NODE_AGENT_IPC_REQUIRED", message: "Readiness is available only through local IPC." } });
    const ready = !kubernetesRuntime || kubernetesReady();
    return reply.code(ready ? 200 : 503).send({ data: { ready } });
  });

  const nodeAgentCapabilityDocument = () => ({
    notifications: true,
    automaticCompletionNotifications: true,
    cloudRelayReplacement: true,
    modelEndpointProbe: true,
    managedModels: {
      multiEntityAssignment: true,
      privateModelCatalog: true,
      stableModelIdentity: true,
      requestMappings: true,
      providerCapabilities: true,
      // Protocol capabilities follow the registered adapters: the switch is
      // node configuration and deliberately not part of this document.
      modelRelay: (() => {
        const protocols = modelRelay.protocolCapabilities();
        return { protocols, streaming: protocols.length > 0, unknownModelPolicy: true, imagePruning: true, concurrency: true };
      })(),
    },
    aiSessionHistoryLimit: true,
    aiSessionAttachmentRetention: true,
    aiSessionFileAttachmentLimit: true,
    aiSessionNextInputSuggestion: true,
    aiSessionNextInputSuggestionReasoningEffort: true,
    aiSessionNextInputSuggestionModelSelection: true,
    codexManagedSettings: true,
    openCodeBriefToolUpdates: true,
    builtInAgentToolSettings: true,
    controlPlaneTrust: true,
    thMiniAppStore: {
      install: thMiniAppsEnabled,
      packageDownload: thMiniAppsEnabled,
      storeOrigin: thMiniAppsEnabled,
    },
    folderPlaces: true,
    folderPages: true,
    localFolderNameUpdate: true,
    localInstancePrimaryFolder: true,
    updateObservation: true,
    kubernetes: kubernetesCapabilities(),
    ...(kubernetesAdapter ? { retainedStorage: true } : {}),
    managedGitCredentials: { registry: true, runtimeBroker: true, workspaceProvisioning: { docker: runtimeAdapters.has("docker"), kubernetes: Boolean(kubernetesAdapter), local: false, wsl: runtimeAdapters.has("wsl") } },
    stories: {
      enabled: true,
      agentTools: true,
      agentToolCapabilities: { policy: true, actions: true, automations: true, aiSessionRead: true, decisions: true, thMiniApps: thMiniAppsEnabled },
      contextSettings: { settings: true, projects: true, sessionPrompting: true },
      documentListLimit: true,
      automationSessionMode: true,
      ...(assistantStories.status().ready
        ? { assistantStories: { defaultEntry: true, workspaceUpdate: true, visibility: true } }
        : {}),
      sessionRetention: true,
      maxFileBytes: 32 * 1024 * 1024,
      maxBatchPaths: 20,
    },
    agentExecution: (() => {
      const combinations = [agentRunExecutionCombination];
      return {
        definitions: true,
        runs: true,
        orchestration: {
          storyEntryAuthorization: true,
          orchestrations: true,
          runMembers: true,
          manualRuns: true,
        },
        sharedSpace: { enabled: true, runtimes: ["docker" as const] },
        combinations,
      };
    })(),
  });

  app.get("/api/node-agent/health", async () => {
    const hostname = os.hostname().trim();
    return {
      data: {
        ok: true,
        role: "node-agent",
        ...(hostname ? { hostname } : {}),
        process: {
          pid: process.pid,
          ...(NODE_AGENT_PROCESS_START_IDENTITY ? { startIdentity: NODE_AGENT_PROCESS_START_IDENTITY } : {}),
        },
        listener: {
          host: "127.0.0.1",
          port: state.currentListenerPort,
        },
        nodeId,
        platform: finalComputerPlatform(platform),
        arch: process.arch,
        protocolVersion: CONTROL_PLANE_PROTOCOL_VERSION,
        capabilities: nodeAgentCapabilityDocument(),
        build: buildInfo("node-agent"),
        instanceProxy: { ...instanceProxyMetrics },
        eventTransport: eventForwarder.eventTransportHealth(),
        serverTime: new Date().toISOString(),
      },
    };
  });

  // Controlled instances authenticate with their registration credential. The
  // machine-wide health endpoint also requires node pairing HMAC, so instances
  // cannot use it for capability discovery.
  app.get("/api/node-agent/instances/:id/capabilities", async (request) => {
    const { id } = z.object({ id: z.string().trim().min(1).max(120) }).parse(request.params);
    state.authenticateInstance(id, bearerToken(request.headers));
    return { data: nodeAgentCapabilityDocument() };
  });

  app.post("/api/node-agent/instances/:id/config-sync-root", async (request) => {
    const { id } = z.object({ id: z.string().trim().min(1).max(120) }).parse(request.params);
    const instance = state.authenticateInstance(id, bearerToken(request.headers));
    const { expectedPrimaryFolder } = z.object({ expectedPrimaryFolder: ConfigSyncPrimaryFolderSchema.optional() }).parse(request.body);
    return { data: { path: state.configSyncRoot(instance, expectedPrimaryFolder) } };
  });

  const requireListenerManager = (request: { ip?: string; socket: { remoteAddress?: string; remoteFamily?: string } }) => {
    if (!isUnixSocketRequest(request)) {
      const error = new Error("Node agent TCP listener settings are available only over local Unix IPC.");
      Object.assign(error, { statusCode: 403, code: "NODE_AGENT_LISTENER_LOCAL_IPC_ONLY" });
      throw error;
    }
    if (!app.nodeAgentListenerManager) {
      const error = new Error("Node agent TCP listener manager is not initialized.");
      Object.assign(error, { statusCode: 503, code: "NODE_AGENT_LISTENER_UNAVAILABLE" });
      throw error;
    }
    return app.nodeAgentListenerManager;
  };

  registerExternalListenerSettingsRoutes(app, requireListenerManager);

  registerNodeUpdateRoutes(app, updateController, state.updateJobs);
  const unwatchUpdateJobs = state.updateJobs.watchCommits(
    (job) => {
      eventForwarder.publish(NODE_AGENT_UPDATE_COMMITTED_EVENT, { jobId: job.id }, { nodeId });
      if (["failed", "degraded", "succeeded"].includes(job.status)) updateController.refreshObservedReleases();
    },
    (error) => app.log.warn({ error, nodeId }, "node update commit observation failed"),
  );
  app.addHook("onClose", async () => {
    unwatchUpdateJobs();
    updateController.close();
  });

  registerNodeAgentIdentityRoutes(app, {
    identity,
    nodeId,
    nodeName: () => state.node.name,
    fetchImpl,
    reverseTunnels: () => app.nodeAgentReverseTunnels,
    onTrustChanged: ({ decision, revokedPin, retried }) => {
      if (decision) publishControlPlaneTrustRequest(decision.request);
      for (const pin of decision?.revokedPins ?? []) {
        publishControlPlaneTrustInvalidation({ controlPlaneId: pin.controlPlaneId, pinId: pin.id });
        cloudRelay.controlPlaneTrustChanged(pin);
      }
      if (revokedPin) {
        publishControlPlaneTrustInvalidation({ controlPlaneId: revokedPin.controlPlaneId, pinId: revokedPin.id });
        cloudRelay.controlPlaneTrustChanged(revokedPin);
      }
      if (decision?.pin) cloudRelay.pollNow();
      else if (decision) cloudRelay.controlPlaneTrustChanged();
      if (retried) {
        publishControlPlaneTrustRequest(retried);
        cloudRelay.controlPlaneTrustRetried(retried);
      }
    },
  });

  const publicRuntime = (runtime: NodeRuntime) => runtimeAdapters.projectRuntime(runtime);
  registerRuntimeRoutes(app, {
    listRuntimes: () => state.nodeRuntimes.list().map(publicRuntime),
    createRuntime: (input) => publicRuntime(state.createRuntime(input)),
    updateRuntime: (id, input) => publicRuntime(state.updateRuntime(id, input)),
    deleteRuntime: (id) => state.deleteRuntime(id),
    checkRuntime: async (id) => {
      // Manual checks share the monitor's transition handling so a runtime that
      // comes back here also resumes instance recovery.
      if (await runtimeAvailability.checkRuntime(id)) return publicRuntime(state.requireRuntime(id));
      const runtime = state.requireRuntime(id);
      if (runtime.type === "kubernetes") { onKubernetesChange?.(); return publicRuntime(state.requireRuntime(id)); }
      return publicRuntime(await state.checkRuntime(id, runtimeAdapters.forRuntime(runtime)));
    },
    listLocalFolders: () => state.listLocalFolders(),
    listFolderPlaces: folderPlaces,
    listFolderPage,
    listFolderTree,
    createLocalFolder: (input) => state.createLocalFolder(input),
    updateLocalFolder: (id, input) => state.updateLocalFolder(id, input),
    deleteLocalFolder: (id) => {
      const deleted = state.deleteLocalFolder(id);
      if (deleted) eventForwarder.syncNow();
      return deleted;
    },
  });

  registerNodeModelRoutes(app, state.modelRegistry, (id) => syncAssignedModelEnvironment(fetchImpl, state, id, lifecycleLoggers.warn, resolveInstanceWeb), fetchImpl);

  const modelRelay = new ModelRelayService({
    resolver: new NodeModelRelayResolver(state.modelRegistry),
    adapters: createModelRelayAdapters(),
    imagePruning: () => state.modelRelaySwitch.imagePruning(),
    concurrency: () => state.modelRelaySwitch.concurrency(),
    log: app.log,
    fetchImpl,
  });
  app.decorate("nodeAgentModelRelay", modelRelay);
  modelRelay.registerRoutes(app);

  // The relay switch is node-scoped configuration, not a capability. Both the
  // settings route and the durable resolver read one live switch; toggling it
  // re-materializes assigned instances so their projected catalog follows
  // without restarting node-agent or any controlled instance.
  const modelRelaySettings = new NodeModelRelaySettings({
    settings: createRuntimeSettingsFile(paths, bootstrapExternalListener("127.0.0.1", port)),
    registry: state.modelRegistry,
    relaySwitch: state.modelRelaySwitch,
  });
  modelRelaySettings.restore();
  registerNodeModelRelaySettingsRoutes(app, modelRelaySettings, async (current) => {
    for (const instanceId of state.modelRegistry.assignedInstanceIds()) {
      await syncAssignedModelEnvironment(fetchImpl, state, instanceId, lifecycleLoggers.warn, resolveInstanceWeb);
    }
    if (!current.enabled) await modelRelay.drainActive();
  });

  registerNodeGitCredentialRoutes(app, state);
  registerNodeAgentDefinitionRoutes(app, agentDefinitions);
  registerNodeAgentOrchestrationRoutes(app, agentOrchestrations);
  registerNodeAgentRunRoutes(app, agentRuns, state);
  registerNodeStoryAgentEntryRoutes(app, storyAgentEntries);
  registerNodeStoryRoutes(app, state, stories, {
    fetchImpl,
    resolveInstanceWeb,
    onRetentionSettingsChanged: () => storyIdleRetention.reconcile(),
    commands: storyCommands,
    scheduler: storyScheduler,
    toolPolicy: storyToolPolicy,
    actionExecution: storyActionExecution,
    aiSessionRead: storyAiSessionRead,
    aiSessionProjection: eventForwarder,
    contextSettings: storyContextSettings,
    contextResolution: storyContextResolution,
    decisions: storyDecisions,
    senderControlPlaneIdForRequest,
    agentRuns,
    ...(thMiniAppsEnabled ? { thMiniApps, ...(thMiniAppDebug ? { thMiniAppDebug } : {}) } : {}),
    onToolPolicyInvalidated: (event) => storyToolPolicyInvalidation.notify(event),
    assistantStories,
  });
  registerSessionTriggerSourceAuthorizationRoutes(app, state, { aiSessionProjection: eventForwarder });
  registerNotificationRoutes(app, notifications);

  registerEnvironmentTemplateRoutes(app, environmentTemplates);
  if (kubernetesAdapter && kubernetesRuntime) registerRetainedStorage(app, state, kubernetesAdapter, kubernetesRuntime.id,
    () => assertRuntimeOperation(state.requireRuntime(kubernetesRuntime.id), 'create'), () => eventForwarder.syncNow());

  registerInstanceManagementRoutes(app, {
    list: () => state.listInstances(),
    create: async (input) => {
      const runtime = state.requireRuntime(input.runtimeId);
      assertRuntimeOperation(runtime, "create");
      await runtimeAdapters.forRuntime(runtime).assertCreateAvailable?.({
        deferWithoutLocalImage: input.environmentSource?.type !== "template",
      });
      return input.environmentSource?.type === "template"
        ? environmentTemplates.runTemplateOperation(input.environmentSource.environmentTemplateId, () => state.createInstance(input, publicRuntime))
        : state.createInstance(input, publicRuntime);
    },
    retryImageProvisioning: (id) => imageProvisioning.retry(id),
    retryGitProvisioning: (id) => gitProvisioning.retry(id),
    update: (id, input) => {
      const current = state.requireInstance(id);
      const subagentModel = input.config?.codexSettings?.multiAgent.defaultModel;
      if (subagentModel) {
        const entity = state.modelRegistry.privateCatalog(id).entities.find((candidate) => candidate.id === subagentModel.modelEntityId
          && candidate.protocols.includes("openai-responses"));
        const entry = entity && (selectModelNameEntry(entity.modelNames, subagentModel.modelUpstreamName ?? subagentModel.modelName)
          ?? selectModelNameEntry(entity.modelNames, subagentModel.modelName));
        if (!entry) {
          throw Object.assign(new Error("The Codex subagent model must be assigned to this instance."), {
            statusCode: 400,
            code: "CODEX_SUBAGENT_MODEL_UNAVAILABLE",
          });
        }
      }
      const suggestionModel = input.config?.aiSessionNextInputSuggestionModelSelection;
      if (suggestionModel) {
        const entity = state.modelRegistry.privateCatalog(id).entities.find((candidate) => candidate.id === suggestionModel.modelEntityId
          && (candidate.protocols.includes("openai-responses") || candidate.protocols.includes("openai-chat-completions")));
        const entry = entity && (selectModelNameEntry(entity.modelNames, suggestionModel.modelUpstreamName ?? suggestionModel.modelName)
          ?? selectModelNameEntry(entity.modelNames, suggestionModel.modelName));
        if (!entry) {
          throw Object.assign(new Error("The suggestion model must be assigned to this instance."), {
            statusCode: 400,
            code: "AI_SESSION_NEXT_INPUT_SUGGESTION_MODEL_UNAVAILABLE",
          });
        }
      }
      const nextConfig = mergeControlledInstanceConfig(current.config, input.config);
      assertCodexBuiltinProviderTransition({
        paths,
        runtimeType: state.requireRuntime(current.runtimeId).type,
        instanceId: current.id,
        current: current.config,
        next: nextConfig,
      });
      const { primaryFolderId, ...settings } = input;
      return state.controlledInstances.put(ControlledInstanceSchema.parse({
        ...current,
        ...settings,
        ...(primaryFolderId !== undefined ? state.primaryFolderPatch(current, primaryFolderId) : {}),
        config: nextConfig,
        updatedAt: now(),
      }));
    },
    register: (id, input, registrationToken) => state.registerInstance(id, input, registrationToken),
    heartbeat: (id, input, registrationToken) => state.heartbeatInstance(
      id,
      eventForwarder.gateHeartbeatAiSessions(id, input),
      registrationToken,
    ),
    sanitizeReport: sanitizeCrossVersionInstanceReport,
    afterCreate: (instance) => {
      eventForwarder.syncNow();
      if (instance.imageProvisioning) provisionInstanceImage(instance);
    },
    afterImageRetry: (instance) => {
      eventForwarder.syncNow();
      provisionInstanceImage(instance);
    },
    afterGitRetry: (instance) => {
      eventForwarder.syncNow();
      provisionInstanceGit(instance);
    },
    afterUpdate: async (instance) => {
      eventForwarder.syncNow();
      await Promise.all([
        syncAiSessionPersistenceSettings(instance.id),
        syncManagedProviderSettings(instance.id),
        syncAiSessionNextInputSuggestionSettings(instance.id),
      ]);
    },
    afterReport: (instance, report) => {
      eventForwarder.syncNow();
      void storyScheduler.reconcileInstances(report === "heartbeat" ? instance.id : undefined).catch((error) => app.log.warn({ error, instanceId: instance.id }, "Story scheduler reconciliation failed"));
      reconcileReportedEndpoint(instance);
      void syncAiSessionPersistenceSettings(instance.id);
      void syncManagedProviderSettings(instance.id);
      void syncAiSessionNextInputSuggestionSettings(instance.id);
      // Registration is the first report that carries the instance's declared
      // capabilities, so it is also the first moment the assigned catalog can be
      // projected for the process this node agent just started.
      void convergeAssignedModelEnvironment.converge(instance, report);
      void storyIdleRetention.reconcile();
      void instanceIdleRetention.reconcile();
      if (report === "register") {
        logDiagnostic({ instanceId: instance.id, action: report, protocolVersion: instance.protocolVersion, build: instance.build, targetStatus: instance.targetStatus, targetStrategy: instance.target.strategy }, "node instance registered");
      } else {
        logDiagnostic({ instanceId: instance.id, action: report, status: instance.status, health: instance.health, protocolVersion: instance.protocolVersion, build: instance.build, targetStatus: instance.targetStatus, apps: instance.apps.runningCount }, "node instance heartbeat accepted");
      }
      if (usesManagedArtifact(instance) && (!instance.ready || instance.runtimeVersion?.phase !== "matched")
        && !["stop", "delete"].includes(state.instanceOperationIntent(instance.id)?.action ?? "")
        && supportsNodeRuntimeOperation({ kubernetes: kubernetesCapabilities() }, state.requireRuntime(instance.runtimeId), "upgrade")) {
        void convergence.schedule(instance.id).catch((error) => app.log.error({ instanceId: instance.id, error }, `runtime convergence after ${report} failed`));
      }
    },
  });

  app.get("/api/node-agent/events", { websocket: true }, (socket, request) => {
    const ws = socket as WebSocket;
    ws.send(JSON.stringify({ type: "node-agent.events.connected", nodeId, serverTime: new Date().toISOString() }));
    const query = request.query as { aiSessionTransient?: string };
    const dispose = eventForwarder.addOutput(ws, { expectsTransientSubscription: query.aiSessionTransient === "1" });
    ws.on("message", (raw) => {
      try {
        const message = JSON.parse(String(raw)) as Record<string, unknown>;
        if (message.type === "subscribe" && (message.aiSessionTransient !== undefined || message.metricInstanceIds !== undefined)) {
          eventForwarder.setOutputSubscription(ws, message.aiSessionTransient ?? {}, message.eventEnvelopeVersion, message.aiSessionHierarchy, message.metricInstanceIds);
        }
      } catch {
        // Event subscription updates are additive; malformed updates leave the compatibility stream unchanged.
      }
    });
    ws.on("close", dispose);
    ws.on("error", dispose);
  });

  app.get("/api/node-agent/docker/images", async () => ({
    data: await listLocalDockerImages(options.dockerCommandRunner),
  }));

  app.get("/api/node-agent/instances/:id/metrics", async (request) => {
    const id = (request.params as { id: string }).id;
    const instance = state.requireInstance(id);
    assertRuntimeOperation(state.requireRuntime(instance.runtimeId), "metrics");
    if (state.requireRuntime(instance.runtimeId).type !== "docker") {
      const error = new Error(`Runtime type ${state.requireRuntime(instance.runtimeId).type} does not provide resource metrics.`);
      Object.assign(error, { statusCode: 409, code: "INSTANCE_METRICS_UNSUPPORTED" });
      throw error;
    }
    return { data: await runtimeMetrics.snapshot(id) };
  });

  const lifecycleOperations = registerInstanceLifecycleRoutes(app, {
    requestOperation: (id, request) => {
      const accepted = state.requestInstanceOperation(id, request);
      if (accepted.runtime.kind === "kubernetes") kubernetesSupervisor?.notify(id, true);
      return accepted;
    },
    operationIntent: (id) => state.instanceOperationIntent(id),
    requireInstance: (id) => state.requireInstance(id),
    requireRuntime: (id) => state.requireRuntime(id),
    putInstance: (instance) => state.controlledInstances.put(instance),
    deleteInstance: (id, retain) => state.removeInstance(id, retain),
    applyLifecycle: (id, event) => state.applyInstanceLifecycle(id, event),
    context: (instance, modelEnv) => state.context(instance, modelEnv),
    setGitWorkspaceProvisioning: (input) => state.setGitWorkspaceProvisioning(input),
    discardGitWorkspaceProvisioning: (id) => state.discardGitWorkspaceProvisioning(id),
    gitWorkspaceProvisioningStatus: (id) => state.gitWorkspaceProvisioningStatus(id),
  }, runtimeAdapters, convergence, {
    assertOperation: (id, operation) => assertRuntimeOperation(state.requireRuntime(state.requireInstance(id).runtimeId), operation),
    start: (id, shouldContinue, signal) => startInstanceWithFailureState(id, "request", shouldContinue, signal),
    sync: () => eventForwarder.syncNow(),
    isManaged: usesManagedArtifact,
    probe: (instance) => probeInstanceEndpoint(fetchImpl, instance, resolveInstanceWeb),
    autoImport: (instance) => autoImportAgentConfig(fetchImpl, instance, "restart", lifecycleLoggers, resolveInstanceWeb),
    markRestarted: (id) => recoverySupervisor.markRestored(id),
    allowRecovery: (id) => recoverySupervisor.allowRecovery(id),
    suppressRecovery: (id) => recoverySupervisor.suppressRecovery(id),
    forgetRecovery: (id) => recoverySupervisor.forgetInstance(id),
    completeSuppressedRecovery: (id) => recoverySupervisor.completeSuppressedOperation(id),
    deleteMetadata: (id) => {
      aiSessionPersistenceSyncKeys.delete(id);
      openCodeSettingsSyncKeys.delete(id);
      state.modelRegistry.deleteInstanceMetadata(id);
      state.gitCredentials.removeInstance(id);
      state.gitCredentials.collectUnreferencedPayloads();
      state.discardGitWorkspaceProvisioning(id);
      state.instancePrivateConfigs.delete(id);
    },
    retireInstanceData: (id) => {
      persistenceMaintenance.retire(id);
    },
    revokeDebug: (id) => thMiniAppDebug?.revokeInstance(id),
    releaseEnvironmentImage: (imageId) => environmentTemplates.releaseUnusedImage(imageId),
    diagnostic: logDiagnostic,
  }, instanceOperations);

  const kubernetesSupervisor = kubernetesAdapter && kubernetesRuntime ? new KubernetesRuntimeSupervisor({
    state, adapter: kubernetesAdapter, runtimeId: kubernetesRuntime.id, operations: instanceOperations, convergence,
    desiredVersion: desiredControlledInstanceVersion,
    enabled: () => kubernetesAccess?.canRun() ?? false,
    replay: (id) => lifecycleOperations.replay(id),
    beforeStart: (instance) => convergeAssignedModelEnvironment.arm(instance),
    afterStart: async (instance) => {
      recoverySupervisor.markRestored(instance.id);
      await autoImportAgentConfig(fetchImpl, instance, "start", lifecycleLoggers, resolveInstanceWeb);
    },
    probe: (instance) => probeInstanceEndpoint(fetchImpl, instance, resolveInstanceWeb),
    diagnostic: (instanceId, error) => {
      const instance = state.controlledInstances.get(instanceId);
      const action = state.instanceOperationIntent(instanceId)?.action;
      const storageFailure = error instanceof Error && "code" in error && (error.code === "KUBERNETES_STORAGE_MISSING" || error.code === "KUBERNETES_STORAGE_CHANGED");
      if (instance && (action === "start" || action === "restart") && (isPodStartupFailure(error) || storageFailure)
        && instance.workspace.error !== error.message) {
        state.applyInstanceLifecycle(instanceId, { type: "start-failed", error });
        eventForwarder.syncNow();
      }
      app.log.warn({ instanceId, code: (error as { code?: string }).code ?? "KUBERNETES_RECONCILE_PENDING" }, "Kubernetes instance reconciliation will retry");
    },
  }) : undefined;
  state.instancePrivateConfigs.setOnChanged((id) => kubernetesSupervisor?.notify(id));
  let reportedOrphans = new Set<string>();
  onKubernetesChange = (labels) => {
    if (!kubernetesClient || !kubernetesRuntime || !kubernetesAccess) return;
    syncKubernetesAccess(kubernetesAccess, state.requireRuntime(kubernetesRuntime.id).status, status => {
      state.recordRuntimeProbe(kubernetesRuntime.id, { status });
      eventForwarder.syncNow();
    }, () => {
      eventForwarder.publish(NODE_AGENT_CAPABILITIES_CHANGED_EVENT_TYPE, {}, { nodeId });
      kubernetesAdapter?.notify();
    });
    if (labels?.size) {
      const unmatched = new Set(labels);
      const restoredOwners = state.persistence.topology.kubernetesClaims.restoredOwners();
      for (const { id, runtimeId } of state.listInstances()) {
        if (runtimeId !== kubernetesRuntime.id) continue;
        const key = instanceSelector({ nodeId, runtimeId, instanceId: id })["taskhandoff.com/instance-id"];
        const storageOwnerId = restoredOwners.get(id);
        const storageChanged = storageOwnerId && unmatched.delete(instanceSelector({ nodeId, runtimeId, instanceId: storageOwnerId })['taskhandoff.com/instance-id']);
        if (unmatched.delete(key) || storageChanged) kubernetesSupervisor?.notify(id);
        if (!unmatched.size) return;
      }
    }
    const stale = KUBERNETES_WATCH_KINDS.some((kind) => kubernetesClient.snapshot(kind).stale);
    if (!stale) {
      const orphans = orphanedResources(KUBERNETES_WATCH_KINDS.flatMap((kind) => [...kubernetesClient.snapshot(kind).objects.values()]), {
        nodeId, runtimeId: kubernetesRuntime.id, trackedClaimUids: state.persistence.topology.kubernetesClaims.trackedUids(),
        instanceIds: state.listInstances().filter((instance) => instance.runtimeId === kubernetesRuntime.id).map((instance) => instance.id),
      });
      const current = new Set(orphans.map((object) => `${object.kind}/${object.metadata?.uid}`));
      if ([...current].some((key) => !reportedOrphans.has(key))) {
        // Never publish Kubernetes topology or Secret contents in business state.
        app.log.warn({ code: "KUBERNETES_ORPHANED_RESOURCES", count: current.size }, "Owned resources have no instance record; manual review required, no resources adopted or deleted");
      }
      reportedOrphans = current;
    }
    if (!labels) kubernetesSupervisor?.notify();
  };
  const kubernetesBootstrapSupervisor = kubernetesClient ? new KubernetesBootstrapSupervisor({
    verify: resolveKubernetesBootstrapImage,
    ready: () => { kubernetesBootstrapReady = true; onKubernetesChange?.(); },
    failed: () => {
      kubernetesBootstrapReady = false;
      onKubernetesChange?.();
      app.log.warn({ code: 'KUBERNETES_BOOTSTRAP_IDENTITY_INVALID' }, 'Kubernetes bootstrap verification will retry; existing resources remain manageable');
    },
  }) : undefined;
  app.addHook("onReady", async () => {
    kubernetesAccess?.start();
    kubernetesClient?.start();
    kubernetesBootstrapSupervisor?.start();
  });

  registerManagedDesktopRoutes(app, {
    fetchImpl,
    instanceBase: (id) => resolveInstanceWeb(state.requireInstance(id)),
    instanceCredential: (id) => {
      const token = state.requireInstance(id).registrationToken;
      if (!token) throw Object.assign(new Error("Instance registration token is unavailable."), { code: "INSTANCE_REGISTRATION_TOKEN_MISSING" });
      return token;
    },
  });

  registerThMiniAppRoutes(app, thMiniApps, { enabled: thMiniAppsEnabled, ...(thMiniAppDebug ? { debug: thMiniAppDebug } : {}) });

  let thMiniAppRetentionRunning = false;
  const reconcileThMiniAppRetention = () => {
    if (!thMiniAppsEnabled) return;
    if (thMiniAppRetentionRunning) return;
    thMiniAppRetentionRunning = true;
    void thMiniApps.reconcileRetention().catch((error) => {
      app.log.warn({ error }, "th-mini-app retention reconciliation failed");
    }).finally(() => {
      thMiniAppRetentionRunning = false;
    });
  };
  const thMiniAppRetentionTimer = setInterval(reconcileThMiniAppRetention, 60_000);
  thMiniAppRetentionTimer.unref();
  app.addHook("onClose", () => clearInterval(thMiniAppRetentionTimer));
  reconcileThMiniAppRetention();
  if (thMiniAppsEnabled) void thMiniApps.collectGarbageAll();

  registerInstanceProxyRoutes(app, {
    fetchImpl,
    metrics: instanceProxyMetrics,
    instanceBase: (id) => resolveInstanceWeb(state.requireInstance(id)),
    syncModelEnvironment: (id) => syncAssignedModelEnvironment(fetchImpl, state, id, lifecycleLoggers.warn, resolveInstanceWeb),
    httpUpstreamHeaders: (id, proxyPath, request) => {
      if (isEmbeddedBrowserControlProxyPath(proxyPath)) {
        const token = state.requireInstance(id).registrationToken;
        if (!token) throw Object.assign(new Error("Instance registration token is unavailable."), { code: "INSTANCE_REGISTRATION_TOKEN_MISSING" });
        return { authorization: `Bearer ${token}` };
      }
      if (isAiSessionSenderControlPlanePath(proxyPath)) {
        const controlPlaneId = controlPlaneIdForRequest(request);
        return controlPlaneId ? { [AI_SESSION_SENDER_CONTROL_PLANE_HEADER]: controlPlaneId } : {};
      }
      return {};
    },
    preserveAiSessionSenderHeader: (request, proxyPath) => (
      request.nodeAgentLocalManagerAuth === true && isAiSessionSenderControlPlanePath(proxyPath)
    ),
    webSocketUpstreamHeaders: (id, proxyPath, requestHeaders) => {
      if (proxyPath === "/api/internal/instance-shell") {
        const token = state.requireInstance(id).registrationToken;
        if (!token) throw Object.assign(new Error("Instance registration token is unavailable."), { code: "INSTANCE_REGISTRATION_TOKEN_MISSING" });
        return { authorization: `Bearer ${token}` };
      }
      if (isEmbeddedBrowserControlProxyPath(proxyPath)) {
        const token = state.requireInstance(id).registrationToken;
        if (!token) throw Object.assign(new Error("Instance registration token is unavailable."), { code: "INSTANCE_REGISTRATION_TOKEN_MISSING" });
        return { authorization: `Bearer ${token}`, ...browserControlIdentityHeaders(requestHeaders) };
      }
      return {};
    },
    diagnostic: logDiagnostic,
  });

  registerThctlInstanceConnectionRoutes(app, {
    instanceBase: async (id) => resolveInstanceWeb(state.requireInstance(id)),
    instanceCredential: (id) => {
      const token = state.requireInstance(id).registrationToken;
      if (!token) throw Object.assign(new Error("Instance registration token is unavailable."), { code: "INSTANCE_REGISTRATION_TOKEN_MISSING" });
      return token;
    },
    fetchImpl,
    diagnostic: logDiagnostic,
    controlPlaneIdForRequest,
  });

  return app;
  } catch (error) {
    await storyDatabase.close();
    throw error;
  }
}


export async function listenNodeAgentIpcServer(app: Awaited<ReturnType<typeof createNodeAgentApp>>, ipcPath: string) {
  prepareNodeAgentIpcPath(ipcPath);
  const ipcServer = http.createServer((request, response) => {
    app.server.emit("request", request, response);
  });
  ipcServer.on("upgrade", (request, socket, head) => {
    app.server.emit("upgrade", request, socket, head);
  });
  await new Promise<void>((resolve, reject) => {
    ipcServer.once("error", reject);
    ipcServer.listen(ipcPath, () => {
      ipcServer.off("error", reject);
      resolve();
    });
  });
  return ipcServer;
}

export function nodeAgentContainerIpcPath(dataDir: string) {
  // Docker bind mounts retain the directory inode across node-agent restarts.
  // Keep this outside systemd RuntimeDirectory, which may be removed and recreated.
  return path.join(path.resolve(dataDir), "container-ipc", "node-agent.sock");
}

export async function listenNodeAgentContainerIpcServer(app: Awaited<ReturnType<typeof createNodeAgentApp>>, socketPath: string) {
  prepareNodeAgentIpcPath(socketPath);
  const server = http.createServer((request, response) => {
    containerIpcRequests.add(request);
    app.server.emit("request", request, response);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.off("error", reject);
      resolve();
    });
  });
  return server;
}

// The Desktop shell waits for the node agent's local IPC listener, and a cold
// packaged launch can spend a long time loading modules and opening SQLite
// before that listener exists. These breadcrumbs are written before the pino
// logger exists, so they go straight to stdout, which Desktop redirects into
// node-agent.out.log.
function createNodeAgentStartupReporter(startedAt = Date.now()) {
  return (phase: string, details: Record<string, unknown> = {}) => {
    try {
      process.stdout.write(`${JSON.stringify({
        level: 30,
        time: Date.now(),
        pid: process.pid,
        hostname: os.hostname(),
        ...details,
        elapsedMs: Date.now() - startedAt,
        msg: `node agent ${phase}`,
      })}\n`);
    } catch {
      // Startup breadcrumbs must never fail the boot.
    }
  };
}

export async function runNodeAgentServer(options: RunNodeAgentServerOptions) {
  installLogStreamErrorHandlers();
  const startup = createNodeAgentStartupReporter();
  startup("starting", {
    dataDir: options.dataDir || process.env.TASK_HANDOFF_NODE_AGENT_DATA_DIR || "",
    version: process.env.TASK_HANDOFF_VERSION || "",
  });
  const paths = nodeAgentStorePaths(options.dataDir);
  let lock: ReturnType<typeof acquireNodeAgentSingletonLock>;
  try {
    lock = acquireNodeAgentSingletonLock(defaultNodeAgentSingletonLockPath(), {
      dataDir: paths.dataDir,
    });
  } catch (error) {
    startup("startup failed", { error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
  startup("singleton lease acquired", { lockPath: lock.lockPath });
  try {
    const defaults = bootstrapExternalListener(options.host, options.port);
    const hadPersistedSettings = fs.existsSync(paths.settingsPath);
    const settings = createRuntimeSettingsFile(paths, defaults);
    let listenerConfig = settings.get().externalListener;
    if (process.env.TASK_HANDOFF_NODE_AGENT_PORT_CONFLICT === "allocate") {
      // Port allocation is a process-local recovery path. Persisting a temporary fallback
      // would make a transient duplicate process permanently move the listener and strand
      // existing Docker instances that still connect to the configured endpoint.
      listenerConfig = await allocateNodeAgentExternalListener(listenerConfig);
    }
    const publishActiveListener = (listener: ReturnType<NodeAgentExternalListenerManager["current"]>) => {
      if (!lock.updateDetails({
        dataDir: paths.dataDir,
        host: listener.host,
        port: listener.port,
        instanceId: undefined,
      })) {
        throw new Error("Node agent singleton ownership changed while publishing listener state.");
      }
    };
    const ipcPath = options.ipcPath || process.env.TASK_HANDOFF_NODE_AGENT_IPC_PATH || nodeAgentIpcPath(paths.dataDir);
    const useContainerIpc = (options.platform || process.platform) === "linux";
    const containerIpcPath = useContainerIpc
      ? options.containerIpcPath || process.env.TASK_HANDOFF_NODE_AGENT_CONTAINER_IPC_PATH || nodeAgentContainerIpcPath(paths.dataDir)
      : undefined;
    const effectiveOptions = {
      ...options,
      port: listenerConfig.port,
      ipcPath,
      containerIpcPath,
    };
    const app = await createNodeAgentApp(effectiveOptions);
    startup("application initialized", { ipcPath });
    let defaultWorkspaceInstanceId: string | undefined;
    let defaultWorkspaceReady = false;
    try {
      const initialized = app.nodeAgentEnsureDefaultWorkspaceInstance?.();
      defaultWorkspaceInstanceId = initialized?.instanceId;
      defaultWorkspaceReady = true;
      if (initialized) {
        startup("default workspace instance ensured", {
          status: initialized.status,
          instanceId: initialized.instanceId,
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      startup("default workspace instance initialization failed", { error: message });
      app.log.warn({ error: message }, "default workspace instance initialization failed");
    }
    if (defaultWorkspaceReady) {
      try {
        const initialized = await app.nodeAgentEnsureDefaultAssistant?.(defaultWorkspaceInstanceId);
        if (initialized) {
          startup("default assistant ensured", {
            status: initialized.status,
            storyId: initialized.snapshot.story.id,
            instanceId: initialized.snapshot.assistant.targetInstanceId,
            folderId: initialized.snapshot.assistant.cwdFolderId,
          });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        startup("default assistant initialization failed", { error: message });
        app.log.warn({ error: message }, "default assistant initialization failed");
      }
    }
    const nodeAgentState = app.nodeAgentState;
    if (!nodeAgentState) {
      throw new Error("Node agent state was not initialized.");
    }
    const identity = app.nodeAgentIdentityService;
    if (!identity) throw new Error("Node agent identity service was not initialized.");
    const resolveInstanceNodeAgentUrl = app.nodeAgentResolveInstanceNodeAgentUrl;
    if (!resolveInstanceNodeAgentUrl) throw new Error("Node agent runtime transport resolver was not initialized.");
    const nodeId = identity.resolveNodeId(options.nodeId || process.env.TASK_HANDOFF_NODE_ID);
    const reverseTunnels = createReverseTunnelManager({
      log: app.log,
      inject: (input) => app.inject(input),
      nodeAgentEventForwarder: app.nodeAgentEventForwarder,
      nodeAgentState,
    }, effectiveOptions, paths, nodeId, identity);
    app.decorate("nodeAgentReverseTunnels", reverseTunnels);
    const listenerManager = new NodeAgentExternalListenerManager({
      app,
      state: nodeAgentState,
      settings,
      config: listenerConfig,
      source: hadPersistedSettings ? "persisted" : "bootstrap",
      onActiveListener: publishActiveListener,
      validateUpdate: () => {
        const active = nodeAgentState.listInstances().filter((instance) => !["created", "stopped", "failed"].includes(instance.status));
        const unsupported = active.filter((instance) => instance.targetStatus !== "reachable"
          || !supportsControlledInstanceNodeAgentConnectionUpdate(instance.capabilities));
        if (unsupported.length) {
          throw Object.assign(new Error(`Cannot change the node agent port while ${unsupported.length} controlled instance(s) cannot switch endpoints live.`), {
            statusCode: 409,
            code: "NODE_AGENT_LISTENER_LIVE_UPDATE_UNSUPPORTED",
            details: { instanceIds: unsupported.map((instance) => instance.id) },
          });
        }
      },
      synchronizeUpdate: async () => {
        const active = nodeAgentState.listInstances().filter((instance) => !["created", "stopped", "failed"].includes(instance.status));
        await Promise.all(active.map(async (instance) => {
          const nodeAgentUrl = await resolveInstanceNodeAgentUrl(instance);
          return syncControlledInstanceNodeAgentConnection(options.fetchImpl || fetch, instance, nodeAgentUrl).then((status) => {
            if (status !== "applied") {
              throw new Error(`Controlled instance ${instance.id} did not apply the node-agent endpoint update (${status}).`);
            }
          });
        }));
      },
    });
    app.decorate("nodeAgentListenerManager", listenerManager);
    let ipcServer: http.Server | undefined;
    let containerIpcServer: http.Server | undefined;
    let stopInstallClaim: (() => void) | undefined;
    installGracefulShutdown(app, () => {
      stopInstallClaim?.();
      reverseTunnels.closeAll();
      app.nodeAgentCloudRelay?.stop();
      ipcServer?.close();
      containerIpcServer?.close();
    });
    app.addHook("onClose", async () => {
      stopInstallClaim?.();
      ipcServer?.close();
      containerIpcServer?.close();
      lock.release();
    });
    try {
      await app.ready();
      ipcServer = await listenNodeAgentIpcServer(app, ipcPath);
      startup("ipc listener ready", { ipcPath });
      if (containerIpcPath) containerIpcServer = await listenNodeAgentContainerIpcServer(app, containerIpcPath);
      await listenerManager.start();
      reverseTunnels.connectConfigured();
      app.nodeAgentCloudRelay?.start();
      if (process.env.TASK_HANDOFF_NODE_INSTALL_ID) {
        const failed = () => app.log.warn("Node installation requires operator attention.");
        try {
          const origin = process.env.TASK_HANDOFF_NODE_INSTALL_ORIGIN;
          const cloudOrigin = process.env.TASK_HANDOFF_CLOUD_NODE_INSTALL_ORIGIN;
          const relay = app.nodeAgentCloudRelay;
          const installId = process.env.TASK_HANDOFF_NODE_INSTALL_ID;
          const fingerprint = (value: { nodeId: string; fingerprint: string; origin: string }) => app.log.info(value, "Node installation public fingerprint");
          if (cloudOrigin) {
            if (origin || !relay) throw new Error("Ambiguous or unavailable cloud installation target.");
            stopInstallClaim = startCloudNodeInstallClaim({ relay, origin: cloudOrigin, installId, fingerprint, failed, connected: () => relay.start() });
          } else {
            stopInstallClaim = startNodeInstallClaim({ identity, origin, installId, fingerprint, connected: reverseTunnels.connectConfigured, failed });
          }
        } catch {
          failed();
        }
      }
      // Probe runtime availability first so instance recovery does not start from
      // a stale runtime record and drive instance phases while the runtime is gone.
      app.nodeAgentStartRuntimeAvailabilityMonitor?.();
      app.nodeAgentStartRecoverySupervisor?.();
      app.nodeAgentStartWslSessionSupervisor?.();
      // 失败只诊断，实例供给时会按同一解析顺序再试。
      void app.nodeAgentPrefetchWslBaseTemplate?.().catch((error) => {
        startup("wsl base template prefetch failed", { error: error instanceof Error ? error.message : String(error) });
      });
    } catch (error) {
      await app.close();
      throw error;
    }
  } catch (error) {
    startup("startup failed", { error: error instanceof Error ? error.message : String(error) });
    lock.release();
    throw error;
  }
}
