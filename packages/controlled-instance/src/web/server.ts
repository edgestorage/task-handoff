import { INSTANCE_CAPABILITIES_CHANGED_EVENT_TYPE } from "@task-handoff/protocol/remote-desktop";
import { DesktopService } from "../remote-desktop/service";
import { registerDesktopRoutes } from "../remote-desktop/routes";
import { CODEX_BUILTIN_PROVIDER_ENV, DESKTOP_COMPONENT_APP_ID, managedAcpAgents, readManagedDesktopPackage, removeLegacyManagedDesktopPackage } from "@task-handoff/app-runtime";
import { AcpSessionProvider, invalidateAcpSession } from "@task-handoff/ai-session-runtime/acp";
import { acpPermissionModes } from "@task-handoff/ai-session-runtime/acp-model";
import { AiSessionTimelineStore } from "@task-handoff/ai-session-runtime/ai-session/timeline-store";
import fs from "node:fs";
import crypto from "node:crypto";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import fastifyStatic from "@fastify/static";
import websocket from "@fastify/websocket";
import Fastify from "fastify";
import type { FastifyServerOptions } from "fastify";
import { aiSessionSenderControlPlaneId } from "../ai-session-sender.ts";
import { proxyFetch } from "httpxy";
import { z } from "zod";
import { readControlledPrivateOpenCodeBriefToolUpdates } from "./private-model-catalog";
import { appendJsonl, processSnapshot } from "@task-handoff/core/core/diagnostics";
import {
  modelNameEntryIdentity,
  modelNameEntryMatches,
  selectModelNameEntry,
  summarizeInstancePrivateModelCatalog,
} from "@task-handoff/core/core/instance-private-model-catalog";
import { acquireLocalControlledInstanceLock } from "@task-handoff/core/core/local-controlled-instance-lock";
import { processStartIdentity } from "@task-handoff/core/core/process-singleton-lock";
import { SessionTriggerExecutor } from "../triggers/executor";
import { SessionTriggerManager } from "../triggers/manager";
import { InternalSessionTriggers } from "../triggers/internal-session-triggers";
import { SessionTriggerStore } from "../triggers/session-trigger-store";
import { resolveSessionTriggerSourceRef } from "../triggers/source-authorization";
import { SessionTriggerAgentToolService } from "./session-trigger-agent-tools";
import { TriggerStore, type TriggerCreateInput } from "../triggers/store";
import {
  projectSessionTriggerV1Result,
  projectTriggerV1ConfigEntry,
  projectTriggerV1Index,
} from "../triggers/v1-projection";
import { runChangedEvent, sessionChangedEvent, templateChangedEvent } from "../triggers/trigger-events";
import { resolveStoragePaths } from "@task-handoff/core/storage/paths";
import { installLogStreamErrorHandlers, withSafeLogDestination } from "@task-handoff/core/storage/log-sink";
import { AppRuntimeManager } from "@task-handoff/app-runtime/runtime";
import type { AppCatalogItem, AppLaunchOptions } from "@task-handoff/app-runtime/types";
import {
  AiSessionController,
  AiSessionAttachmentDraftStreams,
  AiSessionConversationAttachmentStore,
  AiSessionCreateCoordinator,
  AiSessionForkCoordinator,
  AiSessionSideChatCoordinator,
  AiSessionCloseCoordinator,
  AiSessionDiscoveryCoordinator,
  AiSessionHistoryLifecycle,
  AiSessionHistoryStore,
  AiSessionMentionService,
  buildBrowserTargetMentionCatalog,
  buildResourceMentionCatalog,
  WorkspaceMentionSource,
  AiSessionNextInputSuggestionCoordinator,
  AiSessionNextInputGenerationError,
  AiSessionResumeCoordinator,
  AiSessionOpenAppCoordinator,
  AiSessionProviderRegistry,
  SessionRenameIntentStore,
  SessionTitleCoordinator,
  ClaudeAppSessionBindingProvider,
  ClaudeControlSockSessionBridge,
  CodexAppServerSessionBridge,
  OpenCodeSessionBridge,
  claudeSkillMentionSource,
  createAiSessionRegistry,
  aiSessionConversationTurns,
  aiSessionDetailRevision,
  aiSessionTimelineRevision,
  syncAiSessionTimelineItems,
  aiSessionTurnBodyRevision,
  aiSessionTurnsRevision,
  aiSessionCreateRequestFingerprint,
  aiSessionNextInputPrompt,
  AI_SESSION_NEXT_INPUT_OUTPUT_SCHEMA,
  classifyAiSessionStorageFailure,
  type AiSessionRegistry,
} from "@task-handoff/ai-session-runtime";
import { NodeAgentRegistrationClient, nodeAgentRegistrationConfigFromEnv } from "./node-agent-client";
import { StoryAgentToolService } from "./story-tools";
import { StoryAgentToolBridge } from "./story-agent-tool-bridge";
import { AgentRunMemberBindingStore } from "./agent-run-member-bindings";
import { projectAgentRunMemberStatus } from "./agent-run-member-status";
import { isNodeAgentRequest, nodeAgentApiRoute, publicApiRoute, registerAuth, resolveWebAuth } from "./auth";
import { registerThMiniAppRoutes } from "./th-mini-app-routes";
import { ThMiniAppPackageStore } from "../th-mini-apps/package-store";
import { ThMiniAppBridgeController } from "../th-mini-apps/bridge";
import {
  FileThMiniAppStorage,
  LocalExecutionProvider,
  ThMiniAppProviderRegistry,
  ThMiniAppRuntime,
  NodeExecutorAdapter,
} from "@task-handoff/th-mini-app-runtime";
import { InstanceShellRuntime, registerInstanceShellRoute } from "./instance-shell";
import { AiSessionMessageDeltaCoalescer } from "./ai-session-message-delta-coalescer";
import { openAiSessionToolImage } from "./ai-session-tool-image";
import { projectAiSessionAuthorityChange } from "./ai-session-authority-events";
import {
  AiSessionPersistenceSettingsInputSchema,
  AiSessionPersistenceSettingsStore,
} from "@task-handoff/ai-session-runtime/ai-session-persistence-settings";
import { WebEventBus } from "./events";
import { AppManagementManager, AppManagementRequestError } from "./app-management";
import { AppInstallEnvironmentError, AppInstallEnvironmentManager } from "./app-install-environment";
import { configSyncPresets, configSyncPrograms, listConfigSyncFolders, runConfigSync, runConfigSyncBatch, type ConfigSyncOptions } from "./config-sync";
import { ConfigSyncRequestSchema, type ConfigSyncRequest } from "@task-handoff/protocol/config-sync";
import { aiSessionRetentionCandidates, aiSessionRootNode, aiSessionSubtreePostorder, deriveAiSessionForest } from "@task-handoff/protocol/ai-session-hierarchy";
import { AiSessionHistorySearchInputSchema, isAiSessionRootSession, isAiSessionSideChat } from "@task-handoff/protocol/ai-sessions";
import { searchInstanceAiSessionHistory } from "./ai-session-history-search.ts";
import { applyManagedCodexModelConfig, codexProviderId, type ManagedCodexModelConfigResult } from "./codex-model-config";
import { CodexBuiltinProviderRuntime } from "./codex-builtin-provider";
import { ControlledPrivateModelCatalogSchema, readControlledPrivateAiSessionNextInputSuggestionEnabled, readControlledPrivateAiSessionNextInputSuggestionModelSelection, readControlledPrivateAiSessionNextInputSuggestionReasoningEffort, readControlledPrivateCodexBuiltinProviderEnabled, readControlledPrivateCodexSettings, readControlledPrivateModelCatalog, readControlledPrivateModelCatalogSource, resolveControlledNextInputSuggestionModelSelection, resolveControlledPrivateModelSelection, type ControlledPrivateModelCatalogSource } from "./private-model-catalog";
import { prepareAcpLaunchConfig } from "./acp-model-config";
import { requestControlledAiSessionStructuredModel, requestControlledAiSessionTitle } from "./session-title-model";
import { applyManagedClaudeModelConfig } from "./claude-model-config";
import { GitCredentialBroker, installGitBrokerEnvironment } from "./git-credential-broker";
import {
  controlledInstanceCapabilities,
  controlledInstanceSnapshot,
  packageVersion,
  runtimeDiagnostics,
  triggerSnapshot,
  workspaceStatus,
} from "./status";
import {
  WEB_PROXY_STARTUP_RETRY_INTERVAL_MS,
  WEB_PROXY_STARTUP_RETRY_MS,
  fetchHeadersToNode,
  fetchHeadersToOutgoing,
  isRetryableWebProxyError,
  kasmVncAuthorizationHeader,
  proxyHeaders,
  proxyPath,
  proxyWebSocketHeaders,
  proxyWebSocketProtocols,
  shouldThemeKasmVncResponse,
  sleep,
  themeKasmVncResponseBody,
} from "./web-proxy-helpers";
import {
  AI_SESSION_ATTACHMENT_DRAFT_STREAM_BODY_LIMIT,
  AI_SESSION_ATTACHMENT_UPLOAD_BODY_LIMIT,
  AI_SESSION_DELTA_RETENTION_MS,
  AiSessionAttachmentDraftStreamCreateInputSchema,
  AiSessionAttachmentDraftStreamIdSchema,
  AiSessionAttachmentDraftStreamOffsetQuerySchema,
  AiSessionAttachmentDraftUploadQuerySchema,
  AiSessionEventType,
  AiSessionActionResultSchema,
  projectAiSessionActionResponse,
  AiSessionCreateInputSchema,
  AiSessionCreateRefInputSchema,
  AI_SESSION_MENTIONS_HEADER,
  AI_SESSION_RESOURCE_MENTIONS_HEADER,
  AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER,
  AI_SESSION_INSTANCE_MENTIONS_HEADER,
  projectAiSessionTurnMentions,
  projectAiSessionQueueMentions,
  AiSessionCreateResultSchema,
  AiSessionModelSelectionInputSchema,
  AiSessionModelSelectionActionResponseSchema,
  AiSessionEntityModelSelectionSchema,
  isAiSessionBuiltinModelSelection,
  isAiSessionEntityModelSelection,
  sameAiSessionModelSelectionProvider,
  AiSessionNextInputSuggestionReasoningEffortSchema,
  AiSessionReasoningEffortInputSchema,
  AiSessionReasoningEffortActionResponseSchema,
  AiSessionRenameInputSchema,
  AiSessionTagColorSchema,
  AiSessionSetColorTagInputSchema,
  AiSessionSetPinnedInputSchema,
  AiSessionRenameResultSchema,
  AiSessionStoryInputSchema,
  AiSessionStoryActionResponseSchema,
  AiSessionReadResultSchema,
  type AiSessionModelSelection,
  type AiSessionBuiltinModelSelection,
  AiSessionForkInputSchema,
  AiSessionForkResultSchema,
  AiSessionSideChatCreateInputSchema,
  AiSessionSideChatCreateResultSchema,
  AiSessionSideChatDeleteResultSchema,
  AiSessionSideChatListSchema,
  AiSessionCloseInputSchema,
  AiSessionCloseResultSchema,
  AiSessionClearResultSchema,
  AiSessionOpenAppInputSchema,
  AiSessionOpenAppResultSchema,
  AiSessionApprovalInputSchema,
  AiSessionControlErrorSchema,
  AiSessionDetailSchema,
  AiSessionDetailReadSchema,
  AiSessionHistoryListSchema,
  AiSessionHistoryDetailSchema,
  normalizeAiSessionBuiltinProviders,
  projectAiSessionHistoryItemForConsumer,
  projectAiSessionStreamEventForConsumer,
  projectAiSessionsSnapshotForConsumer,
  AiSessionTimelineSchema,
  AiSessionTimelineReadSchema,
  AiSessionTimelineSyncInputSchema,
  AiSessionTimelineSyncReadSchema,
  AiSessionToolActivityWindowSchema,
  AiSessionTurnTimelineSchema,
  AiSessionTurnTimelineReadSchema,
  AiSessionTurnIndexSchema,
  AiSessionTurnIndexReadSchema,
  AiSessionTurnBodySchema,
  AiSessionTurnBodyReadSchema,
  AiSessionQueueMutationResponseSchema,
  AiSessionDeltaResponseSchema,
  AiSessionMessageDeltaEventSchema,
  AiSessionTimelineItemDeltaEventSchema,
  AiSessionTimelineItemEventSchema,
  type AiSessionTimelineItemDeltaEvent,
  type AiSessionEventReason,
  type AiSessionPatchEvent,
  type AiSessionRemovedEvent,
  type AiSessionMessageAttachment,
  type AiSessionSnapshotEvent,
  type AiSessionStreamEvent,
  type AiSessionStatus,
  type AiSessionsSnapshot,
  AiSessionMessageInputSchema,
  AiSessionMessageAttachmentSchema,
  AiSessionMessageRefInputSchema,
  AiSessionCommandInputSchema,
  AiSessionCommandResultSchema,
  AiSessionMentionFileSearchInputSchema,
  AiSessionBrowserTargetMentionQuerySchema,
  AiSessionResourceMentionQuerySchema,
  AiSessionTerminalSnapshotQuerySchema,
  AiSessionTerminalSnapshotSchema,
  AI_SESSION_TERMINAL_SNAPSHOT_MAX_BYTES,
  AiSessionQueueReorderInputSchema,
  AiSessionQueueEditInputSchema,
  AiSessionQueuePauseInputSchema,
  AiSessionResumeInputSchema,
  AiSessionResumeResultSchema,
  type AiSessionCreateResult,
  isAiSessionInlineImageMime,
} from "@task-handoff/protocol/ai-sessions";
import {
  normalizeAiSessionMentionCapabilities,
  normalizeAiSessionModelSelectionCapabilities,
  normalizeAiSessionReasoningEffortCapabilities,
} from "@task-handoff/protocol/ai-session-provider-capabilities";
import { StoryIdSchema } from "@task-handoff/protocol/stories";
import {
  STORY_CONTEXT_CLOSED_SESSIONS_PROTOCOL_VERSION,
  STORY_CONTEXT_SESSION_CANDIDATE_LIMIT,
  STORY_CONTEXT_SESSION_LAST_RESPONSE_MAX_LENGTH,
  STORY_CONTEXT_SESSION_TITLE_MAX_LENGTH,
  STORY_CONTEXT_SESSION_USER_PROMPT_MAX_LENGTH,
  StoryContextClosedSessionRequestSchema,
  StoryContextClosedSessionResultSchema,
} from "@task-handoff/protocol/story-context";
import {
  APP_SESSION_DELTA_RETENTION_MS,
  AppSessionDeltaResponseSchema,
  AppSessionEventType,
  AppTerminalInputSchema,
  AppSessionRecordSchema,
  activeAppSessionsSnapshotFromRecords,
  appSessionsSnapshotFromRecords,
  type AppSessionPatchEvent,
  type AppSessionEventReason,
  type AppSessionRemovedEvent,
  type AppSessionSnapshotEvent,
  type AppSessionsSnapshot,
} from "@task-handoff/protocol/app-sessions";
import { AppProfileCreateInputSchema, AppProfileListSchema, AppProfileRenameInputSchema, AppProfileSchema } from "@task-handoff/protocol/app-profiles";
import {
  SessionTriggerApplyTemplateInputSchema,
  SessionTriggerCreateInputSchema,
  SessionTriggerRunAdmissionResultSchema,
  SessionTriggerRunRequestSchema,
  SessionTriggerSourceBindingListSchema,
  SessionTriggerUpdateInputSchema,
  TriggerSourceEventSchema,
  TriggerSourceSchema,
  TriggerActionSchema,
  TriggerPolicyInputSchema,
  TriggerTargetSchema,
  TriggerTemplateInputSchema,
  TriggerTemplateSchema,
  SessionTriggerPropagationInputSchema,
  type SessionTrigger,
  type SessionTriggerRun,
} from "@task-handoff/protocol/triggers";
import { bridgeWebSockets, TASK_HANDOFF_WEBSOCKET_SERVER_OPTIONS } from "@task-handoff/protocol/websocket-bridge";
import { SESSION_STREAM_PROTOCOL_VERSION, SessionStreamsHelloEventType } from "@task-handoff/protocol/events";
import { AgentSubscriptionEventType } from "@task-handoff/protocol/agent-subscription";
import { AppInstallEnvironmentPrepareRequestSchema, AppInstallSourceUpdateSchema, AppManagementOperationRequestSchema, CodexInstanceSettingsSchema, UpdateControlledInstanceNodeAgentConnectionSchema } from "@task-handoff/protocol/control-plane";
import { StoryAutomationInstanceCreateInputSchema, StoryAutomationInstanceCreateResultSchema } from "@task-handoff/protocol/story-automation-instance";
import {
  AgentRunInstanceProbeStateSchema,
  AgentRunMemberInstanceCloseResultSchema,
  AgentRunMemberInstanceCreateInputSchema,
  AgentRunMemberInstanceCreateResultSchema,
} from "@task-handoff/protocol/agent-run-instance";
import {
  StoryAgentAiSessionInstanceReadResultSchema,
  StoryAgentAiSessionInstanceTurnResultSchema,
} from "@task-handoff/protocol/story-agent-tools";
import { registerRepositoryRoutes, repositoryWorkspaceRootsFromEnv } from "../repository/routes";
import {
  applyAssistantStorySessionBinding,
  assistantStoryPolicyUnavailableError,
  assertAssistantStorySessionAssociation,
} from "./assistant-story-session-policy.ts";
import { attachBrowserTunnel } from "./browser-tunnel";
import { BrowserControlService } from "./browser-control";
import { BrowserControlRelayRegistry } from "./browser-control-relay";
import { registerBrowserControlRoutes } from "./browser-control-routes";
import { registerBrowserCdpBridgeRoutes } from "./browser-cdp-bridge";
import { AgentSubscriptionService } from "./agent-subscription-service";
import { registerAgentSubscriptionRoutes } from "./agent-subscription-routes";
import { ThctlInstanceConnectionService } from "./thctl-instance-connection-service";
import { registerThctlInstanceConnectionRoutes } from "./thctl-instance-connection-routes";
import { ThctlInstanceHttpBroker } from "./thctl-instance-http-broker";
import { ThctlInstanceAgentTools } from "./thctl-instance-agent-tools";
import { THCTL_INSTANCE_CONNECTIONS_READY } from "./thctl-instance-connections";
import type { AiSessionAgentToolName } from "@task-handoff/protocol/ai-session-agent-tools";
import { ThMiniAppAgentToolService } from "./th-mini-app-agent-tools";
import {
  fallbackAgentToolSurface,
  resolveGlobalAgentTools as resolveGlobalAgentToolNames,
  supportsScopedAgentToolVisibility,
  uniqueAgentTools,
} from "./agent-tool-scope";
import {
  EMBEDDED_BROWSER_ACCESS_WAIT_MS,
  EMBEDDED_BROWSER_CHANNEL_PROTOCOL_VERSION,
  EMBEDDED_BROWSER_SOURCE_READY_WAIT_MS,
  EmbeddedBrowserCdpAccessResultSchema,
} from "@task-handoff/protocol/embedded-browser-control";

const WebSocketClient = require("ws");

type ProxyFetchInit = NonNullable<Parameters<typeof proxyFetch>[2]>;
type NodeProxyFetchInit = Omit<ProxyFetchInit, "headers" | "body"> & {
  headers: Record<string, string | string[] | undefined>;
  body?: Buffer | string | http.IncomingMessage;
  duplex?: "half";
};

function proxyRequestInit(input: {
  method: string;
  headers: Record<string, string | string[] | undefined>;
  requestBody: Buffer | string | undefined;
  rawRequest: http.IncomingMessage;
  streamRawRequest: boolean;
}): ProxyFetchInit {
  const init: NodeProxyFetchInit = {
    method: input.method,
    headers: input.headers,
    body: input.streamRawRequest ? input.rawRequest : input.requestBody,
    ...(input.streamRawRequest ? { duplex: "half" } : {}),
  };
  return init as ProxyFetchInit;
}

function appSessionSnapshotChanges(previous: AppSessionsSnapshot, next: AppSessionsSnapshot) {
  const previousById = new Map(previous.sessions.map((session) => [session.id, session]));
  const nextById = new Map(next.sessions.map((session) => [session.id, session]));
  const changes: Array<
    | { type: "upsert"; session: AppSessionsSnapshot["sessions"][number] }
    | { type: "removed"; sessionId: string; tombstone?: AppSessionsSnapshot["sessions"][number] }
  > = [];
  for (const session of next.sessions) {
    const previousSession = previousById.get(session.id);
    if (!previousSession || JSON.stringify(previousSession) !== JSON.stringify(session)) {
      changes.push({ type: "upsert", session });
    }
  }
  for (const session of previous.sessions) {
    if (!nextById.has(session.id)) {
      changes.push({ type: "removed", sessionId: session.id, tombstone: session });
    }
  }
  return changes;
}

function readableFromWebStream(stream: NonNullable<Response["body"]>) {
  return Readable.fromWeb(stream);
}

function normalizeProxyRequestBody(value: unknown): Buffer | string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (Buffer.isBuffer(value) || typeof value === "string") {
    return value;
  }
  return JSON.stringify(value);
}

const AiSessionTimelineReadQuerySchema = z.object({
  revision: z.string().trim().min(1).max(64).optional(),
});

type RunWebServerOptions = {
  host: string;
  port: number;
  staticDir?: string;
};

type CreateWebAppOptions = {
  staticDir?: string;
  agentToolsBaseUrl?: string;
  logger?: FastifyServerOptions["logger"];
  appRuntime?: AppRuntimeManager;
  aiSessionRegistry?: AiSessionRegistry;
  aiSessionDiscovery?: AiSessionDiscoveryCoordinator;
  codexAppServer?: CodexAppServerSessionBridge;
  appManagement?: AppManagementManager;
  desktopService?: DesktopService;
};

export class AiSessionRefreshScheduler {
  private requestedRevision = 0;
  private completedRevision = 0;
  private latestReason: AiSessionEventReason = "discovery-scan";
  private inFlight?: Promise<void>;

  constructor(
    private readonly refresh: () => Promise<void>,
    private readonly publish: (reason: AiSessionEventReason) => void,
  ) {}

  request(reason: AiSessionEventReason = "discovery-scan") {
    this.requestedRevision += 1;
    this.latestReason = reason;
    if (!this.inFlight) {
      this.inFlight = this.drain().finally(() => {
        this.inFlight = undefined;
      });
    }
    return this.inFlight;
  }

  private async drain() {
    while (this.completedRevision < this.requestedRevision) {
      const targetRevision = this.requestedRevision;
      const reason = this.latestReason;
      await this.refresh();
      this.publish(reason);
      this.completedRevision = targetRevision;
    }
  }
}

function installGracefulShutdown(app: Awaited<ReturnType<typeof createWebApp>>) {
  let closing = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (closing) {
      return;
    }
    closing = true;
    app.log.info({ signal, pid: process.pid }, "controlled instance graceful shutdown started");
    try {
      await app.close();
      app.log.info({ signal, pid: process.pid }, "controlled instance graceful shutdown completed");
      process.exitCode = 0;
    } catch (error) {
      app.log.error({ err: error, signal, pid: process.pid }, "controlled instance graceful shutdown failed");
      process.exitCode = 1;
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

type AppLaunchRequestBody = AppLaunchOptions & {
  appId?: string;
};

const ConfigSyncPresetSchema = z
  .object({
    id: z.string().trim().min(1).max(120),
    label: z.string().trim().min(1).max(120),
    projectRoot: z.string().trim().min(1).max(500),
    items: z
      .array(
        z
          .object({
            id: z.string().trim().min(1).max(120),
            type: z.enum(["file", "dir"]),
            projectPath: z.string().trim().min(1).max(500),
          containerPath: z.string().trim().min(1).max(500),
        })
          .strip(),
      )
      .min(1)
      .max(50),
  })
  .strip();

const ConfigSyncLegacyRequestSchema = z
  .object({
    preset: ConfigSyncPresetSchema.optional(),
  })
  .strip()
  .default({});

function websocketMessageToBuffer(message: Buffer | ArrayBuffer | Buffer[]) {
  if (Buffer.isBuffer(message)) {
    return message;
  }
  if (Array.isArray(message)) {
    return Buffer.concat(message);
  }
  return Buffer.from(message);
}

const AppLaunchSchema = z
  .object({
    appId: z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9_.-]*$/).optional(),
    title: z.string().trim().min(1).max(120).optional(),
    args: z.array(z.string().max(4096)).max(64).optional(),
    cwd: z.string().trim().min(1).max(512).optional(),
    env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(4096)).optional(),
    display: z
      .object({
        width: z.number().int().min(320).max(7680).optional(),
        height: z.number().int().min(240).max(4320).optional(),
        depth: z.union([z.literal(16), z.literal(24), z.literal(32)]).optional(),
      })
      .optional(),
    displayTarget: z
      .object({
        mode: z.enum(["isolated", "shared"]),
        id: z.string().trim().min(1).max(80).regex(/^[a-z0-9][a-z0-9._-]*$/).optional(),
        autoCreate: z.boolean().optional(),
      })
      .optional(),
    profileId: z.string().trim().min(1).max(120).optional(),
  });

// Additive keys from a newer node-agent are stripped instead of rejected: an
// instance that predates one environment key must still apply the rest of the
// managed environment and accept the following private catalog push.
const ManagedModelEnvironmentSchema = z.object({
  CODEX_HOME: z.string().max(4096).optional(),
  OPENAI_API_KEY: z.string().max(4096).optional(),
  OPENAI_BASE_URL: z.string().max(4096).optional(),
  TASK_HANDOFF_CODEX_BASE_URL: z.string().max(4096).optional(),
  TASK_HANDOFF_CODEX_MODEL: z.string().max(4096).optional(),
  ANTHROPIC_API_KEY: z.string().max(4096).optional(),
  ANTHROPIC_BASE_URL: z.string().max(4096).optional(),
  TASK_HANDOFF_CLAUDE_MODEL: z.string().max(4096).optional(),
  TASK_HANDOFF_OPENCODE_CONFIG_CONTENT: z.string().max(1_048_576).optional(),
});

const MANAGED_MODEL_ENV_KEYS = Object.keys(ManagedModelEnvironmentSchema.shape);

function managedModelEnvironment(env: NodeJS.ProcessEnv) {
  return ManagedModelEnvironmentSchema.parse(Object.fromEntries(
    MANAGED_MODEL_ENV_KEYS.flatMap((key) => typeof env[key] === "string" ? [[key, env[key]]] : []),
  ));
}

function managedAppEnvironment(env: NodeJS.ProcessEnv) {
  const managed = managedModelEnvironment(env);
  return {
    ...managed,
    ...Object.fromEntries(Object.entries(env).filter(([key, value]) => key.startsWith("TASK_HANDOFF_CODEX_PROVIDER_") && typeof value === "string")),
    // Explicit undefined values shadow the controlled-instance process
    // environment and are omitted by child_process when Claude is launched.
    ANTHROPIC_AUTH_TOKEN: undefined,
    ANTHROPIC_API_KEY: undefined,
    ANTHROPIC_BASE_URL: undefined,
    ANTHROPIC_MODEL: undefined,
    CLAUDE_MODEL: undefined,
    TASK_HANDOFF_CLAUDE_MODEL: undefined,
  };
}

const AppDisplaySchema = z
  .object({
    width: z.number().int().min(320).max(7680).optional(),
    height: z.number().int().min(240).max(4320).optional(),
    depth: z.number().int().min(8).max(32).optional(),
  })
  .strip();

const AppSessionRenameSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
  });

const TriggerCreateSchema = z.object({
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(1000).optional(),
  source: TriggerSourceSchema,
  action: TriggerActionSchema,
  policy: TriggerPolicyInputSchema.optional(),
  deployment: z.object({
    deploymentId: z.string().trim().min(1).max(240).optional(),
    origin: z.enum(["control-plane", "controlled-instance"]).optional(),
    enabled: z.boolean().optional(),
    target: TriggerTargetSchema,
    localName: z.string().trim().min(1).max(160).optional(),
  }).optional(),
});

const TriggerPatchSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  description: z.string().trim().max(1000).nullable().optional(),
});

const TriggerRunRequestSchema = z.object({
  promptOverride: z.string().trim().min(1).max(20_000).optional(),
  eventSummary: z.string().trim().max(1000).optional(),
  deploymentId: z.string().trim().min(1).max(240).optional(),
}).default({});

function appLaunchRequest(body: unknown = {}): { appId: string; options: AppLaunchOptions } {
  const parsed = AppLaunchSchema.parse(body || {});
  const options: AppLaunchOptions = {};
  if (parsed.title) {
    options.title = parsed.title;
  }
  if (parsed.args) {
    options.args = parsed.args;
  }
  if (parsed.cwd) {
    options.cwd = parsed.cwd;
  }
  if (parsed.env) {
    options.env = parsed.env;
  }
  if (parsed.display) {
    options.display = parsed.display;
  }
  if (parsed.displayTarget) {
    options.displayTarget = parsed.displayTarget;
  }
  if (parsed.profileId) {
    options.profileId = parsed.profileId;
  }
  return { appId: parsed.appId || "terminal-tty", options };
}

const APP_RUNTIME_ERROR_STATUS: Record<string, number> = {
  APP_NOT_FOUND: 404,
  BROWSER_PROFILE_UNSUPPORTED: 404,
  BROWSER_PROFILE_NOT_FOUND: 404,
  BROWSER_PROFILE_BUSY: 409,
  BROWSER_PROFILE_NAME_CONFLICT: 409,
  BROWSER_PROFILE_DEFAULT_PROTECTED: 409,
};

function appRuntimeErrorStatus(code: string) {
  return APP_RUNTIME_ERROR_STATUS[code] ?? 400;
}

function appRuntimeErrorPayload(error: unknown, fallbackCode: string): { error: { code: string; message: string; details?: Record<string, unknown> } } {
  if (error instanceof z.ZodError) {
    return { error: { code: fallbackCode, message: appLaunchInvalidMessage(error) } };
  }
  const record = error && typeof error === "object" ? error as Record<string, unknown> : {};
  const details = record.details && typeof record.details === "object" && !Array.isArray(record.details)
    ? record.details as Record<string, unknown>
    : undefined;
  return {
    error: {
      code: typeof record.code === "string" ? record.code : fallbackCode,
      message: error instanceof Error ? error.message : String(error),
      ...(details ? { details } : {}),
    },
  };
}

function appLaunchInvalidMessage(error: unknown) {
  if (error instanceof z.ZodError) {
    return error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; ");
  }
  return error instanceof Error ? error.message : String(error);
}

function sendAiSessionControlError(reply: { code: (statusCode: number) => { send: (payload: unknown) => unknown } }, error: unknown) {
  if (error instanceof z.ZodError) {
    return reply.code(400).send({
      error: AiSessionControlErrorSchema.parse({
        code: "AI_SESSION_CONTROL_INVALID",
        message: error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; "),
      }),
    });
  }
  const storageFailure = classifyAiSessionStorageFailure(error);
  if (storageFailure) {
    return reply.code(storageFailure.statusCode).send({
      error: AiSessionControlErrorSchema.parse({
        code: storageFailure.code,
        message: storageFailure.message,
      }),
    });
  }
  const record = error && typeof error === "object" ? error as Record<string, unknown> : {};
  const code = typeof record.code === "string" ? record.code : "AI_SESSION_CONTROL_FAILED";
  const statusCode = typeof record.statusCode === "number"
    ? record.statusCode
    : code === "AI_SESSION_NOT_FOUND"
      ? 404
      : code === "AI_SESSION_FORK_WORKTREE_UNAVAILABLE"
        ? 409
        : 400;
  return reply.code(statusCode).send({ error: AiSessionControlErrorSchema.parse({ code, message: error instanceof Error ? error.message : String(error) }) });
}

function projectConversationAttachmentTurns<T extends {
  userMessages?: NonNullable<NonNullable<AiSessionStatus["turns"]>[number]["userMessages"]>;
}>(
  sessionId: string,
  turns: T[] | undefined,
  store: AiSessionConversationAttachmentStore,
) {
  return turns?.map((turn) => ({
      ...turn,
      userMessages: turn.userMessages?.map((message) => ({
        ...message,
        attachments: store.resolveMessageAttachments(sessionId, message.id, message.attachments),
      })),
    }));
}

function defaultStaticDir() {
  const candidates = [
    path.resolve(process.cwd(), "packages", "controlled-instance-ui", "dist"),
    path.resolve(__dirname, "..", "packages", "controlled-instance-ui", "dist"),
    path.resolve(__dirname, "..", "..", "..", "controlled-instance-ui", "dist"),
    path.resolve(__dirname, "..", "..", "..", "..", "packages", "controlled-instance-ui", "dist"),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0];
}

function envFlag(name: string, fallback = false) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") {
    return fallback;
  }
  return ["1", "true", "yes", "on"].includes(raw.toLowerCase());
}

function logControlledInstanceStart(logDir: string, dataDir: string) {
  if (!envFlag("TASK_HANDOFF_DIAGNOSTIC_LOGS")) {
    return;
  }
  try {
    const logPath = path.join(logDir, "controlled-instance.log");
    appendJsonl(logPath, {
      event: "controlled_instance_start",
      component: "controlled-instance",
      controlMode: process.env.TASK_HANDOFF_CONTROL_MODE,
      diagnosticLogs: process.env.TASK_HANDOFF_DIAGNOSTIC_LOGS,
      dataDir,
      logDir,
      logPath,
      process: processSnapshot(),
    });
  } catch {
    // Diagnostics must never prevent the controlled instance from starting.
  }
}

function resolveNoVncRoot() {
  const configuredRoot = process.env.TASK_HANDOFF_NOVNC_ROOT?.trim();
  if (configuredRoot) {
    const root = path.resolve(configuredRoot);
    return fs.existsSync(path.join(root, "vnc.html")) ? root : undefined;
  }

  const candidates = [
    "/usr/share/novnc",
    "/usr/share/noVNC",
    "/usr/local/share/novnc",
    "/usr/local/share/noVNC",
  ].filter((candidate): candidate is string => Boolean(candidate));

  for (const candidate of candidates) {
    const root = path.resolve(candidate);
    if (fs.existsSync(path.join(root, "vnc.html"))) {
      return root;
    }
  }
  return undefined;
}

function sendProxyError(reply: { code: (statusCode: number) => { send: (payload: unknown) => unknown } }, code: string, message: string, statusCode = 502) {
  return reply.code(statusCode).send({ error: { code, message } });
}

function sendTriggerError(
  reply: { code: (statusCode: number) => { send: (payload: unknown) => unknown } },
  error: unknown,
  fallbackCode = "TRIGGER_INVALID",
) {
  const record = error && typeof error === "object" ? error as { code?: unknown; statusCode?: unknown } : undefined;
  const code = typeof record?.code === "string" && record.code ? record.code : fallbackCode;
  const statusCode = typeof record?.statusCode === "number"
    ? record.statusCode
    : error instanceof z.ZodError ? 400 : 400;
  return reply.code(statusCode).send({ error: { code, message: appLaunchInvalidMessage(error) } });
}

function tailTextFile(filePath: string, maxLines = 200) {
  const normalizedMaxLines = Math.min(Math.max(1, Number(maxLines) || 200), 1000);
  const content = fs.readFileSync(filePath, "utf8");
  const lines = content.split(/\r?\n/);
  return {
    path: filePath,
    lineCount: lines.length,
    tail: lines.slice(-normalizedMaxLines).join("\n"),
  };
}

function boundedStoryContextText(value: string | undefined, maxLength: number) {
  if (!value) return undefined;
  if (value.length <= maxLength) return value;
  const marker = "… [truncated]";
  if (maxLength <= marker.length) return value.slice(0, maxLength);
  return `${value.slice(0, maxLength - marker.length)}${marker}`;
}

function withoutAgentRunMemberSessions(snapshot: AiSessionsSnapshot, bindings: AgentRunMemberBindingStore): AiSessionsSnapshot {
  const sessions = snapshot.sessions.filter((session) => !bindings.getBySession(session.id));
  return {
    ...snapshot,
    sessions,
    runningCount: sessions.filter((session) => session.status === "running").length,
    waitingCount: sessions.filter((session) => session.status === "waiting").length,
    staleCount: 0,
  };
}

async function runSessionTriggerOnce(
  triggers: SessionTriggerStore,
  triggerManager: SessionTriggerManager,
  sessionId: string,
  sessionTriggerId: string,
  input: unknown = {},
  options: { legacyV1?: boolean } = {},
) {
  const parsed = SessionTriggerRunRequestSchema.parse(input || {});
  const trigger = triggers.getSessionTrigger(sessionTriggerId);
  if (!trigger || trigger.target.aiSessionId !== sessionId) {
    throw Object.assign(new Error("Session trigger not found."), { code: "TRIGGER_SESSION_TRIGGER_NOT_FOUND", statusCode: 404 });
  }
  const result = await triggerManager.executeManual({
    trigger,
    eventType: "manual",
    eventSummary: parsed.eventSummary,
    promptOverride: parsed.promptOverride,
    sourceEventId: parsed.sourceEventId,
    sourceCursor: parsed.sourceCursor,
  }, {
    deferWhileBusy: parsed.deferWhileBusy,
    legacyV1: options.legacyV1,
  });
  return SessionTriggerRunAdmissionResultSchema.parse(result);
}

function withScriptRuntime<T extends SessionTrigger>(trigger: T, executor: SessionTriggerExecutor) {
  if (trigger.source.type !== "script") return trigger;
  const scriptRuntime = executor.scriptRuntimeSnapshot(trigger.sessionTriggerId);
  return scriptRuntime ? { ...trigger, scriptRuntime } : trigger;
}

function sessionTriggersForV1ConfigHash(triggers: SessionTriggerStore, configHash: string) {
  const templateIds = new Set(triggers.findTemplatesByDefinitionHash(configHash).map((template) => template.templateId));
  return triggers.list().sessionTriggers.filter((trigger) => (
    trigger.lifecycle === "template"
    && trigger.templateRef
    && (templateIds.has(trigger.templateRef.templateId) || trigger.templateRef.appliedHash === configHash)
  ));
}

function v1ProjectionConfigHash(triggers: SessionTriggerStore, instanceId: string, configHash: string) {
  if (projectTriggerV1ConfigEntry(triggers.list(), instanceId, configHash)) {
    return configHash;
  }
  const currentTemplate = sessionTriggersForV1ConfigHash(triggers, configHash)
    .map((trigger) => triggers.getTemplate(trigger.templateRef!.templateId))
    .find((template) => template !== undefined);
  return currentTemplate?.definitionHash ?? configHash;
}

function legacyAiSessionIdFromDeploymentId(deploymentId: string) {
  if (!deploymentId.startsWith("ai_")) return undefined;
  const configStart = deploymentId.indexOf("_trg_");
  if (configStart <= 3) return undefined;
  try {
    return Buffer.from(deploymentId.slice(3, configStart), "base64url").toString("utf8") || undefined;
  } catch {
    return undefined;
  }
}

type AiSessionConsumerQuery = {
  hierarchy?: string;
  nextInputSuggestion?: string;
  resourceMentions?: string;
  browserTargetMentions?: string;
  instanceMentions?: string;
  sideChats?: string;
  builtinProviders?: string | string[];
};

function aiSessionConsumerHierarchy(query: AiSessionConsumerQuery) {
  return {
    subagents: query.hierarchy === "subagents",
    nextInputSuggestion: query.nextInputSuggestion === "1",
    resourceMentions: query.resourceMentions === "1",
    browserTargetMentions: query.browserTargetMentions === "1",
    instanceMentions: query.instanceMentions === "1",
    sideChats: query.sideChats === "1",
    builtinProviders: normalizeAiSessionBuiltinProviders(query.builtinProviders),
  };
}

export async function createWebApp(options: Partial<CreateWebAppOptions> = {}) {
  const startedAt = new Date().toISOString();
  const storagePaths = resolveStoragePaths();
  const managedAppRoot = process.env.TASK_HANDOFF_MANAGED_APP_ROOT || path.join(storagePaths.dataDir, "managed-apps");
  const thMiniAppRoot = process.env.TASK_HANDOFF_TH_MINI_APP_ROOT || path.join(storagePaths.dataDir, "th-mini-apps");
  const thMiniAppPackageStore = new ThMiniAppPackageStore(thMiniAppRoot);
  const thMiniAppsEnabled = process.env.TASK_HANDOFF_TH_MINI_APPS_ENABLED === "1";
  const thMiniAppDebugDisabled = ["0", "false", "off", "no"].includes((process.env.TASK_HANDOFF_TH_MINI_APP_DEBUG_ENABLED || "").trim().toLowerCase());
  const thMiniAppDebugEnabled = thMiniAppsEnabled && !thMiniAppDebugDisabled;
  let thMiniAppRuntime: ThMiniAppRuntime | undefined;
  let thMiniAppBridge: ThMiniAppBridgeController | undefined;
  let thMiniAppEngineCapabilities: Awaited<ReturnType<ThMiniAppRuntime["probeProvider"]>>["engines"] | undefined;
  if (thMiniAppsEnabled) {
    const nodeExecutor = await NodeExecutorAdapter.create({
      nodeExecutable: process.env.TASK_HANDOFF_TH_MINI_APP_NODE_EXECUTABLE?.trim() || process.execPath,
    });
    const providers = new ThMiniAppProviderRegistry()
      .register(new LocalExecutionProvider({ executors: [nodeExecutor] }));
    thMiniAppRuntime = new ThMiniAppRuntime({ providers });
    const probe = await thMiniAppRuntime.probeProvider("local").catch(() => undefined);
    thMiniAppEngineCapabilities = probe?.engines;
  }
  const instanceId = process.env.TASK_HANDOFF_INSTANCE_ID || "standalone";
  const aiSessionStreamId = `ais_${instanceId}_${crypto.randomUUID()}`;
  let aiSessionSnapshotRevision = 0;
  let nodeAgentClient!: NodeAgentRegistrationClient;
  const gitCredentialBroker = new GitCredentialBroker({ nodeAgentClient: () => nodeAgentClient });
  await gitCredentialBroker.start();
  const gitCredentialBrokerInstalled = installGitBrokerEnvironment(process.env.TASK_HANDOFF_CLI_PATH, gitCredentialBroker.socketPath);
  const managedModelEnv = { ...process.env };
  logControlledInstanceStart(storagePaths.logDir, storagePaths.dataDir);
  const loadedPrivateModelCatalog = readControlledPrivateModelCatalogSource(managedModelEnv);
  let privateModelCatalog = loadedPrivateModelCatalog.catalog;
  let privateModelCatalogSource: ControlledPrivateModelCatalogSource | "live-sync" = loadedPrivateModelCatalog.source;
  let privateModelCatalogLoadedAt: string | undefined = loadedPrivateModelCatalog.catalog ? startedAt : undefined;
  const initialCodexBuiltinProviderEnabled = readControlledPrivateCodexBuiltinProviderEnabled(managedModelEnv);
  const codexModelConfigOptions = { codexBuiltinProviderEnabled: initialCodexBuiltinProviderEnabled };
  let codexManagedSettings = readControlledPrivateCodexSettings(managedModelEnv);
  let codexManagedConfig = applyManagedCodexModelConfig(managedModelEnv, privateModelCatalog, codexManagedSettings, codexModelConfigOptions);
  const codexThreadStartDefaults = (
    enabled: boolean,
    config: ManagedCodexModelConfigResult,
    builtinDefaultModel?: string,
  ) => ({
    model: enabled
      ? config.model || builtinDefaultModel
      : config.model || process.env.TASK_HANDOFF_CODEX_MODEL?.trim() || undefined,
    modelProvider: enabled
      ? config.modelProvider || "openai"
      : config.modelProvider || (process.env.TASK_HANDOFF_CODEX_MODEL?.trim() ? "openai" : undefined),
  });
  const threadStartDefaults = codexThreadStartDefaults(initialCodexBuiltinProviderEnabled, codexManagedConfig);
  let aiSessionNextInputSuggestionEnabled = readControlledPrivateAiSessionNextInputSuggestionEnabled(managedModelEnv);
  let aiSessionNextInputSuggestionReasoningEffort = readControlledPrivateAiSessionNextInputSuggestionReasoningEffort(managedModelEnv);
  let aiSessionNextInputSuggestionModelSelection = readControlledPrivateAiSessionNextInputSuggestionModelSelection(managedModelEnv);
  Object.assign(managedModelEnv, codexManagedConfig.providerEnvironment || {});
  applyManagedClaudeModelConfig(managedModelEnv);
  const auth = resolveWebAuth(storagePaths);
  const events = new WebEventBus();
  const browserControl = new BrowserControlService();
  const browserControlRelay = new BrowserControlRelayRegistry(browserControl);
  const thctlInstanceConnections = new ThctlInstanceConnectionService({
    instanceId: process.env.TASK_HANDOFF_INSTANCE_ID || "standalone",
  });
  const unsubscribeThctlConnectionEvents = thctlInstanceConnections.subscribe((event, requested) => {
    events.publish(event.type, event);
    if (requested) events.publish("instance.thctl.prepare", {});
  });
  const thctlInstanceEndpoint = () => {
    const address = app?.server?.address();
    if (address && typeof address === "object") return `http://127.0.0.1:${address.port}`;
    if (options.agentToolsBaseUrl) return options.agentToolsBaseUrl.replace(/\/+$/, "");
    return `http://127.0.0.1:${Number(process.env.TASK_HANDOFF_WEB_PORT || 8080)}`;
  };
  const browserCdpHttpEndpoint = (
    options.agentToolsBaseUrl || `http://127.0.0.1:${process.env.TASK_HANDOFF_WEB_PORT || 8080}`
  ).replace(/\/+$/, "");
  const unsubscribeBrowserControlEvents = browserControl.subscribe((event) => {
    events.publish(event.type, event.payload);
    if (event.type === "browser.registry.changed") browserControlRelay.notifyBrowserStateChanged();
  });
  const agentRunMembers = new AgentRunMemberBindingStore(storagePaths.runtimeDir);
  const resolveInstanceTools = async () => (await nodeAgentClient.resolveInstanceAgentTools()).enabledTools;
  const resolveGlobalAgentTools = async (agent: string): Promise<AiSessionAgentToolName[]> => {
    const instanceTools = nodeAgentClient.enabled() ? await resolveInstanceTools() : [];
    if (!supportsScopedAgentToolVisibility(agent)) return fallbackAgentToolSurface(nodeAgentClient.enabled(), instanceTools);
    return resolveGlobalAgentToolNames({
      managed: nodeAgentClient.enabled(),
      instanceTools,
      thctlInstanceConnectionsReady: THCTL_INSTANCE_CONNECTIONS_READY,
    });
  };
  const resolveTaskHandoffAgentToolsForSession = async (
    session: Pick<AiSessionStatus, "id" | "agent" | "storyId">,
  ): Promise<AiSessionAgentToolName[]> => {
    // Unsupported providers expose the full MCP surface and rely on Node Agent
    // authorization for every call until they gain a session-level allowlist.
    const globalTools = await resolveGlobalAgentTools(session.agent);
    if (!supportsScopedAgentToolVisibility(session.agent)) return globalTools;
    const storyTools = session.storyId
      ? (await nodeAgentClient.resolveStoryAgentToolsForSession(session.id, session.storyId)).enabledTools
      : [];
    const memberTools: AiSessionAgentToolName[] = !session.storyId && agentRunMembers.getBySession(session.id)
      ? ["agent_run"]
      : [];
    return uniqueAgentTools([...globalTools, ...storyTools, ...memberTools]);
  };
  const resolveTaskHandoffAgentToolsForStory = async (
    storyId: string | undefined,
    agent: string,
    sessionId?: string,
  ): Promise<AiSessionAgentToolName[]> => {
    const globalTools = await resolveGlobalAgentTools(agent);
    if (!supportsScopedAgentToolVisibility(agent)) return globalTools;
    const storyTools = storyId
      ? (await (sessionId
        ? nodeAgentClient.resolveStoryAgentToolsForSession(sessionId, storyId)
        : nodeAgentClient.resolveStoryAgentToolsForStory(storyId))).enabledTools
      : [];
    return uniqueAgentTools([...globalTools, ...storyTools]);
  };
  const appRuntime = options.appRuntime || new AppRuntimeManager(storagePaths, undefined, { managedAppRoot });
  const listAppSessions = () => appRuntime.listSessions();
  const app = Fastify({ logger: withSafeLogDestination(options.logger) as FastifyServerOptions["logger"] });
  app.addHook("onClose", async () => unsubscribeBrowserControlEvents());
  const appManagementStateDir = path.join(storagePaths.runtimeDir, "app-management");
  const installEnvironment = new AppInstallEnvironmentManager({
    dataDir: storagePaths.dataDir,
    stateDir: appManagementStateDir,
    warn: (message) => app.log?.warn?.({ message }, "app install environment warning"),
  });
  const thctlInstanceHttpBroker = new ThctlInstanceHttpBroker({
    connections: () => thctlInstanceConnections.authorizedConnections(),
    defaultControlPlaneId: () => thctlInstanceConnections.defaultControlPlaneId(),
  });
  appRuntime.replaceRuntimeEnvironment(thctlInstanceHttpBroker.environment(thctlInstanceEndpoint()));
  app.addContentTypeParser("application/octet-stream", (_request, payload, done) => done(null, payload));
  app.addContentTypeParser("application/gzip", (_request, payload, done) => done(null, payload));
  const desktopService = options.desktopService || new DesktopService({
    dataDir:storagePaths.dataDir,
    mode:["docker", "kubernetes"].includes(process.env.TASK_HANDOFF_RUNTIME_KIND || "") ? "virtual" : "local",
    installedPackage:()=>readManagedDesktopPackage(managedAppRoot,appManagementStateDir),
    canStart:()=>!appRuntime.isDraining() && !appManagement.hasActiveOperation(DESKTOP_COMPONENT_APP_ID),
    requestUpdate:async()=>{await appManagement.request(DESKTOP_COMPONENT_APP_ID,"update");},
  });
  let lastDesktopCapability="";
  const desktopChanged=()=>{
    const next=JSON.stringify(desktopService.status());
    if(next!==lastDesktopCapability){lastDesktopCapability=next;events.publish(INSTANCE_CAPABILITIES_CHANGED_EVENT_TYPE,{});}
  };
  desktopService.on("changed",desktopChanged);
  app.addHook("onReady",async()=>{await desktopService.reconcile();});
  app.addHook("onClose",async()=>{desktopService.off("changed",desktopChanged);});
  const packageLifecycles = new Map([[DESKTOP_COMPONENT_APP_ID,{
    beforeChange:()=>desktopService.beforePackageChange(),
    changed:(operation:string,succeeded:boolean)=>{
      if(operation!=="uninstall"&&succeeded)removeLegacyManagedDesktopPackage(managedAppRoot,appManagementStateDir);
      return desktopService.packageChanged(operation,succeeded);
    },
  }]]);
  app.addHook("onClose",()=>desktopService.close());
  const acpProviders = new Map<string, AcpSessionProvider>();
  const appManagement = options.appManagement || new AppManagementManager({
    packageLifecycle:(appId)=>packageLifecycles.get(appId),
    stateDir: appManagementStateDir,
    installBaseDir: managedAppRoot,
    installEnvironment,
    sessions: () => [
      ...appRuntime.listSessions(),
      ...aiSessions.list().filter((session) => session.activeTurnId).map((session) => ({ id: session.id, appId: session.agent, status: "running" })),
    ],
    stopAppRuntime: async (appId) => {
      if (appId === "codex") codexAppServer.stop();
      await appRuntime.stopSharedResource(appId);
      await acpProviders.get(appId)?.close();
    },
    publish: (event) => {
      events.publish("app.management", event);
      if(event.job?.appId===DESKTOP_COMPONENT_APP_ID)queueMicrotask(desktopChanged);
    },
    warn: (message) => app.log?.warn?.({ message }, "app management persistence warning"),
    onTerminal: async (job) => {
      if(job.appId===DESKTOP_COMPONENT_APP_ID)await desktopService.refresh();
      if (nodeAgentClient.enabled()) await nodeAgentClient.heartbeat();
    },
  });
  appRuntime.setAppLaunchAdmission((appId) => !appManagement.hasActiveOperation(appId));
  if (!options.appManagement) {
    app.addHook("onReady", async () => appManagement.startUpdateDiscovery());
    app.addHook("onClose", async () => appManagement.stopUpdateDiscovery());
  }
  const aiSessionPersistenceSettings = new AiSessionPersistenceSettingsStore(storagePaths, (reason) => {
    app.log.warn({ reason }, "AI session persistence settings were sanitized");
  });
  const initialAiSessionPersistenceSettings = aiSessionPersistenceSettings.get();
  const aiSessionConversationAttachments = new AiSessionConversationAttachmentStore(storagePaths, {
    retentionDays: initialAiSessionPersistenceSettings.attachmentRetentionDays,
    maxFileAttachmentBytes: initialAiSessionPersistenceSettings.maxFileAttachmentBytes,
    onWarning: (reason) => app.log.warn({ reason }, "AI session conversation attachment was sanitized"),
  });
  const attachmentDraftStreams = new AiSessionAttachmentDraftStreams((input) => aiSessionConversationAttachments.createDraft(input));
  let aiSessionAttachmentGcStopped = false;
  const aiSessionAttachmentGcTimer = setInterval(() => {
    if (aiSessionAttachmentGcStopped) return;
    try {
      aiSessionConversationAttachments.gc();
    } catch (error) {
      app.log.warn({ err: error }, "AI session attachment garbage collection failed; will retry.");
    }
  }, 60 * 60 * 1000);
  aiSessionAttachmentGcTimer.unref?.();
  let aiSessionNextInputSuggestions: AiSessionNextInputSuggestionCoordinator | undefined;
  app.addHook("preClose", async () => {
    aiSessionNextInputSuggestions?.dispose();
    aiSessionAttachmentGcStopped = true;
    clearInterval(aiSessionAttachmentGcTimer);
  });
  const aiSessions = options.aiSessionRegistry || createAiSessionRegistry({
    conversationAttachments: aiSessionConversationAttachments,
    onDiagnostic: (diagnostic) => app.log.warn({ diagnostic }, "AI session diagnostic"),
  });
  const aiSessionHistory = new AiSessionHistoryStore(storagePaths, {
    limit: initialAiSessionPersistenceSettings.historyLimit,
    onWarning: (warning) => app.log.warn({ warning }, "AI session history entry was sanitized"),
    onRemove: (sessionId) => aiSessionConversationAttachments.releaseSession(sessionId),
  });
  const aiSessionController = new AiSessionController(aiSessions, resolveTaskHandoffAgentToolsForSession, {
    instanceId,
    appSessions: listAppSessions,
    browserPages: () => browserControl.allPages(),
  });
  const internalTriggers = new InternalSessionTriggers(
    (id) => appRuntime.isDraining() ? undefined : aiSessions.get(id), aiSessionController,
    (error, sessionId) => app.log.warn({ err: error, sessionId }, "internal session continuation failed"),
  );
  const unsubscribeContinuations = thctlInstanceConnections.subscribe(() => queueMicrotask(() => internalTriggers.changed()));
  const thctlInstanceAgentTools = new ThctlInstanceAgentTools({
    connections: thctlInstanceConnections, triggers: internalTriggers,
  });
  let aiSessionClose: AiSessionCloseCoordinator | undefined;
  const aiSessionProviderCapabilities = () => aiSessionProviders.capabilities();
  const legacyTriggers = new TriggerStore(storagePaths);
  const triggers = new SessionTriggerStore(storagePaths, {
    instanceId,
    legacyIndex: () => legacyTriggers.list(),
    legacyPath: legacyTriggers.indexPath(),
  });
  const triggerExecutor = new SessionTriggerExecutor(triggers, aiSessionController);
  const triggerManager = new SessionTriggerManager(
    triggers,
    triggerExecutor,
    storagePaths,
    (type, payload) => events.publish(type, payload),
    instanceId,
  );
  const publishLegacyTriggerSnapshot = () => {
    events.publish("trigger.updated", projectTriggerV1Index(triggers.list(), instanceId));
  };
  const publishTemplateChange = (template: { templateId: string; definitionHash: string }, change: "created" | "updated" | "deleted") => {
    events.publish("trigger.template.changed", templateChangedEvent(template, triggers.revision(), change, instanceId));
    publishLegacyTriggerSnapshot();
  };
  const publishSessionEvent = (trigger: SessionTrigger, change: "created" | "updated" | "removed") => {
    events.publish("trigger.session.changed", sessionChangedEvent(
      trigger,
      triggers.revision(),
      change,
      instanceId,
      triggers.hasActiveSessionTriggers(trigger.target.aiSessionId),
    ));
  };
  const publishSessionChange = (trigger: SessionTrigger, change: "created" | "updated" | "removed") => {
    publishSessionEvent(trigger, change);
    publishLegacyTriggerSnapshot();
  };
  const publishRunChange = (result: { trigger: SessionTrigger; run?: SessionTriggerRun }) => {
    if (!result.run) return;
    events.publish("trigger.run.changed", runChangedEvent(result.trigger, result.run, triggers.revision()));
    publishSessionEvent(result.trigger, "updated");
  };
  nodeAgentClient = new NodeAgentRegistrationClient(nodeAgentRegistrationConfigFromEnv(), async () => ({
    ...(await controlledInstanceSnapshot(
      appRuntime,
      storagePaths,
      aiSessions,
      triggers,
      aiSessionController.timelineCapabilities(),
      aiSessionProviderCapabilities(),
      gitCredentialBrokerInstalled,
      installEnvironment,
      desktopService.status(),
      browserControl.capabilities(),
      thMiniAppEngineCapabilities,
      thMiniAppDebugEnabled,
    )),
    aiSessionsStreamId: aiSessionStreamId,
    aiSessionsRevision: aiSessionSnapshotRevision,
  }));
  const resolveStoryCreateAppendedPrompt = async (storyId?: string) => {
    if (!storyId || !nodeAgentClient.enabled() || !(await nodeAgentClient.supportsStoryContextPrompting())) return undefined;
    try {
      const resolution = await nodeAgentClient.resolveStoryContext(storyId, "session-create", { instanceId });
      return resolution.renderedContext || undefined;
    } catch (cause) {
      throw Object.assign(new Error("Story context could not be resolved for this AI Session."), {
        code: "AI_SESSION_STORY_CONTEXT_UNAVAILABLE",
        statusCode: 502,
        cause,
      });
    }
  };
  const applyAssistantStorySessionPolicy = async <T extends {
    storyId?: string;
    cwd: { type: "runtime-path"; path: string };
    cwdFolderId?: string;
    gitSelection?: unknown;
    workspaceSelection?: unknown;
  }>(body: T): Promise<T> => {
    if (!body.storyId || !nodeAgentClient.enabled() || !(await nodeAgentClient.supportsAssistantStories())) return body;
    let policy;
    try {
      policy = await nodeAgentClient.resolveAssistantStoryPolicy(body.storyId);
    } catch (cause) {
      throw assistantStoryPolicyUnavailableError(cause);
    }
    if (!policy.assistant) return body;
    return applyAssistantStorySessionBinding(body, policy);
  };
  const storyAgentTools = new StoryAgentToolService(
    nodeAgentClient,
    (sessionId) => agentRunMembers.getBySession(sessionId),
  );
  const thMiniAppAgentTools = new ThMiniAppAgentToolService(nodeAgentClient);
  const bundledOpenCodeStoryPlugin = path.join(__dirname, "opencode-story-plugin.mjs");
  const sessionTriggerAgentTools = new SessionTriggerAgentToolService({
    store: triggers,
    resolveSessionById: (sessionId) => aiSessions.get(sessionId),
    supportsLiveMessageEvents: (agent) => Boolean(agent && aiSessionController.timelineCapabilities().liveItemAgents.includes(agent)),
    scriptRuntimeSnapshot: (sessionTriggerId) => triggerExecutor.scriptRuntimeSnapshot(sessionTriggerId),
    ...(nodeAgentClient.enabled() ? {
      authorizeCrossInstanceSource: async (input) => { await nodeAgentClient.authorizeSessionTriggerSource(input); },
    } : {}),
    onChanged: (trigger, change) => {
      publishSessionChange(trigger, change);
      triggerManager.restart();
    },
  });
  const storyAgentToolBridge = nodeAgentClient.enabled() ? new StoryAgentToolBridge({
    resolveInstanceTools,
    service: storyAgentTools,
    thMiniAppService: thMiniAppAgentTools,
    thMiniAppDebugEnabled,
    resolveSession: (provider, providerSessionId) => aiSessions.getByProviderSessionId(provider, providerSessionId),
    endpoint: `${browserCdpHttpEndpoint}/api/internal/agent-tools`,
    pluginPath: fs.existsSync(bundledOpenCodeStoryPlugin) ? bundledOpenCodeStoryPlugin : undefined,
    sessionTriggerTools: sessionTriggerAgentTools,
    issueBrowserCdpAccess: async (session) => {
      const expiresInSeconds = (expiresAt: string) => Math.max(0, Math.ceil((Date.parse(expiresAt) - Date.now()) / 1000));
      const accessAtRequest = browserControl.access();
      app.log.info({
        sessionId: session.id,
        active: accessAtRequest.active,
        accessRevision: accessAtRequest.revision,
        readySources: browserControl.listSources().length,
      }, "browser.cdp.access.requested");
      if (!accessAtRequest.active) {
        const request = browserControl.requestInstanceAccess(session.id, session.lastMessageControlPlaneId);
        if (request) {
          const decision = await browserControl.waitForAccessDecision(request.requestRef, EMBEDDED_BROWSER_ACCESS_WAIT_MS);
          app.log.info({
            sessionId: session.id,
            requestRef: request.requestRef,
            decision: decision.status,
          }, "browser.cdp.access.approval-resolved");
          if (decision.status !== "granted") {
            return EmbeddedBrowserCdpAccessResultSchema.parse({
              status: decision.status,
              requestRef: decision.request.requestRef,
              ...(decision.status === "pending" ? {
                expiresAt: decision.request.expiresAt,
                expiresInSeconds: expiresInSeconds(decision.request.expiresAt),
              } : {}),
              message: decision.status === "denied"
                ? "The user denied Agent browser access for this controlled instance."
                : decision.status === "expired"
                  ? "The browser access approval expired. Call browser_cdp_access again to request a new approval."
                  : "Approve Agent browser access for this controlled instance in the approval center, then call browser_cdp_access again.",
            });
          }
        }
      }
      if (browserControl.listSources().length === 0) {
        app.log.info({ sessionId: session.id }, "browser.cdp.access.source-ensure-requested");
        browserControl.requestCdpSourceEnsure();
        const ready = await browserControl.waitForReadySource(EMBEDDED_BROWSER_SOURCE_READY_WAIT_MS);
        app.log.info({ sessionId: session.id, ready }, "browser.cdp.access.source-ensure-resolved");
        if (!ready) {
          throw Object.assign(new Error("The desktop browser source did not become ready. Keep a Control Plane window open and call browser_cdp_access again."), {
            code: "BROWSER_SOURCE_UNAVAILABLE",
            statusCode: 503,
          });
        }
      }
      app.log.info({
        sessionId: session.id,
        readySources: browserControl.listSources().length,
      }, "browser.cdp.access.token-issued");
      const issued = browserControl.issueCdpToken(session.id);
      return EmbeddedBrowserCdpAccessResultSchema.parse({
        status: "granted",
        httpEndpoint: browserCdpHttpEndpoint,
        token: issued.token,
        expiresAt: issued.expiresAt,
        expiresInSeconds: expiresInSeconds(issued.expiresAt),
        protocolVersion: EMBEDDED_BROWSER_CHANNEL_PROTOCOL_VERSION,
      });
    },
    ...(THCTL_INSTANCE_CONNECTIONS_READY ? { thctlInstanceTools: thctlInstanceAgentTools } : {}),
  }) : undefined;
  const replaceManagedAppEnvironment = () => appRuntime.replaceManagedEnvironment({
    ...managedAppEnvironment(managedModelEnv),
    ...installEnvironment.runtimeOverrides(),
  });
  installEnvironment.onChange(replaceManagedAppEnvironment);
  replaceManagedAppEnvironment();
  const codexRuntimePrivateEnvironment = (enabled: boolean) => ({
    ...(storyAgentToolBridge?.runtimeEnvironment() || {}),
    ...(enabled ? { [CODEX_BUILTIN_PROVIDER_ENV]: "1" } : {}),
  });
  appRuntime.replaceSharedResourcePrivateEnvironment?.("codex", codexRuntimePrivateEnvironment(initialCodexBuiltinProviderEnabled));
  appRuntime.replaceSharedResourcePrivateEnvironment?.("opencode", storyAgentToolBridge?.openCodeRuntimeEnvironment() || {});

  await app.register(websocket, { options: TASK_HANDOFF_WEBSOCKET_SERVER_OPTIONS });
  registerDesktopRoutes(app,desktopService,()=>process.env.TASK_HANDOFF_CONTROL_MODE === "controlled" ? process.env.TASK_HANDOFF_REGISTRATION_TOKEN?.trim() : undefined);
  registerAuth(app, auth);
  registerBrowserControlRoutes({
    app,
    service: browserControl,
    relay: browserControlRelay,
    registrationToken: process.env.TASK_HANDOFF_REGISTRATION_TOKEN?.trim(),
  });
  registerBrowserCdpBridgeRoutes({
    app,
    service: browserControl,
    relay: browserControlRelay,
    httpEndpoint: browserCdpHttpEndpoint,
    sessionExists: (sessionRef) => Boolean(aiSessions.get(sessionRef)),
    sessionControlPlaneId: (sessionRef) => aiSessions.get(sessionRef)?.lastMessageControlPlaneId,
  });
  registerThctlInstanceConnectionRoutes({
    app,
    service: thctlInstanceConnections,
    broker: thctlInstanceHttpBroker,
    registrationToken: process.env.TASK_HANDOFF_REGISTRATION_TOKEN?.trim(),
  });
  const instanceShellRuntime = new InstanceShellRuntime({
    environment: () => appRuntime.processEnvironment(),
    prepareShell: (command, args, env) => appRuntime.prepareShell(command, args, env),
  });
  registerInstanceShellRoute(app, instanceShellRuntime);
  app.addHook("preHandler", async (request, reply) => {
    if (request.method === "GET") return;
    const match = /^\/api\/ai-sessions\/([^/]+)(?:\/|$)/.exec(request.url.split("?")[0]!);
    if (!match) return;
    const sessionId = decodeURIComponent(match[1]!);
    if (!agentRunMembers.getBySession(sessionId)) return;
    return reply.code(409).send({
      error: {
        code: "AGENT_RUN_MEMBER_SESSION_MANAGED",
        message: "Agent Run member sessions are managed by the Node Agent and cannot be changed through the public AI Session API.",
      },
    });
  });
  storyAgentToolBridge?.register(app);

  app.addHook("onReady", async () => {
    if (nodeAgentClient.enabled()) {
      await nodeAgentClient.start();
    }
  });

  app.addHook("onClose", async () => {
    unsubscribeThctlConnectionEvents();
    unsubscribeContinuations();
    thctlInstanceHttpBroker.close();
    thctlInstanceConnections.close();
    await instanceShellRuntime.shutdown(1001, "Controlled instance is shutting down.");
    attachmentDraftStreams.dispose();
    nodeAgentClient.stop();
    triggerManager.stop();
    appRuntime.dispose?.();
  });
  const appSessionStreamId = `aps_${instanceId}_${crypto.randomUUID()}`;
  let lastAiSessionSnapshot: AiSessionsSnapshot | undefined;
  type AiSessionRuntimeEvent =
    | { type: typeof AiSessionEventType.Snapshot; payload: AiSessionSnapshotEvent }
    | { type: typeof AiSessionEventType.Patch; payload: AiSessionPatchEvent }
    | { type: typeof AiSessionEventType.Removed; payload: AiSessionRemovedEvent };
  const aiSessionEventHistory: Array<AiSessionRuntimeEvent & { snapshot: AiSessionsSnapshot; createdAtMs: number }> = [];
  const aiSessionLifecycleById = new Map<string, string>();
  let aiSessionTimer: ReturnType<typeof setInterval> | undefined;
  let startupAiSessionTask: ReturnType<typeof setImmediate> | undefined;
  const pendingRemovedAiSessionIds = new Set<string>();
  let appSessionsFingerprint = "";
  let appSessionSnapshotRevision = 0;
  const streamDiagnostics = { aiDiscoveryUnchanged: 0, aiDiscoveryCorrections: 0, appUnchanged: 0 };
  type AppSessionRuntimeEvent =
    | { type: typeof AppSessionEventType.Snapshot; payload: AppSessionSnapshotEvent }
    | { type: typeof AppSessionEventType.Patch; payload: AppSessionPatchEvent }
    | { type: typeof AppSessionEventType.Removed; payload: AppSessionRemovedEvent };
  const appSessionEventHistory: Array<AppSessionRuntimeEvent & { createdAtMs: number }> = [];
  let lastAppSessionSnapshot = appSessionsSnapshotFromRecords([]);
  const aiSessionDiscovery = options.aiSessionDiscovery || new AiSessionDiscoveryCoordinator(({ providerId, error }) => {
    app.log.warn({ err: error, providerId }, "AI session discovery provider failed");
  });
  const aiSessionProviders = new AiSessionProviderRegistry(aiSessionController, aiSessionDiscovery);
  const agentSubscriptions = new AgentSubscriptionService({
    instanceId,
    registry: aiSessionProviders,
    publish: (payload, agent) => {
      events.publish(AgentSubscriptionEventType.Updated, payload, undefined, undefined, { agent });
    },
  });
  app.addHook("onClose", async () => agentSubscriptions.dispose());
  registerAgentSubscriptionRoutes({ app, service: agentSubscriptions });
  function codexSharedProcessIdle() {
    const codexSessionBusy = aiSessions.all().some((session) => session.agent === "codex"
      && (session.status === "running" || session.status === "waiting"));
    if (codexSessionBusy) return false;
    return !appRuntime.listSessions().some((session) => session.appId === "codex" && session.status === "running");
  }
  async function reloadCodexSharedProcess() {
    if (!codexSharedProcessIdle()) {
      throw Object.assign(new Error("Codex shared process still has running sessions. Wait until they are idle before reloading."), {
        code: "AGENT_SUBSCRIPTION_RELOAD_BUSY",
        statusCode: 409,
      });
    }
    try {
      await appRuntime.stopSharedResource("codex");
    } catch (error) {
      throw Object.assign(new Error(error instanceof Error ? error.message : "The Codex shared process could not be stopped."), {
        code: "AGENT_SUBSCRIPTION_RELOAD_FAILED",
        statusCode: 409,
      });
    }
    appRuntime.ensureSharedResource("codex");
    await codexAppServer.ensureReady(appSessionsWithSharedCodexAppServer());
  }
  const codexBuiltinProviderRuntime = new CodexBuiltinProviderRuntime({
    initialEnabled: initialCodexBuiltinProviderEnabled,
    hasActiveSharedProcess: () => Boolean(appRuntime.sharedResourceInfo("codex")),
    isIdle: codexSharedProcessIdle,
    applyConfig: (enabled) => {
      const next = applyManagedCodexModelConfig(managedModelEnv, privateModelCatalog, codexManagedSettings, {
        codexBuiltinProviderEnabled: enabled,
      });
      codexModelConfigOptions.codexBuiltinProviderEnabled = enabled;
      codexManagedConfig = next;
      Object.assign(managedModelEnv, next.providerEnvironment || {});
      const defaults = codexThreadStartDefaults(enabled, next, codexBuiltinDefaultModel()?.modelUpstreamName);
      threadStartDefaults.model = defaults.model;
      threadStartDefaults.modelProvider = defaults.modelProvider;
    },
    setRuntimeEnvironment: (enabled, options) => {
      appRuntime.replaceSharedResourcePrivateEnvironment?.("codex", codexRuntimePrivateEnvironment(enabled), options);
    },
    stopSharedProcess: () => appRuntime.stopSharedResource("codex"),
    cancelPendingLogin: () => agentSubscriptions.cancelPendingLoginIfAny("codex"),
    onCancelPendingLoginError: (error) => app.log.warn({ err: error }, "Codex subscription login cancellation failed while disabling the built-in provider"),
  });
  function verifyCodexBuiltinSelectionUsable() {
    if (!codexBuiltinProviderRuntime.state().enabled) {
      throw Object.assign(new Error("The Codex built-in provider is not enabled on this instance."), {
        code: "AI_SESSION_MODEL_SELECTION_UNSUPPORTED",
        statusCode: 409,
      });
    }
    const snapshot = agentSubscriptions.cachedSnapshot("codex");
    if (snapshot?.loginPending) {
      throw Object.assign(new Error("Codex subscription login is still waiting for authorization."), {
        code: "AI_SESSION_MODEL_SELECTION_UNAVAILABLE",
        statusCode: 409,
      });
    }
    if (snapshot?.reloadRequired) {
      throw Object.assign(new Error("Codex must be reloaded before the official provider can be used. Reload the Codex process and verify the account."), {
        code: "AI_SESSION_MODEL_SELECTION_UNAVAILABLE",
        statusCode: 409,
      });
    }
    if (snapshot?.state !== "authenticated") {
      throw Object.assign(new Error("Sign in to a ChatGPT subscription before using a built-in Codex model."), {
        code: "AI_SESSION_MODEL_SELECTION_UNAVAILABLE",
        statusCode: 409,
      });
    }
  }
  function codexBuiltinSelectionOptions() {
    return { enabled: codexBuiltinProviderRuntime.state().enabled, verify: verifyCodexBuiltinSelectionUsable };
  }
  /** The single visible default model from the current official catalog. */
  function codexBuiltinDefaultModel() {
    const models = agentSubscriptions.cachedModels("codex");
    if (!models) return undefined;
    const visible = models.filter((model) => model.visible !== false);
    const defaults = visible.filter((model) => model.isDefault === true);
    return defaults.length === 1 ? defaults[0] : undefined;
  }
  function projectCodexBuiltinModel(model: string): AiSessionBuiltinModelSelection | undefined {
    const models = agentSubscriptions.cachedModels("codex");
    if (!models) {
      // The native catalog has not been read yet, but Codex persisted this
      // provider. Keep the stable model name so resume still verifies it.
      return { builtinProvider: "openai", modelName: model, modelUpstreamName: model };
    }
    const match = models.find((candidate) => candidate.modelUpstreamName === model);
    if (!match) return undefined;
    return {
      builtinProvider: "openai",
      modelName: match.modelName,
      modelUpstreamName: match.modelUpstreamName,
    };
  }
  function projectCustomCodexModelSelection(modelProvider: string, model: string) {
    const entities = privateModelCatalog?.entities.filter((candidate) => candidate.protocols.includes("openai-responses")) || [];
    // Codex persists the provider name in its own namespace. Older threads may
    // report a generic provider instead of the managed provider id we assign to
    // the model entity. Prefer the exact provider mapping, then reconcile by a
    // model name that is unique in this instance catalog.
    const entity = entities.find((candidate) => codexProviderId(candidate.id) === modelProvider)
      || (() => {
        const matches = entities.filter((candidate) => candidate.modelNames.some((entry) => modelNameEntryMatches(entry, model)));
        return matches.length === 1 ? matches[0] : undefined;
      })();
    const entry = entity && selectModelNameEntry(entity.modelNames, model);
    return entity && entry
      ? { modelEntityId: entity.id, modelName: entry.name, modelUpstreamName: modelNameEntryIdentity(entry) }
      : undefined;
  }
  const configuredDeltaCoalescingWindow = process.env.TASK_HANDOFF_AI_SESSION_DELTA_COALESCE_MS;
  const aiSessionMessageDeltas = new AiSessionMessageDeltaCoalescer({
    messageStreamId: aiSessionStreamId,
    emit: (payload, position) => events.publish(AiSessionEventType.MessageDelta, payload, position),
    windowMs: configuredDeltaCoalescingWindow === undefined
      ? undefined
      : Number(configuredDeltaCoalescingWindow),
  });
  const aiSessionTimelineItemDeltas = new AiSessionMessageDeltaCoalescer<AiSessionTimelineItemDeltaEvent>({
    emit: (payload) => events.publish(AiSessionEventType.TimelineItemDelta, payload),
    windowMs: configuredDeltaCoalescingWindow === undefined
      ? undefined
      : Number(configuredDeltaCoalescingWindow),
  });
  const codexAccountStorageIsolated = () => {
    if (process.env.TASK_HANDOFF_CONTROL_MODE !== "controlled") return false;
    const codexHome = process.env.CODEX_HOME?.trim();
    if (!codexHome) return false;
    const runtimeKind = process.env.TASK_HANDOFF_RUNTIME_KIND;
    let expected: string;
    if (runtimeKind === "local") {
      const dataDir = process.env.TASK_HANDOFF_DATA_DIR?.trim();
      if (!dataDir) return false;
      expected = path.resolve(dataDir, "configs", "codex");
    } else if (runtimeKind === "docker" || runtimeKind === "kubernetes") {
      expected = "/home/agent/.codex";
    } else {
      return false;
    }
    if (path.resolve(codexHome) !== path.resolve(expected)) return false;
    try {
      const stat = fs.lstatSync(expected);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
      if (process.platform !== "win32" && typeof process.getuid === "function") {
        if (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) return false;
      }
      return true;
    } catch {
      return false;
    }
  };
  const codexAppServer = options.codexAppServer || new CodexAppServerSessionBridge(aiSessions, {
    projectUnboundThreads: false,
    // Model/provider switching in an existing session is derived from the
    // app-server artifact version. Republish the instance snapshot as soon as
    // that version resolves so a freshly started instance does not advertise
    // "no model switching" until the next heartbeat interval elapses.
    onCapabilitiesChanged: () => {
      if (nodeAgentClient.enabled()) void nodeAgentClient.heartbeat().catch(() => undefined);
    },
    ensureAppSessions: async () => {
      appRuntime.ensureSharedResource("codex");
      return appSessionsWithSharedCodexAppServer();
    },
    timelineStorePath: path.join(storagePaths.dataDir, "ai-session-timeline", "codex"),
    threadStartDefaults,
    resolveThreadStartDefaults: () => {
      const defaults = codexThreadStartDefaults(
        codexBuiltinProviderRuntime.state().enabled,
        codexManagedConfig,
        codexBuiltinDefaultModel()?.modelUpstreamName,
      );
      if (codexBuiltinProviderRuntime.state().enabled && defaults.modelProvider === "openai") {
        if (!defaults.model) {
          throw Object.assign(new Error("Select a model before creating a session on the built-in Codex provider."), {
            code: "AI_SESSION_MODEL_SELECTION_UNAVAILABLE",
            statusCode: 409,
          });
        }
        verifyCodexBuiltinSelectionUsable();
      }
      return defaults;
    },
    subscriptionIsolationGuard: codexAccountStorageIsolated,
    subscriptionOfficialProviderEnabled: () => codexBuiltinProviderRuntime.state().enabled,
    subscriptionOfficialAuthFilePath: () => {
      if (!codexAccountStorageIsolated()) return undefined;
      const codexHome = process.env.CODEX_HOME?.trim();
      return codexHome ? path.join(codexHome, "auth.json") : undefined;
    },
    subscriptionReloadProcess: reloadCodexSharedProcess,
    resolveModelSelection: (selection) => {
      const resolved = resolveControlledPrivateModelSelection(privateModelCatalog, "codex", selection, {
        builtin: codexBuiltinSelectionOptions(),
      });
      if (!resolved) return undefined;
      if (isAiSessionBuiltinModelSelection(resolved)) {
        return {
          model: resolved.modelUpstreamName,
          modelProvider: resolved.builtinProvider,
        };
      }
      return {
        // Drive Codex with the stable upstream name so a display rename is
        // inert: the label only ever describes the model in the UI.
        model: resolved.modelUpstreamName ?? resolved.modelName,
        modelProvider: codexProviderId(resolved.modelEntityId),
      };
    },
    projectModelSelection: (modelProvider, model) => {
      // `openai` is the built-in provider namespace, but older custom
      // configurations also persisted it. Only when the instance switch is off
      // do we fall back to the legacy entity-name reconciliation.
      if (modelProvider === "openai") {
        if (!codexBuiltinProviderRuntime.state().enabled) return projectCustomCodexModelSelection(modelProvider, model);
        return projectCodexBuiltinModel(model);
      }
      return projectCustomCodexModelSelection(modelProvider, model);
    },
    onDiagnostic: (diagnostic) => app.log.warn({ diagnostic }, "Codex model selection diagnostic"),
    onMessageDelta: (delta) => {
      const payload = AiSessionMessageDeltaEventSchema.parse({
        instanceId,
        nodeId: process.env.TASK_HANDOFF_NODE_ID,
        ...delta,
        generatedAt: new Date().toISOString(),
      });
      aiSessionMessageDeltas.push(payload);
    },
    onEventSourceClose: () => {
      aiSessionMessageDeltas.flushAll("event-source-close");
      aiSessionNextInputSuggestions?.cancelPending();
      retainCodexTimelineHistory();
    },
    onSuccessfulTurn: (sessionId, providerTurnId) => aiSessionNextInputSuggestions?.observeSuccessfulTurn(sessionId, providerTurnId),
  });
  const workspaceMentions = new WorkspaceMentionSource();
  const aiSessionMentions = new AiSessionMentionService(workspaceMentions);
  const claudeSkillMentions = claudeSkillMentionSource();
  aiSessionMentions.register("claude", claudeSkillMentions);
  aiSessionMentions.register("codex", {
    catalog: (session) => codexAppServer.mentionCatalog(session),
    searchFiles: (session, query) => codexAppServer.searchMentionFiles(session, query),
  });
  const openCode = new OpenCodeSessionBridge(aiSessions, {
    instructionSnapshotPath: path.join(storagePaths.dataDir, "opencode-story-instructions.json"),
    briefToolUpdates: readControlledPrivateOpenCodeBriefToolUpdates(managedModelEnv),
    resolveModelSelection: (selection) => {
      const resolved = resolveControlledPrivateModelSelection(privateModelCatalog, "opencode", selection);
      // Same as Codex: the request model is the stable upstream name, so a
      // display rename never changes what OpenCode asks the relay for.
      return resolved && isAiSessionEntityModelSelection(resolved)
        ? { providerID: `task-handoff-${resolved.modelEntityId}`, modelID: resolved.modelUpstreamName ?? resolved.modelName }
        : undefined;
    },
    projectModelSelection: (providerID, modelID) => {
      const entityId = providerID.startsWith("task-handoff-") ? providerID.slice("task-handoff-".length) : undefined;
      const entities = privateModelCatalog?.entities.filter((candidate) => candidate.protocols.includes("openai-chat-completions")) || [];
      const matches = entities.filter((candidate) => (!entityId || candidate.id === entityId) && candidate.modelNames.some((entry) => modelNameEntryMatches(entry, modelID)));
      if (matches.length !== 1) return undefined;
      const entry = selectModelNameEntry(matches[0].modelNames, modelID);
      return entry
        ? { modelEntityId: matches[0].id, modelName: entry.name, modelUpstreamName: modelNameEntryIdentity(entry) }
        : undefined;
    },
    generateTitle: (input) => requestControlledAiSessionTitle({
      catalog: privateModelCatalog,
      ...input,
    }),
    onSuccessfulTurn: (sessionId, providerTurnId) => aiSessionNextInputSuggestions?.observeSuccessfulTurn(sessionId, providerTurnId),
    connection: () => {
      appRuntime.ensureSharedResource("opencode");
      const connection = appRuntime.sharedResourcePrivateConnection("opencode");
      if (!connection) throw Object.assign(new Error("OpenCode shared server connection is unavailable."), { code: "OPENCODE_SERVER_UNAVAILABLE" });
      return connection;
    },
    workspaceRoots: () => {
      const configured = repositoryWorkspaceRootsFromEnv();
      return configured.length ? configured : [process.env.TASK_HANDOFF_WORKSPACE || process.cwd()];
    },
    // Closed direct sessions stay live in OpenCode (it cannot unarchive), so
    // discovery must not resurrect them from the provider's active list.
    closedProviderSessionIds: () => new Set(
      aiSessionHistory.list()
        .filter((item) => item.agent === "opencode")
        .map((item) => item.providerSessionId),
    ),
    onMessageDelta: (delta) => {
      const payload = AiSessionMessageDeltaEventSchema.parse({
        instanceId,
        nodeId: process.env.TASK_HANDOFF_NODE_ID,
        ...delta,
        generatedAt: new Date().toISOString(),
      });
      aiSessionMessageDeltas.push(payload);
    },
    onTimelineItemDelta: (delta) => {
      aiSessionTimelineItemDeltas.push(AiSessionTimelineItemDeltaEventSchema.parse({
        instanceId,
        nodeId: process.env.TASK_HANDOFF_NODE_ID,
        ...delta,
        generatedAt: new Date().toISOString(),
      }));
    },
    onEventSourceClose: () => {
      aiSessionMessageDeltas.flushAll("event-source-close");
      aiSessionTimelineItemDeltas.flushAll("event-source-close");
      aiSessionNextInputSuggestions?.cancelPending();
    },
    onDiagnostic: (diagnostic) => app.log.warn({ diagnostic }, "OpenCode adapter diagnostic"),
    onProviderLifecycleTransition: async ({ session, disposition }) => {
      if (!aiSessionClose) {
        aiSessions.restoreAuthority(session);
        return;
      }
      try {
        await aiSessionClose.convergeObservedProviderLifecycle(session, disposition);
      } catch (error) {
        app.log.warn({ err: error, aiSessionId: session.id, providerSessionId: session.providerSessionId, disposition }, "failed to converge AI session subtree after provider lifecycle transition");
      }
    },
  });
  aiSessionMentions.register("opencode", { catalog: (session) => openCode.mentionCatalog(session) });
  aiSessionNextInputSuggestions = new AiSessionNextInputSuggestionCoordinator({
    registry: aiSessions,
    isEnabled: () => aiSessionNextInputSuggestionEnabled,
    reasoningEffort: () => aiSessionNextInputSuggestionReasoningEffort,
    modelSelection: () => aiSessionNextInputSuggestionModelSelection,
    generate: async ({ session, messages, reasoningEffort, signal }) => {
      if (session.agent !== "codex" && session.agent !== "opencode") {
        throw new AiSessionNextInputGenerationError(
          "AI_SESSION_NEXT_INPUT_GENERATION_UNSUPPORTED",
          "This agent does not support next input suggestions.",
        );
      }
      const modelSelection = aiSessionNextInputSuggestionModelSelection
        ?? (session.modelSelection && isAiSessionEntityModelSelection(session.modelSelection) ? session.modelSelection : undefined);
      if (!modelSelection) {
        throw new AiSessionNextInputGenerationError(
          "AI_SESSION_NEXT_INPUT_MODEL_UNRESOLVED",
          "AI model is not configured for this session.",
        );
      }
      return requestControlledAiSessionStructuredModel({
        catalog: privateModelCatalog,
        modelSelection,
        ...(reasoningEffort ? { reasoningEffort } : {}),
        messages,
        outputSchema: AI_SESSION_NEXT_INPUT_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
        schemaName: "ai_session_next_input_suggestion",
        errorCodePrefix: "AI_SESSION_NEXT_INPUT_SUGGESTION",
        env: managedModelEnv,
        signal,
      });
    },
    onDiagnostic: (diagnostic) => app.log.warn({ diagnostic }, "AI session next-input suggestion diagnostic"),
  });
  for (const session of aiSessions.list()) aiSessionNextInputSuggestions.observeBaseline(session);
  if (!aiSessionNextInputSuggestionEnabled) aiSessionNextInputSuggestions.setEnabled(false);
  function retainCodexTimelineHistory() {
    if (typeof codexAppServer.retainTimelineHistory !== "function") return;
    try {
      codexAppServer.retainTimelineHistory([
        ...aiSessions.all()
          .filter((session) => session.agent === "codex")
          .flatMap((session) => session.providerSessionId ? [session.providerSessionId] : []),
        ...aiSessionHistory.list()
          .filter((session) => session.agent === "codex")
          .map((session) => session.providerSessionId),
      ]);
    } catch (error) {
      app.log.warn({ err: error }, "Codex Timeline persistence cleanup failed");
    }
  }
  retainCodexTimelineHistory();
  app.put<{ Body: unknown }>("/api/internal/ai-session-persistence-settings", nodeAgentApiRoute({
    code: "AI_SESSION_PERSISTENCE_SETTINGS_FORBIDDEN",
    message: "Instance registration token is required.",
  }), async (request, reply) => {
    const next = AiSessionPersistenceSettingsInputSchema.parse(request.body || {});
    try {
      const settings = aiSessionPersistenceSettings.put(next);
      aiSessionConversationAttachments.setRetentionDays(settings.attachmentRetentionDays);
      aiSessionConversationAttachments.setMaxFileAttachmentBytes(settings.maxFileAttachmentBytes);
      const history = aiSessionHistory.setRetentionLimit(next.historyLimit);
      retainCodexTimelineHistory();
      return { data: {
        applied: true,
        historyLimit: history.limit,
        attachmentRetentionDays: settings.attachmentRetentionDays,
        maxFileAttachmentBytes: settings.maxFileAttachmentBytes,
        removedHistoryCount: history.removed.length,
      } };
    } catch (error: unknown) {
      request.log.error({ err: error }, "AI session persistence settings could not be applied");
      return reply.code(500).send({ error: {
        code: "AI_SESSION_PERSISTENCE_SETTINGS_APPLY_FAILED",
        message: "AI session persistence settings could not be applied.",
      } });
    }
  });

  app.put<{ Body: unknown }>("/api/internal/ai-session-next-input-suggestion-settings", nodeAgentApiRoute({
    code: "AI_SESSION_NEXT_INPUT_SUGGESTION_SETTINGS_FORBIDDEN",
    message: "Instance registration token is required.",
  }), async (request, reply) => {
    const parsed = z.object({
      enabled: z.boolean(),
      reasoningEffort: AiSessionNextInputSuggestionReasoningEffortSchema.optional(),
      modelSelection: AiSessionEntityModelSelectionSchema.nullable().optional(),
    }).safeParse(request.body || {});
    if (!parsed.success) {
      return reply.code(400).send({ error: {
        code: "AI_SESSION_NEXT_INPUT_SUGGESTION_SETTINGS_INVALID",
        message: "AI session next-input suggestion settings are invalid.",
      } });
    }
    const next = parsed.data;
    if (next.modelSelection !== undefined) {
      try {
        aiSessionNextInputSuggestionModelSelection = next.modelSelection === null
          ? undefined
          : resolveControlledNextInputSuggestionModelSelection(privateModelCatalog, next.modelSelection);
      } catch (error) {
        return reply.code(400).send({ error: {
          code: error && typeof error === "object" && "code" in error && typeof error.code === "string"
            ? error.code
            : "AI_SESSION_NEXT_INPUT_SUGGESTION_MODEL_UNAVAILABLE",
          message: error instanceof Error ? error.message : "The custom suggestion model is unavailable.",
        } });
      }
    }
    aiSessionNextInputSuggestionReasoningEffort = next.reasoningEffort ?? aiSessionNextInputSuggestionReasoningEffort;
    aiSessionNextInputSuggestionEnabled = next.enabled;
    aiSessionNextInputSuggestions?.setModelSelection(aiSessionNextInputSuggestionModelSelection);
    aiSessionNextInputSuggestions?.setReasoningEffort(aiSessionNextInputSuggestionReasoningEffort);
    aiSessionNextInputSuggestions?.setEnabled(next.enabled);
    return { data: {
      applied: true,
      enabled: next.enabled,
      reasoningEffort: aiSessionNextInputSuggestionReasoningEffort,
    } };
  });
  const claudeControlSock = new ClaudeControlSockSessionBridge(aiSessions, undefined, { skillMentions: claudeSkillMentions });
  aiSessionProviders.register({
    agent: "codex",
    controlProvider: codexAppServer,
    discoveryProvider: codexAppServer,
    ...(codexAppServer.subscription ? { subscription: codexAppServer.subscription } : {}),
    ensureReady: async () => {
      appRuntime.ensureSharedResource("codex");
      await codexAppServer.ensureReady(appSessionsWithSharedCodexAppServer());
    },
    capability: () => ({
      agent: "codex",
      actions: {
        create: true,
        send: true,
        queue: true,
        steer: true,
        interrupt: true,
        archive: true,
        delete: true,
        fork: true,
        rename: true,
        approvalDecisions: ["allow", "deny", "skip"],
        ...(codexAppServer.supportsEphemeralSideChat() ? { sideChat: { ephemeral: true } } : {}),
      },
      permissionModes: ["ask", "auto-review", "full-access"],
      timeline: { sessionRead: true, turnRead: true, liveItems: true },
      modelSelection: {
        selectModelAtCreate: true,
        selectProviderAtCreate: true,
        selectModelAtResume: codexAppServer.supportsProviderReload(),
        selectProviderAtResume: codexAppServer.supportsProviderReload(),
        switchModelWithinProvider: codexAppServer.supportsThreadSettingsUpdate(),
        switchProviderDuringSession: codexAppServer.supportsProviderReload(),
        stableIdentity: true,
        builtinProviders: codexBuiltinProviderRuntime.state().enabled ? ["openai" as const] : [],
      },
      reasoningEffort: {
        // thread/start has accepted model_reasoning_effort before thread/settings/update existed.
        selectAtCreate: true,
        updateDuringSession: codexAppServer.supportsThreadSettingsUpdate(),
      },
      hierarchy: { subagents: true, nextInputSuggestion: true, resourceMentions: true },
      mentions: {
        files: true,
        directories: true,
        skills: true,
        plugins: true,
        apps: true,
        terminal: true,
        aiSessions: true,
        browserTabs: true,
        references: { files: true, directories: true, terminal: true, aiSessions: true, instances: true, browserTabs: true },
      },
      ...(typeof codexAppServer.subscriptionCapabilities === "function"
        ? { subscription: codexAppServer.subscriptionCapabilities() }
        : {}),
    }),
  });
  aiSessionProviders.register({
    agent: "claude",
    controlProvider: claudeControlSock,
    discoveryProvider: claudeControlSock,
    capability: {
      agent: "claude",
      // Claude Story creation is intentionally unavailable. Do not fake it by
      // appending Story context to a user message: if creation is added later,
      // use the CLI's native --append-system-prompt(-file) channel.
      actions: { create: false, send: true, queue: true, steer: false, interrupt: true, archive: true, delete: false, fork: false, rename: false, approvalDecisions: [] },
      permissionModes: [],
      timeline: { sessionRead: false, turnRead: false, liveItems: false },
      modelSelection: {
        selectModelAtCreate: false,
        selectProviderAtCreate: false,
        selectModelAtResume: false,
        selectProviderAtResume: false,
        switchModelWithinProvider: false,
        switchProviderDuringSession: false,
        stableIdentity: true,
      },
      reasoningEffort: { selectAtCreate: false, updateDuringSession: false },
      hierarchy: { subagents: false, nextInputSuggestion: false, resourceMentions: true },
      mentions: {
        files: true,
        directories: true,
        skills: true,
        plugins: false,
        apps: false,
        terminal: true,
        aiSessions: true,
        browserTabs: true,
        references: { files: true, directories: true, terminal: true, aiSessions: true, instances: true, browserTabs: true },
      },
    },
  });
  // Keep the provider registered independently of executable availability so a
  // post-start install becomes visible without restarting the instance. The
  // capability projection filters it against the authoritative app inventory;
  // discovery is gated here because optional apps may stay uninstalled.
  aiSessionProviders.register({
    agent: "opencode",
    controlProvider: openCode,
    discoveryProvider: {
      id: openCode.id,
      refresh: (context) => appRuntime.catalog().some((app) => app.id === "opencode")
        ? openCode.refresh(context)
        : undefined,
    },
    ensureReady: async () => {
      appRuntime.ensureSharedResource("opencode");
      await openCode.ensureReady();
    },
    capability: {
      agent: "opencode",
      actions: { create: true, send: true, queue: true, steer: true, interrupt: true, archive: true, delete: true, fork: true, rename: true, approvalDecisions: ["allow", "deny"] },
      permissionModes: ["ask", "auto-review", "full-access"],
      timeline: { sessionRead: true, turnRead: true, liveItems: true },
      modelSelection: {
        selectModelAtCreate: true,
        selectProviderAtCreate: true,
        selectModelAtResume: false,
        selectProviderAtResume: false,
        switchModelWithinProvider: true,
        switchProviderDuringSession: true,
        stableIdentity: true,
      },
      reasoningEffort: { selectAtCreate: true, updateDuringSession: true },
      hierarchy: { subagents: true, nextInputSuggestion: true, resourceMentions: true },
      mentions: {
        files: true,
        directories: true,
        skills: true,
        plugins: false,
        apps: false,
        terminal: true,
        aiSessions: true,
        browserTabs: true,
        references: { files: true, directories: true, terminal: true, aiSessions: true, instances: true, browserTabs: true },
      },
    },
  });
  for (const { id, acpArgs, loadSession } of managedAcpAgents) {
    for (const session of aiSessions.all()) {
      if (session.agent === id && session.providerSessionId && (session.actions?.send !== false || session.actions?.approval || session.status === "running" || session.status === "waiting")) {
        invalidateAcpSession(aiSessions, session);
      }
    }
    if (!envFlag(`TASK_HANDOFF_ACP_${id.toUpperCase()}_ENABLED`)) continue;
    fs.mkdirSync(path.join(storagePaths.dataDir, "acp-session-config"), { recursive: true, mode: 0o700 });
    const provider = new AcpSessionProvider(id, aiSessions, ({ cwd, modelSelection, providerSessionId }) => {
      const launch = appRuntime.prepareManagedAgentLaunch(id);
      const config = prepareAcpLaunchConfig({
        agent: id,
        catalog: privateModelCatalog,
        instanceCredential: process.env.TASK_HANDOFF_REGISTRATION_TOKEN?.trim(),
        modelSelection,
        dataDir: path.join(storagePaths.dataDir, "acp-session-config"),
        providerSessionId,
        cwd,
      });
      return {
        executable: launch.executable,
        args: [...acpArgs, ...config.args],
        env: { ...launch.env, ...config.env },
        cleanupDir: config.cleanupDir,
        persistSessionHome: config.persistSessionHome,
      };
    }, (delta) => {
      aiSessionMessageDeltas.push(AiSessionMessageDeltaEventSchema.parse({
        instanceId, nodeId: process.env.TASK_HANDOFF_NODE_ID, ...delta, generatedAt: new Date().toISOString(),
      }));
    }, new AiSessionTimelineStore(path.join(storagePaths.dataDir, "ai-session-timeline", id)), loadSession, {
      instructionSnapshotPath: path.join(storagePaths.dataDir, `acp-story-instructions-${id}.json`),
    });
    acpProviders.set(id, provider);
    aiSessionProviders.register({
      agent: id,
      controlProvider: provider,
      resume: (item) => provider.restore(item.providerSessionId, item.cwd, item.modelSelection, item.reasoningEffort),
      capability: () => ({
        agent: id,
        actions: { create: true, send: true, queue: true, steer: false, interrupt: true, archive: false, historyResume: provider.historyResume, delete: false, fork: false, rename: true, approvalDecisions: ["allow", "deny"] },
        permissionModes: acpPermissionModes(id),
        timeline: { sessionRead: true, turnRead: true, liveItems: true },
        modelSelection: {
          selectModelAtCreate: true,
          selectProviderAtCreate: true,
          selectModelAtResume: true,
          selectProviderAtResume: true,
          switchModelWithinProvider: true,
          switchProviderDuringSession: id !== "gemini",
          stableIdentity: true,
        },
        reasoningEffort: id === "gemini"
          ? { selectAtCreate: false, updateDuringSession: false }
          : { selectAtCreate: true, updateDuringSession: true },
        mentions: {
          files: true,
          directories: true,
          skills: false,
          plugins: false,
          apps: false,
          references: { files: true, directories: true },
        },
      }),
    });
  }
  const aiSessionHistoryLifecycle = new AiSessionHistoryLifecycle(aiSessionHistory, (agent) => Boolean(aiSessionProviders.get(agent)));
  const unsubscribeTimelineItems = aiSessionController.subscribeTimelineItems((timelineItem) => {
    const generatedAt = new Date().toISOString();
    if (timelineItem.item.type === "ai-message") aiSessionMessageDeltas.flush({
      instanceId,
      sessionId: timelineItem.sessionId,
      turnId: timelineItem.item.turnId,
      itemId: timelineItem.item.id,
    }, "authoritative-event");
    aiSessionTimelineItemDeltas.flush({
      instanceId,
      sessionId: timelineItem.sessionId,
      turnId: timelineItem.item.turnId,
      itemId: timelineItem.item.id,
    }, "authoritative-event");
    events.publish(AiSessionEventType.TimelineItem, AiSessionTimelineItemEventSchema.parse({
      instanceId,
      nodeId: process.env.TASK_HANDOFF_NODE_ID,
      ...timelineItem,
      generatedAt,
    }));
    if (timelineItem.item.type === "ai-message") {
      triggerManager.handleAiSessionTimelineItem({
        sessionId: timelineItem.sessionId,
        item: timelineItem.item,
        generatedAt,
      });
    }
  });
  app.addHook("onClose", async () => unsubscribeTimelineItems());
  app.addHook("onClose", async () => aiSessionProviders.dispose());
  aiSessionDiscovery.register(new ClaudeAppSessionBindingProvider());
  function appSessionsWithSharedCodexAppServer() {
    const appServer = appRuntime.sharedResourceSessionAi("codex")?.appServer;
    if (!appServer) {
      return appRuntime.listSessions();
    }
    return [
      ...appRuntime.listSessions(),
      {
        id: "__shared_codex_app_server__",
        appId: "codex",
        title: "Codex app-server",
        status: "running",
        createdAt: startedAt,
        ai: { appServer },
      },
    ];
  }
  const aiSessionResume = new AiSessionResumeCoordinator({
    history: aiSessionHistory,
    registry: aiSessions,
    appSessions: appSessionsWithSharedCodexAppServer,
    startApp: (item) => appRuntime.start(item.agent, {
      cwd: item.cwd,
      aiSessionResume: {
        aiSessionId: item.id,
        providerSessionId: item.providerSessionId,
      },
    }),
    resolveStoryAgentTools: resolveTaskHandoffAgentToolsForSession,
    resumeProvider: async (item, storyAgentTools) => {
      return aiSessionProviders.resume(item, storyAgentTools);
    },
  });
  const aiSessionCreate = new AiSessionCreateCoordinator({
    registry: aiSessions,
    controller: aiSessionController,
    getProviderCapability: (agent) => aiSessionProviders.capability(agent),
    operationStorePath: path.join(storagePaths.runtimeDir, "ai-session-create-operations.json"),
    ensureProvider: async (agent) => {
      await aiSessionProviders.ensureReady(agent);
    },
    resolveModelSelection: (agent, requested) => resolveControlledPrivateModelSelection(privateModelCatalog, agent, requested, {
      intent: "target",
      builtin: codexBuiltinSelectionOptions(),
    }),
    resolveStoryAgentTools: resolveTaskHandoffAgentToolsForStory,
    onDiagnostic: (diagnostic) => app.log.warn({ diagnostic }, "AI session create compensation"),
    onTiming: (timing) => app.log.info({ ...timing, traceId: timing.clientRequestId }, "ai-session.create.coordinator"),
  });
  const repositoryAiSessionWorkspace = registerRepositoryRoutes(app, {
    appRuntime,
    aiSessions,
    aiSessionCreate,
    resolveStoryCreateAppendedPrompt,
    managedWorktreesRoot: process.env.TASK_HANDOFF_MANAGED_WORKTREES_ROOT || path.join(storagePaths.dataDir, "managed-worktrees"),
    workspaceRoots: repositoryWorkspaceRootsFromEnv(),
    workspaceMentions,
  });
  const aiSessionFork = new AiSessionForkCoordinator({
    registry: aiSessions,
    controller: aiSessionController,
    operationStorePath: path.join(storagePaths.runtimeDir, "ai-session-fork-operations.json"),
    ensureProvider: async (agent) => {
      await aiSessionProviders.ensureReady(agent);
    },
    prepareManagedWorktree: async (source, clientRequestId) => repositoryAiSessionWorkspace.prepareForkWorktree(source.id, clientRequestId),
    validateManagedWorktree: async (source, worktreeId, cwd) => repositoryAiSessionWorkspace.validateForkWorktree(source.id, worktreeId, cwd),
    removeManagedWorktree: async (source, worktreeId) => repositoryAiSessionWorkspace.removeForkWorktree(source.id, worktreeId),
    resolveStoryAgentTools: (source) => resolveTaskHandoffAgentToolsForStory(source.storyId, source.agent),
    onDiagnostic: (diagnostic) => app.log.warn({ diagnostic }, "AI session Fork compensation"),
  });
  const aiSessionOpenApp = new AiSessionOpenAppCoordinator({
    registry: aiSessions,
    appSessions: appSessionsWithSharedCodexAppServer,
    startApp: (session) => appRuntime.start(session.agent, {
      cwd: session.cwd,
      aiSessionResume: {
        aiSessionId: session.id,
        providerSessionId: session.providerSessionId || "",
      },
    }),
    stopApp: (appSessionId) => { appRuntime.stop(appSessionId); },
  });
  const cleanupBrowserSession = async (sessionId: string) => {
    const leaseRefs = browserControl.leaseRefsForSession(sessionId);
    await Promise.all(leaseRefs.map(async (leaseRef) => {
      try {
        const target = browserControl.leaseCommandTarget(sessionId, leaseRef);
        await Promise.race([
          browserControlRelay.targetDetach({
            leaseRef: target.lease.leaseRef,
            tabRef: target.lease.tabRef,
            sourceRef: target.lease.sourceRef,
            generation: target.lease.generation,
            reason: "session-closed",
          }).catch(() => undefined),
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 3_000);
            timer.unref?.();
          }),
        ]);
      } catch {
        // A disconnected source is already unable to serve this lease.
      }
    }));
    browserControl.cleanupSession(sessionId);
    internalTriggers.cancel(sessionId);
    thctlInstanceConnections.cleanupSession(sessionId);
    retainCodexTimelineHistory();
  };
  aiSessionClose = new AiSessionCloseCoordinator({
    registry: aiSessions,
    controller: aiSessionController,
    history: aiSessionHistory,
    stopApp: (appSessionId) => { appRuntime.stop(appSessionId); },
    releaseSessionResources: (sessionId) => aiSessionConversationAttachments.releaseSession(sessionId),
    onSessionClosed: cleanupBrowserSession,
    onDiagnostic: (diagnostic) => app.log.warn({ diagnostic }, "AI session close rollback"),
  });
  const aiSessionSideChat = new AiSessionSideChatCoordinator({
    registry: aiSessions,
    controller: aiSessionController,
    closeSideChat: (aiSessionId) => aiSessionClose!.close(aiSessionId),
    ensureProvider: async (agent) => {
      await aiSessionProviders.ensureReady(agent);
    },
    resolveStoryAgentTools: resolveTaskHandoffAgentToolsForSession,
    onDiagnostic: (diagnostic) => app.log.warn({ diagnostic }, "AI session side-chat compensation"),
  });
  const sessionTitles = new SessionTitleCoordinator({
    registry: aiSessions,
    controller: aiSessionController,
    appRuntime,
    intents: new SessionRenameIntentStore(storagePaths.dataDir, (warning) => {
      app.log.warn({ warning }, "AI session rename intent was sanitized");
    }),
    isAppDerivedTitle: (session) => session.agent === "claude" && Boolean(session.appSessionId),
    isIndependentTitle: (session) => session.agent === "codex",
    onDiagnostic: (diagnostic) => app.log.warn({ diagnostic }, "AI session title convergence diagnostic"),
  });
  let serviceClosing = false;
  const refreshAiSessions = async () => {
    if (serviceClosing) return;
    await aiSessions.batchChanges(async () => {
      const appSessions = appSessionsWithSharedCodexAppServer();
      const activeAppIds = new Set(appSessions.filter((session) => !session.status || session.status === "running").map((session) => session.id));
      const lostBindings = aiSessions.all().flatMap((session) => {
        const appSessionId = session.appSessionId;
        return appSessionId && !activeAppIds.has(appSessionId) ? [{ session, appSessionId }] : [];
      });
      await Promise.all(lostBindings.map(async ({ session, appSessionId }) => {
        if (serviceClosing) return;
        try { await aiSessionClose.closeForAppSession(appSessionId); } catch (error: unknown) {
          app.log.warn({ err: error, aiSessionId: session.id, appSessionId }, "failed to close AI session after App exit");
        }
      }));
      await aiSessionDiscovery.refresh({
        registry: aiSessions,
        appSessions,
      });
      aiSessions.reconcileAppSessionBindings(appSessions);
      aiSessionHistoryLifecycle.activate(aiSessions.all(), appSessions);
      retainCodexTimelineHistory();
    });
  };
  const aiSessionRefreshScheduler = new AiSessionRefreshScheduler(
    refreshAiSessions,
    (reason) => publishAiSessionSnapshot(reason),
  );
  const refreshAndPublishAiSessions = (reason: AiSessionEventReason = "discovery-scan") => (
    aiSessionRefreshScheduler.request(reason)
  );
  const createAiSessionMeta = (reason: AiSessionEventReason) => ({
    streamId: aiSessionStreamId,
    instanceId,
    nodeId: process.env.TASK_HANDOFF_NODE_ID,
    revision: aiSessionSnapshotRevision,
    previousRevision: aiSessionSnapshotRevision > 0 ? aiSessionSnapshotRevision - 1 : undefined,
    traceId: `ais_evt_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 10)}`,
    generatedAt: new Date().toISOString(),
    reason,
  });
  const createAiSessionSnapshotEvent = (snapshot: AiSessionsSnapshot, reason: AiSessionEventReason): AiSessionSnapshotEvent => ({
    meta: createAiSessionMeta(reason),
    snapshot,
  });
  const createAiSessionPatchEvent = (
    changes: { upserted: AiSessionsSnapshot["sessions"]; removed: string[] },
    reason: AiSessionEventReason,
  ): AiSessionPatchEvent => ({
    meta: createAiSessionMeta(reason),
    upserted: changes.upserted,
    removed: changes.removed,
  });
  const pruneAiSessionEventHistory = () => {
    const cutoff = Date.now() - AI_SESSION_DELTA_RETENTION_MS;
    while (aiSessionEventHistory.length && aiSessionEventHistory[0].createdAtMs < cutoff) {
      aiSessionEventHistory.shift();
    }
  };
  const rememberAiSessionEvent = (event: AiSessionRuntimeEvent, snapshot: AiSessionsSnapshot) => {
    aiSessionEventHistory.push({ ...event, snapshot, createdAtMs: Date.now() });
    pruneAiSessionEventHistory();
  };
  const publishAiSessionEvent = (event: AiSessionRuntimeEvent, snapshot: AiSessionsSnapshot, reason: AiSessionEventReason) => {
    rememberAiSessionEvent(event, snapshot);
    events.publish(event.type, event.payload, undefined, { authoritySnapshot: snapshot });
    const changedSessionIds = event.type === AiSessionEventType.Patch
      ? [...event.payload.upserted.map((session) => session.id), ...event.payload.removed]
      : snapshot.sessions.map((session) => session.id);
    app.log.info({
      traceId: event.payload.meta.traceId,
      instanceId: event.payload.meta.instanceId,
      streamId: event.payload.meta.streamId,
      revision: event.payload.meta.revision,
      reason,
      eventType: event.type,
      sessionCount: snapshot.sessions.length,
      runningCount: snapshot.runningCount,
      waitingCount: snapshot.waitingCount,
      changedSessionIds,
      eventBytes: Buffer.byteLength(JSON.stringify(event.payload), "utf8"),
      snapshotBytes: Buffer.byteLength(JSON.stringify(snapshot), "utf8"),
    }, "ai-session.event.published");
  };
  const publishAiSessionSnapshot = (reason: AiSessionEventReason = "provider-event") => {
    aiSessionMessageDeltas.flushAll("authoritative-event");
    aiSessionMessageDeltas.pruneMessages((id, message) => isActiveMessage(id, message, true));
    const snapshot = withoutAgentRunMemberSessions(aiSessions.boundSnapshot(appSessionsWithSharedCodexAppServer()), agentRunMembers);
    const change = projectAiSessionAuthorityChange(lastAiSessionSnapshot, snapshot);
    if (change.kind !== "unchanged") {
      aiSessionSnapshotRevision += 1;
      const event: AiSessionRuntimeEvent = change.kind === "snapshot"
        ? { type: AiSessionEventType.Snapshot, payload: createAiSessionSnapshotEvent(snapshot, reason) }
        : { type: AiSessionEventType.Patch, payload: createAiSessionPatchEvent(change, reason) };
      publishAiSessionEvent(event, snapshot, reason);
      lastAiSessionSnapshot = snapshot;
      if (reason === "discovery-scan") {
        streamDiagnostics.aiDiscoveryCorrections += 1;
        app.log.info({ instanceId, streamId: aiSessionStreamId, revision: aiSessionSnapshotRevision, correctionCount: streamDiagnostics.aiDiscoveryCorrections }, "ai-session.discovery.corrected");
      }
    } else if (reason === "discovery-scan") {
      streamDiagnostics.aiDiscoveryUnchanged += 1;
      app.log.info({ instanceId, streamId: aiSessionStreamId, revision: aiSessionSnapshotRevision, unchangedCount: streamDiagnostics.aiDiscoveryUnchanged }, "ai-session.discovery.unchanged");
    }
    const removedSessionIds = [...pendingRemovedAiSessionIds];
    triggerManager.handleAiSessions(aiSessions.authoritySnapshot(), removedSessionIds);
    internalTriggers.changed();
    for (const sessionId of removedSessionIds) pendingRemovedAiSessionIds.delete(sessionId);
  };
  const createAppSessionSnapshotEvent = (snapshot: ReturnType<typeof appSessionsSnapshotFromRecords>, reason: AppSessionEventReason): AppSessionSnapshotEvent => ({
    meta: {
      streamId: appSessionStreamId,
      instanceId,
      nodeId: process.env.TASK_HANDOFF_NODE_ID,
      revision: appSessionSnapshotRevision,
      previousRevision: appSessionSnapshotRevision > 0 ? appSessionSnapshotRevision - 1 : undefined,
      traceId: `aps_evt_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 10)}`,
      generatedAt: new Date().toISOString(),
      reason,
    },
    snapshot,
  });
  const pruneAppSessionEventHistory = () => {
    const cutoff = Date.now() - APP_SESSION_DELTA_RETENTION_MS;
    while (appSessionEventHistory.length && appSessionEventHistory[0].createdAtMs < cutoff) {
      appSessionEventHistory.shift();
    }
  };
  const createAppSessionMeta = (reason: AppSessionEventReason) => ({
    streamId: appSessionStreamId,
    instanceId,
    nodeId: process.env.TASK_HANDOFF_NODE_ID,
    revision: appSessionSnapshotRevision,
    previousRevision: appSessionSnapshotRevision > 0 ? appSessionSnapshotRevision - 1 : undefined,
    traceId: `aps_evt_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 10)}`,
    generatedAt: new Date().toISOString(),
    reason,
  });
  const createAppSessionPatchEvent = (session: AppSessionsSnapshot["sessions"][number], reason: AppSessionEventReason): AppSessionPatchEvent => ({
    meta: createAppSessionMeta(reason),
    session,
  });
  const createAppSessionRemovedEvent = (sessionId: string, tombstone: AppSessionsSnapshot["sessions"][number] | undefined, reason: AppSessionEventReason): AppSessionRemovedEvent => ({
    meta: createAppSessionMeta(reason),
    sessionId,
    tombstone,
    expiresAt: new Date(Date.now() + APP_SESSION_DELTA_RETENTION_MS).toISOString(),
  });
  const rememberAppSessionEvent = (event: AppSessionRuntimeEvent) => {
    appSessionEventHistory.push({ ...event, createdAtMs: Date.now() });
    pruneAppSessionEventHistory();
  };
  const publishAppSessionEvent = (event: AppSessionRuntimeEvent, snapshot: AppSessionsSnapshot, reason: AppSessionEventReason) => {
    rememberAppSessionEvent(event);
    events.publish(event.type, event.payload);
    app.log.info({
      traceId: event.payload.meta.traceId,
      instanceId: event.payload.meta.instanceId,
      streamId: event.payload.meta.streamId,
      revision: event.payload.meta.revision,
      reason,
      eventType: event.type,
      sessionCount: snapshot.sessions.length,
      runningCount: snapshot.runningCount,
      problemCount: snapshot.problemCount,
    }, "app-session.event.published");
  };
  const publishAppSessionSnapshot = (reason: AppSessionEventReason) => {
    const snapshot = activeAppSessionsSnapshotFromRecords(appRuntime.listSessions() as unknown as Array<Record<string, unknown>>);
    const fingerprint = JSON.stringify(snapshot.sessions);
    if (fingerprint === appSessionsFingerprint) {
      streamDiagnostics.appUnchanged += 1;
      app.log.info({
        instanceId,
        streamId: appSessionStreamId,
        revision: appSessionSnapshotRevision,
        reason,
        sessionCount: snapshot.sessions.length,
        unchangedCount: streamDiagnostics.appUnchanged,
      }, "app-session.snapshot.skipped-unchanged");
      return;
    }
    appSessionsFingerprint = fingerprint;
    const changes = appSessionSnapshotChanges(lastAppSessionSnapshot, snapshot);
    if (appSessionSnapshotRevision === 0 || changes.length !== 1) {
      appSessionSnapshotRevision += 1;
      const payload = createAppSessionSnapshotEvent(snapshot, reason);
      publishAppSessionEvent({ type: AppSessionEventType.Snapshot, payload }, snapshot, reason);
    } else {
      appSessionSnapshotRevision += 1;
      const change = changes[0];
      const event: AppSessionRuntimeEvent = change.type === "removed"
        ? { type: AppSessionEventType.Removed, payload: createAppSessionRemovedEvent(change.sessionId, change.tombstone, reason) }
        : { type: AppSessionEventType.Patch, payload: createAppSessionPatchEvent(change.session, reason) };
      publishAppSessionEvent(event, snapshot, reason);
    }
    lastAppSessionSnapshot = snapshot;
  };
  const appSessionDeltaSince = (streamId: string, sinceRevision: number) => {
    pruneAppSessionEventHistory();
    const latestRevision = appSessionSnapshotRevision;
    const earliestRetainedRevision = appSessionEventHistory[0]?.payload.meta.revision ?? latestRevision + 1;
    if (streamId !== appSessionStreamId || sinceRevision > latestRevision) {
      return AppSessionDeltaResponseSchema.parse({
        streamId: appSessionStreamId,
        instanceId,
        sinceRevision,
        latestRevision,
        earliestRetainedRevision,
        syncRequired: true,
        events: [],
      });
    }
    if (sinceRevision === latestRevision) {
      return AppSessionDeltaResponseSchema.parse({
        streamId: appSessionStreamId,
        instanceId,
        sinceRevision,
        latestRevision,
        earliestRetainedRevision,
        syncRequired: false,
        events: [],
      });
    }
    const eventsAfterRevision = appSessionEventHistory.filter((event) => event.payload.meta.revision > sinceRevision);
    const firstRevision = eventsAfterRevision[0]?.payload.meta.revision;
    const syncRequired = !eventsAfterRevision.length || firstRevision !== sinceRevision + 1;
    return AppSessionDeltaResponseSchema.parse({
      streamId: appSessionStreamId,
      instanceId,
      sinceRevision,
      latestRevision,
      earliestRetainedRevision,
      syncRequired,
      events: syncRequired ? [] : eventsAfterRevision.map((event) => ({ type: event.type, payload: event.payload })),
    });
  };
  const aiSessionDeltaSince = (
    streamId: string,
    sinceRevision: number,
    consumer: ReturnType<typeof aiSessionConsumerHierarchy>,
  ) => {
    pruneAiSessionEventHistory();
    const latestRevision = aiSessionSnapshotRevision;
    const earliestRetainedRevision = aiSessionEventHistory[0]?.payload.meta.revision ?? latestRevision + 1;
    if (streamId !== aiSessionStreamId || sinceRevision > latestRevision) {
      return AiSessionDeltaResponseSchema.parse({
        streamId: aiSessionStreamId,
        instanceId,
        sinceRevision,
        latestRevision,
        earliestRetainedRevision,
        syncRequired: true,
        events: [],
      });
    }
    if (sinceRevision === latestRevision) {
      return AiSessionDeltaResponseSchema.parse({
        streamId: aiSessionStreamId,
        instanceId,
        sinceRevision,
        latestRevision,
        earliestRetainedRevision,
        syncRequired: false,
        events: [],
      });
    }
    const eventsAfterRevision = aiSessionEventHistory.filter((event) => event.payload.meta.revision > sinceRevision);
    const firstRevision = eventsAfterRevision[0]?.payload.meta.revision;
    const syncRequired = !eventsAfterRevision.length || firstRevision !== sinceRevision + 1;
    return AiSessionDeltaResponseSchema.parse({
      streamId: aiSessionStreamId,
      instanceId,
      sinceRevision,
      latestRevision,
      earliestRetainedRevision,
      syncRequired,
      events: syncRequired ? [] : eventsAfterRevision.map((event) => projectAiSessionStreamEventForConsumer(
        { type: event.type, payload: event.payload } as AiSessionStreamEvent,
        consumer,
        { authoritySnapshot: event.snapshot },
      )),
    });
  };
  const drainAiSessionQueue = async (sessionId: string) => {
    try {
      await aiSessionController.drainQueuedMessages(sessionId);
    } catch (error) {
      app.log.warn({ err: error, sessionId }, "failed to drain AI session message queue");
    } finally {
      publishAiSessionSnapshot("control-action");
      void triggerManager.dispatchPendingForSession(sessionId).catch((error) => {
        app.log.warn({ err: error, sessionId }, "failed to dispatch pending session triggers after queue drain");
      });
    }
  };
  let scheduledAiSessionPublish: ReturnType<typeof setTimeout> | undefined;
  const scheduleAiSessionPublish = () => {
    if (scheduledAiSessionPublish) {
      return;
    }
    scheduledAiSessionPublish = setTimeout(() => {
      scheduledAiSessionPublish = undefined;
      publishAiSessionSnapshot();
    }, Number(process.env.TASK_HANDOFF_AI_SESSION_PUBLISH_DEBOUNCE_MS) || 50);
  };
  const stopAttachmentContentListener = aiSessionConversationAttachments.onContentChange(scheduleAiSessionPublish);
  const stopAiSessionChangeListener = aiSessions.onChange((changeReason, detail) => {
    if (changeReason === "delete") retainCodexTimelineHistory();
    for (const sessionId of detail?.removedSessionIds ?? []) pendingRemovedAiSessionIds.add(sessionId);
    scheduleAiSessionPublish();
    const sessions = aiSessions.list();
    aiSessionNextInputSuggestions?.retainSessions(new Set(sessions.map((session) => session.id)));
    for (const session of sessions) {
      aiSessionNextInputSuggestions?.reconcileSession(session.id);
      void sessionTitles.observeProviderTitle(session.id);
    }
    for (const session of aiSessions.all()) {
      const previousStatus = aiSessionLifecycleById.get(session.id);
      aiSessionLifecycleById.set(session.id, session.status);
      if (previousStatus && previousStatus !== "idle" && session.status === "idle" && session.queue.pendingCount > 0) {
        void drainAiSessionQueue(session.id);
      }
    }
  });
  app.addHook("onReady", async () => {
    triggerManager.start();
    if (envFlag("TASK_HANDOFF_CODEX_APP_SERVER", false)) {
      try {
        appRuntime.ensureSharedResource("codex");
      } catch (error) {
        app.log.warn({ err: error }, "failed to start shared Codex app-server");
      }
    }
  });
  app.addHook("onReady", async () => {
    // Persisted transcript and process discovery can be expensive. It must not
    // delay the process identity endpoint used to commit Local Runtime startup.
    startupAiSessionTask = setImmediate(() => {
      startupAiSessionTask = undefined;
      if (serviceClosing) return;
      void refreshAndPublishAiSessions("startup")
        .then(() => sessionTitles.recover())
        .catch((error) => {
          app.log.warn({ err: error }, "initial AI session discovery or title recovery failed");
        });
    });
    aiSessionTimer = setInterval(() => {
      void refreshAndPublishAiSessions().catch((error) => {
        app.log.warn({ err: error }, "periodic AI session discovery failed");
      });
    }, Number(process.env.TASK_HANDOFF_AI_SESSION_SCAN_INTERVAL_MS) || 30_000);
  });
  app.addHook("onClose", async () => {
    await gitCredentialBroker.close();
    stopAiSessionChangeListener();
    stopAttachmentContentListener();
    if (startupAiSessionTask) {
      clearImmediate(startupAiSessionTask);
      startupAiSessionTask = undefined;
    }
    if (scheduledAiSessionPublish) {
      clearTimeout(scheduledAiSessionPublish);
      scheduledAiSessionPublish = undefined;
    }
    if (aiSessionTimer) {
      clearInterval(aiSessionTimer);
      aiSessionTimer = undefined;
    }
    codexAppServer.stop();
    claudeControlSock.stop();
    openCode.close();
    await Promise.all([...acpProviders.values()].map((provider) => provider.close()));
  });
  app.addHook("preClose", async () => {
    // Provider sessions are durable user state, not process-owned resources.
    // Preserve the registry for discovery/recovery after restart; explicit App
    // exits and Close AI Session remain responsible for provider archival.
    serviceClosing = true;
    internalTriggers.clear();
    triggerExecutor.beginDrain();
    triggerManager.stop();
    await triggerExecutor.waitForScriptsToStop();
    appRuntime.beginDrain();
    codexAppServer.stop();
    openCode.close();
    await Promise.all([...acpProviders.values()].map((provider) => provider.close()));
    aiSessionMessageDeltas.close("service-close");
    aiSessionTimelineItemDeltas.close("service-close");
  });
  const publishAppSessionRuntimeChange = (reason: AppSessionEventReason, session: Record<string, unknown>) => {
    publishAppSessionSnapshot(reason);
    if (typeof session.id === "string") void sessionTitles.observeAppSessionTitle(session.id);
    const aiReason: AiSessionEventReason = reason === "app-session-recovered" ? "discovery-scan" : reason;
    void refreshAndPublishAiSessions(aiReason).catch((error) => {
      app.log.warn({ err: error, reason, sessionId: session.id }, "failed to refresh AI sessions after app session event");
    });
  };
  appRuntime.on("created", (session) => publishAppSessionRuntimeChange("app-session-created", session));
  appRuntime.on("updated", (session) => publishAppSessionRuntimeChange("app-session-updated", session));
  appRuntime.on("deleted", (session) => publishAppSessionRuntimeChange("app-session-deleted", session));
  app.addHook("onClose", async () => {
    await appRuntime.stopAll();
  });

  const noVncRoot = resolveNoVncRoot();
  if (noVncRoot) {
    await app.register(fastifyStatic, {
      root: noVncRoot,
      prefix: "/api/novnc/",
      decorateReply: false,
    });
  } else {
    app.get("/api/novnc/*", async (_request, reply) =>
      reply.code(404).send({
        error: {
          code: "NOVNC_NOT_FOUND",
          message: "noVNC static files were not found. Install noVNC or set TASK_HANDOFF_NOVNC_ROOT to a directory containing vnc.html.",
        },
      }),
    );
  }

  const staticDir = path.resolve(options.staticDir || process.env.TASK_HANDOFF_WEB_STATIC_DIR || defaultStaticDir());
  if (fs.existsSync(staticDir)) {
    await app.register(fastifyStatic, {
      root: staticDir,
      prefix: "/",
    });
  }

  app.get("/api/health", publicApiRoute, async () => ({
    data: {
      ok: true,
      version: packageVersion(),
      startedAt,
    },
  }));

  const nodeAgentProcessRoute = nodeAgentApiRoute({
    code: "MANAGED_INSTANCE_CONTROL_FORBIDDEN",
    message: "Instance registration token is required.",
    requireControlled: true,
  });
  const thMiniAppWorkspaceRoots = repositoryWorkspaceRootsFromEnv().length
    ? repositoryWorkspaceRootsFromEnv()
    : [process.env.TASK_HANDOFF_WORKSPACE || process.cwd()];
  if (thMiniAppsEnabled && thMiniAppRuntime) {
    thMiniAppBridge = new ThMiniAppBridgeController({
      instanceId,
      store: thMiniAppPackageStore,
      runtime: thMiniAppRuntime,
      workspaceRoot: thMiniAppWorkspaceRoots[0],
      dataRoot: path.join(thMiniAppRoot, "data"),
      storage: new FileThMiniAppStorage(path.join(thMiniAppRoot, "storage")),
      aiSessions,
      aiSessionCreate,
      aiSessionTimeline: aiSessionController,
    });
  }
  registerThMiniAppRoutes(app, thMiniAppPackageStore, {
    enabled: thMiniAppsEnabled,
    ...(thMiniAppBridge ? { bridge: thMiniAppBridge } : {}),
  });
  app.addHook("onClose", async () => {
    await thMiniAppRuntime?.dispose();
  });
  app.get("/api/internal/node-agent/process-identity", nodeAgentProcessRoute, async () => ({
    data: {
      instanceId,
      pid: process.pid,
      processNonce: process.env.TASK_HANDOFF_LOCAL_PROCESS_NONCE || "",
      startIdentity: processStartIdentity(process.pid),
    },
  }));

  // Node Agent retention coordinator consumes this private projection so the
  // public session summary does not need a compatibility-breaking field.
  const idleRetentionCandidates = () => aiSessionRetentionCandidates(deriveAiSessionForest(
    aiSessions.boundSessions(appSessionsWithSharedCodexAppServer()),
  ));
  const storyIdleRetentionCandidates = () => idleRetentionCandidates().filter((candidate) =>
    Boolean(candidate.root.storyId)
    && !candidate.sessionIds.some((sessionId) => triggers.hasActiveSessionTriggers(sessionId)));
  app.get("/api/internal/node-agent/ai-sessions/idle-retention", nodeAgentProcessRoute, async () => ({
    data: storyIdleRetentionCandidates().flatMap((candidate) => candidate.root.storyId ? [{
      sessionId: candidate.root.id,
      storyId: candidate.root.storyId,
      status: "idle" as const,
      updatedAt: candidate.lastActiveAt,
    }] : []),
  }));

  app.get("/api/internal/node-agent/ai-sessions/instance-idle-retention", nodeAgentProcessRoute, async () => ({
    data: idleRetentionCandidates().map((candidate) => ({
      sessionId: candidate.root.id,
      status: "idle" as const,
      updatedAt: candidate.lastActiveAt,
    })),
  }));

  app.post<{ Body: unknown }>("/api/internal/node-agent/story-agent-tools/invalidate", nodeAgentProcessRoute, async (request) => ({
    data: { invalidated: nodeAgentClient.invalidateStoryAgentTools(request.body) },
  }));

  app.post<{ Params: { id: string }; Body: unknown }>("/api/internal/node-agent/ai-sessions/:id/close", nodeAgentProcessRoute, async (request, reply) => {
    try {
      AiSessionCloseInputSchema.parse(request.body || {});
      const session = aiSessions.get(request.params.id);
      if (session) {
        const forest = deriveAiSessionForest(aiSessions.all());
        const root = aiSessionRootNode(forest, session.id);
        const subtree = root ? aiSessionSubtreePostorder(forest, root.session.id) : [];
        if (subtree.some((node) => triggers.hasActiveSessionTriggers(node.session.id))) {
          return reply.code(204).send();
        }
      }
      const closed = await aiSessionClose.closeIfIdle(request.params.id);
      if (!closed) return reply.code(204).send();
      const result = AiSessionCloseResultSchema.parse(closed);
      publishAiSessionSnapshot("control-action");
      return { data: result };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/internal/node-agent/ai-sessions/:id/close-for-story-deletion", nodeAgentProcessRoute, async (request, reply) => {
    try {
      const body = AiSessionCloseInputSchema.extend({ storyId: StoryIdSchema }).parse(request.body || {});
      const session = aiSessions.get(request.params.id);
      if (session && session.storyId !== body.storyId) {
        throw Object.assign(new Error("AI Session no longer belongs to the Story being deleted."), {
          code: "AI_SESSION_STORY_MISMATCH",
          statusCode: 409,
        });
      }
      const result = AiSessionCloseResultSchema.parse(await aiSessionClose.close(request.params.id));
      publishAiSessionSnapshot("control-action");
      return { data: result };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/internal/node-agent/ai-sessions/:id/messages", nodeAgentProcessRoute, async (request, reply) => {
    try {
      const body = AiSessionMessageInputSchema.parse(request.body || {});
      const result = AiSessionActionResultSchema.parse(await aiSessionController.sendMessage(request.params.id, {
        ...body,
        senderControlPlaneId: aiSessionSenderControlPlaneId(request.headers),
      }));
      publishAiSessionSnapshot("control-action");
      return { data: projectAiSessionActionResponse(result) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Body: unknown }>("/api/internal/node-agent/story-automation/ai-sessions", nodeAgentProcessRoute, async (request, reply) => {
    try {
      const { reuseSession, ...body } = await applyAssistantStorySessionPolicy(StoryAutomationInstanceCreateInputSchema.parse(request.body || {}));
      const senderControlPlaneId = aiSessionSenderControlPlaneId(request.headers);
      const existing = reuseSession && aiSessions.get(reuseSession.id);
      if (existing && existing.storyId === body.storyId && existing.agent === body.agent && isAiSessionRootSession(existing)) {
        await aiSessionController.sendMessage(existing.id, {
          message: body.message,
          clientRequestId: body.clientRequestId,
          mode: reuseSession.whenBusy === "skip" ? "immediate" : "auto",
          senderControlPlaneId,
        });
        publishAiSessionSnapshot("control-action");
        return { data: StoryAutomationInstanceCreateResultSchema.parse({ disposition: "reused", aiSessionId: existing.id }) };
      }
      let result: AiSessionCreateResult;
      if (body.gitSelection || body.workspaceSelection) {
        result = await repositoryAiSessionWorkspace.createAiSessionWorkspace({ ...body, attachments: [], references: [] }, senderControlPlaneId);
      } else {
        const appendedPrompt = await resolveStoryCreateAppendedPrompt(body.storyId);
        result = await aiSessionCreate.create({
          ...body,
          ...(appendedPrompt ? { appendedPrompt } : {}),
          cwd: body.cwd.path,
          attachments: [],
          references: [],
          senderControlPlaneId,
          idempotencyFingerprint: aiSessionCreateRequestFingerprint(body),
        });
      }
      publishAiSessionSnapshot("control-action");
      return { data: StoryAutomationInstanceCreateResultSchema.parse({ disposition: result.disposition, aiSessionId: result.aiSessionId }) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Body: unknown }>("/api/internal/node-agent/agent-runs/members", nodeAgentProcessRoute, async (request, reply) => {
    try {
      const body = AgentRunMemberInstanceCreateInputSchema.parse(request.body || {});
      if (body.providerId !== "codex") {
        throw Object.assign(new Error("This controlled instance has not proven Agent Run thread isolation for the requested provider."), {
          code: "AGENT_RUN_PROVIDER_UNSUPPORTED",
          statusCode: 409,
        });
      }
      const result = await aiSessionCreate.create({
        agent: body.providerId,
        cwd: body.cwd.path,
        runtimeWorkspaceRoots: [body.writableRoots.workspace.path, body.writableRoots.shared.path],
        message: body.prompt,
        appendedPrompt: body.appendedPrompt,
        permissionMode: body.permissionMode,
        clientRequestId: body.clientRequestId,
        modelSelection: body.modelSelection,
        reasoningEffort: body.reasoningEffort,
        agentTools: body.enabledTools,
        attachments: [],
        references: [],
      });
      const binding = agentRunMembers.bind({
        runId: body.runId,
        memberId: body.memberId,
        aiSessionId: result.aiSessionId,
        providerSessionId: result.providerSessionId,
      });
      if (binding.closedAt) {
        throw Object.assign(new Error("The Agent Run member session was already permanently closed."), {
          code: "AGENT_RUN_MEMBER_SESSION_CLOSED",
          statusCode: 409,
        });
      }
      publishAiSessionSnapshot("control-action");
      return { data: AgentRunMemberInstanceCreateResultSchema.parse({
        disposition: result.disposition,
        aiSessionId: result.aiSessionId,
        providerSessionId: result.providerSessionId,
      }) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.get("/api/internal/node-agent/agent-runs/probe-state", nodeAgentProcessRoute, async () => ({
    data: AgentRunInstanceProbeStateSchema.parse({
      ordinaryAiSessionIds: withoutAgentRunMemberSessions(
        aiSessions.boundSnapshot(appSessionsWithSharedCodexAppServer()),
        agentRunMembers,
      ).sessions.map((session) => session.id).sort(),
    }),
  }));

  app.get<{ Params: { runId: string; memberId: string } }>(
    "/api/internal/node-agent/agent-runs/:runId/members/:memberId",
    nodeAgentProcessRoute,
    async (request, reply) => {
      const binding = agentRunMembers.get(request.params.runId, request.params.memberId);
      if (!binding) return reply.code(404).send({ error: { code: "AGENT_RUN_MEMBER_SESSION_NOT_FOUND", message: "Agent Run member session was not found." } });
      const session = aiSessions.get(binding.aiSessionId);
      if (!session) return reply.code(409).send({ error: { code: "AGENT_RUN_MEMBER_SESSION_CLOSED", message: "Agent Run member session is already closed." } });
      return { data: projectAgentRunMemberStatus(binding, session) };
    },
  );

  app.post<{ Params: { runId: string; memberId: string } }>(
    "/api/internal/node-agent/agent-runs/:runId/members/:memberId/close",
    nodeAgentProcessRoute,
    async (request, reply) => {
      try {
        const binding = agentRunMembers.get(request.params.runId, request.params.memberId);
        if (!binding) return reply.code(404).send({ error: { code: "AGENT_RUN_MEMBER_SESSION_NOT_FOUND", message: "Agent Run member session was not found." } });
        if (!binding.closedAt) {
          await aiSessionClose!.close(binding.aiSessionId);
          agentRunMembers.close(binding.runId, binding.memberId);
        }
        publishAiSessionSnapshot("control-action");
        return { data: AgentRunMemberInstanceCloseResultSchema.parse({
          runId: binding.runId,
          memberId: binding.memberId,
          aiSessionId: binding.aiSessionId,
          closed: true,
        }) };
      } catch (error: unknown) {
        return sendAiSessionControlError(reply, error);
      }
    },
  );

  app.get<{ Params: { id: string } }>("/api/internal/node-agent/story-ai-sessions/:id", nodeAgentProcessRoute, async (request, reply) => {
    const session = aiSessions.conversation(request.params.id);
    if (!session) return reply.code(404).send({ error: { code: "AI_SESSION_NOT_FOUND", message: "AI session not found." } });
    const turns = aiSessionConversationTurns(session);
    return { data: StoryAgentAiSessionInstanceReadResultSchema.parse({
      detail: {
        id: session.id,
        appBindingKeys: session.appBindingKeys,
        cwd: session.cwd,
        error: session.error,
        providerMeta: session.providerMeta,
        modelSelection: session.modelSelection,
        reasoningEffort: session.reasoningEffort,
        queue: projectAiSessionQueueMentions(session.queue),
        subAgents: session.subAgents,
      },
      turnIndex: {
        sessionId: session.id,
        revision: aiSessionTurnsRevision(session),
        turns: turns.map((turn) => ({
          id: turn.id,
          providerTurnId: turn.providerTurnId,
          status: turn.status,
          phase: turn.phase,
          revision: turn.revision,
          startedAt: turn.startedAt,
          updatedAt: turn.updatedAt,
          completedAt: turn.completedAt,
          bodyRevision: aiSessionTurnBodyRevision(turn),
        })),
      },
    }) };
  });

  app.post<{ Body: unknown }>("/api/internal/node-agent/story-ai-sessions/closed-summaries", nodeAgentProcessRoute, async (request) => {
    const input = StoryContextClosedSessionRequestSchema.parse(request.body || {});
    const excluded = new Set(input.excludeSessionIds);
    const eligible = aiSessionHistory.list()
      .filter((item) => item.storyId === input.storyId)
      .filter((item) => item.lineage?.kind !== "subagent")
      .filter((item) => !excluded.has(item.id))
      .filter((item) => !agentRunMembers.getBySession(item.id))
      .sort((left, right) => right.lastActiveAt.localeCompare(left.lastActiveAt) || left.id.localeCompare(right.id));
    const limited = eligible.slice(0, Math.min(input.limit, STORY_CONTEXT_SESSION_CANDIDATE_LIMIT));
    return { data: StoryContextClosedSessionResultSchema.parse({
      protocolVersion: STORY_CONTEXT_CLOSED_SESSIONS_PROTOCOL_VERSION,
      storyId: input.storyId,
      sessions: limited.map((item) => ({
        instanceId,
        sessionId: item.id,
        ...(boundedStoryContextText(item.title, STORY_CONTEXT_SESSION_TITLE_MAX_LENGTH)
          ? { title: boundedStoryContextText(item.title, STORY_CONTEXT_SESSION_TITLE_MAX_LENGTH) }
          : {}),
        agent: item.agent,
        status: "closed",
        ...(boundedStoryContextText(item.userPrompt, STORY_CONTEXT_SESSION_USER_PROMPT_MAX_LENGTH)
          ? { userPrompt: boundedStoryContextText(item.userPrompt, STORY_CONTEXT_SESSION_USER_PROMPT_MAX_LENGTH) }
          : {}),
        ...(boundedStoryContextText(item.lastMessage, STORY_CONTEXT_SESSION_LAST_RESPONSE_MAX_LENGTH)
          ? { lastResponse: boundedStoryContextText(item.lastMessage, STORY_CONTEXT_SESSION_LAST_RESPONSE_MAX_LENGTH) }
          : {}),
        lastActivityAt: item.lastActiveAt,
      })),
      omittedCount: Math.max(0, eligible.length - limited.length),
      diagnostics: [],
    }) };
  });

  app.get<{ Params: { id: string; turnId: string } }>("/api/internal/node-agent/story-ai-sessions/:id/turns/:turnId", nodeAgentProcessRoute, async (request, reply) => {
    const session = aiSessions.conversation(request.params.id);
    if (!session) return reply.code(404).send({ error: { code: "AI_SESSION_NOT_FOUND", message: "AI session not found." } });
    const turn = (session.turns || []).find((candidate) => candidate.id === request.params.turnId || candidate.providerTurnId === request.params.turnId);
    if (!turn) return reply.code(404).send({ error: { code: "AI_SESSION_TURN_NOT_FOUND", message: "AI session Turn not found." } });
    return { data: StoryAgentAiSessionInstanceTurnResultSchema.parse({
      body: { sessionId: session.id, revision: aiSessionTurnBodyRevision(turn), turn: projectAiSessionTurnMentions(turn, false) },
      timeline: await aiSessionController.turnTimeline(session.id, turn.id),
    }) };
  });

  app.post("/api/internal/node-agent/drain", nodeAgentProcessRoute, async () => {
    internalTriggers.clear();
    await instanceShellRuntime.shutdown(1001, "Controlled instance is draining.");
    appRuntime.beginDrain();
    await desktopService.close();
    triggerExecutor.beginDrain();
    triggerManager.stop();
    await triggerExecutor.waitForScriptsToStop();
    await appRuntime.stopAll();
    publishAppSessionSnapshot("app-session-updated");
    await refreshAndPublishAiSessions("app-session-updated");
    if (nodeAgentClient.enabled()) {
      await nodeAgentClient.heartbeat().catch((error) => {
        app.log.warn({ err: error }, "failed to publish heartbeat after runtime drain");
      });
    }
    return { data: { drained: true, instanceId } };
  });

  app.post("/api/internal/node-agent/resume", nodeAgentProcessRoute, async () => {
    appRuntime.endDrain();
    triggerExecutor.endDrain();
    triggerManager.start();
    return { data: { resumed: true, instanceId } };
  });

  app.post("/api/internal/node-agent/shutdown", nodeAgentProcessRoute, async (_request, reply) => {
    setImmediate(() => process.kill(process.pid, "SIGTERM"));
    return reply.code(202).send({ data: { accepted: true, instanceId } });
  });

  app.get("/api/auth/status", publicApiRoute, async () => ({
    data: {
      enabled: auth.enabled,
      source: auth.source,
      tokenFile: auth.tokenFile,
    },
  }));

  app.get("/api/events", { websocket: true }, (socket, request) => {
    const query = request.query as { aiSessionAuthoritySnapshot?: string; aiSessionTransient?: string; aiSessionHierarchy?: string; nextInputSuggestion?: string; resourceMentions?: string; browserTargetMentions?: string; instanceMentions?: string; sideChats?: string; builtinProviders?: string | string[] };
    const hierarchy = aiSessionConsumerHierarchy({ ...query, hierarchy: query.aiSessionHierarchy });
    events.connect(socket, {
      instanceId,
      expectsTransientSubscription: query.aiSessionTransient === "1",
      aiSessionHierarchy: hierarchy,
      hasActiveMessage: (sessionId) => aiSessionMessageDeltas.activeMessage(sessionId) !== null,
    });
    events.send(socket, SessionStreamsHelloEventType, {
      protocolVersion: SESSION_STREAM_PROTOCOL_VERSION,
      streams: [
        {
          topic: "ai.sessions",
          instanceId,
          streamId: aiSessionStreamId,
          latestRevision: aiSessionSnapshotRevision,
          earliestRetainedRevision: aiSessionEventHistory[0]?.payload.meta.revision ?? aiSessionSnapshotRevision + 1,
        },
        {
          topic: "app.sessions",
          instanceId,
          streamId: appSessionStreamId,
          latestRevision: appSessionSnapshotRevision,
          earliestRetainedRevision: appSessionEventHistory[0]?.payload.meta.revision ?? appSessionSnapshotRevision + 1,
        },
      ],
    });
    if (query.aiSessionAuthoritySnapshot === "1") {
      // A stateful relay owns no projection when it reconnects, even when this
      // controlled instance has continued publishing patches. Bootstrap only
      // that relay connection; ordinary UI subscribers recover over HTTP and
      // must not receive another full snapshot.
      events.send(
        socket,
        AiSessionEventType.Snapshot,
        createAiSessionSnapshotEvent(
          projectAiSessionsSnapshotForConsumer(lastAiSessionSnapshot || withoutAgentRunMemberSessions(aiSessions.boundSnapshot(appSessionsWithSharedCodexAppServer()), agentRunMembers), hierarchy),
          "startup",
        ),
      );
    }
    events.send(socket, "app.management", appManagement.snapshotEvent());
    void appManagement.refreshSnapshot()
      .then(() => appManagement.publishSnapshot())
      .catch((error) => app.log.warn({ err: error }, "failed to refresh app management ownership for event snapshot"));
  });

  app.get("/api/status", async () => {
    return {
      data: {
        version: packageVersion(),
        startedAt,
        runningAppCount: appRuntime.runningSessionCount(),
        storage: storagePaths,
      },
    };
  });

  app.get("/api/instance/status", async () => {
    const snapshot = await controlledInstanceSnapshot(
      appRuntime,
      storagePaths,
      aiSessions,
      triggers,
      aiSessionController.timelineCapabilities(),
      aiSessionProviderCapabilities(),
      gitCredentialBrokerInstalled,
      installEnvironment,
      desktopService.status(),
      browserControl.capabilities(),
      thMiniAppEngineCapabilities,
      thMiniAppDebugEnabled,
    );
    return {
      data: {
        id: process.env.TASK_HANDOFF_INSTANCE_ID,
        name: process.env.TASK_HANDOFF_INSTANCE_NAME || os.hostname(),
        ...snapshot,
        startedAt,
      },
    };
  });

  app.get("/api/instance/capabilities", async () => ({
    data: controlledInstanceCapabilities(appRuntime, aiSessionController.timelineCapabilities(), aiSessionProviderCapabilities(), gitCredentialBrokerInstalled, installEnvironment, desktopService.status(), browserControl.capabilities(), thMiniAppEngineCapabilities, thMiniAppDebugEnabled),
  }));

  app.get("/api/workspace/status", async () => ({
    data: workspaceStatus(storagePaths),
  }));

  app.get<{ Querystring: { streamId?: string; sinceRevision?: string; hierarchy?: string; nextInputSuggestion?: string; resourceMentions?: string; browserTargetMentions?: string; instanceMentions?: string; sideChats?: string; builtinProviders?: string | string[] } }>("/api/ai-sessions", async (request, reply) => {
    const hierarchy = aiSessionConsumerHierarchy(request.query);
    const sinceRevision = request.query.sinceRevision === undefined ? undefined : Number(request.query.sinceRevision);
    if (Number.isInteger(sinceRevision) && sinceRevision >= 0) {
      if (!request.query.streamId) return reply.code(400).send({ error: { code: "AI_SESSION_DELTA_INVALID", message: "streamId is required with sinceRevision." } });
      return { data: aiSessionDeltaSince(request.query.streamId, sinceRevision, hierarchy) };
    }
    return { data: {
      streamId: aiSessionStreamId,
      revision: aiSessionSnapshotRevision,
      lastEventAt: aiSessionEventHistory.at(-1)?.payload.meta.generatedAt || startedAt,
      snapshot: projectAiSessionsSnapshotForConsumer(lastAiSessionSnapshot || withoutAgentRunMemberSessions(aiSessions.boundSnapshot(appSessionsWithSharedCodexAppServer()), agentRunMembers), hierarchy),
    } };
  });

  app.get<{ Querystring: { hierarchy?: string; nextInputSuggestion?: string; resourceMentions?: string; browserTargetMentions?: string; instanceMentions?: string; sideChats?: string; builtinProviders?: string | string[] } }>("/api/ai-sessions/state", async (request) => ({
    data: {
      streamId: aiSessionStreamId,
      revision: aiSessionSnapshotRevision,
      lastEventAt: aiSessionEventHistory.at(-1)?.payload.meta.generatedAt || startedAt,
      snapshot: projectAiSessionsSnapshotForConsumer(lastAiSessionSnapshot || withoutAgentRunMemberSessions(aiSessions.boundSnapshot(appSessionsWithSharedCodexAppServer()), agentRunMembers), aiSessionConsumerHierarchy(request.query)),
    },
  }));

  app.get("/api/trigger-templates", async () => ({ data: triggers.templateSnapshot() }));

  app.post<{ Body: unknown }>("/api/trigger-templates", async (request, reply) => {
    try {
      const parsed = TriggerTemplateInputSchema.parse(request.body || {});
      const result = triggers.saveTemplate({ ...parsed, source: parsed.source! });
      publishTemplateChange(result.template, result.created ? "created" : "updated");
      return { data: result };
    } catch (error) {
      return sendTriggerError(reply, error);
    }
  });

  app.put<{ Params: { templateId: string }; Body: unknown }>("/api/trigger-templates/:templateId", async (request, reply) => {
    try {
      const parsed = TriggerTemplateInputSchema.parse(request.body || {});
      const result = triggers.saveTemplate({
        ...parsed,
        source: parsed.source!,
        templateId: request.params.templateId,
      });
      publishTemplateChange(result.template, result.created ? "created" : "updated");
      return { data: result };
    } catch (error) {
      return sendTriggerError(reply, error);
    }
  });

  app.delete<{ Params: { templateId: string } }>("/api/trigger-templates/:templateId", async (request, reply) => {
    const template = triggers.getTemplate(request.params.templateId);
    if (!template || !triggers.deleteTemplate(request.params.templateId)) {
      return reply.code(404).send({ error: { code: "TRIGGER_TEMPLATE_NOT_FOUND", message: "Trigger template not found." } });
    }
    publishTemplateChange(template, "deleted");
    return { data: { deleted: true, templateId: template.templateId } };
  });

  app.get<{ Params: { templateId: string } }>("/api/trigger-templates/:templateId/session-triggers", async (request) => ({
    data: {
      revision: triggers.revision(),
      templateId: request.params.templateId,
      candidates: triggers.templateCandidates(request.params.templateId, true),
    },
  }));

  app.post<{ Params: { templateId: string }; Body: unknown }>("/api/trigger-templates/:templateId/propagate", async (request, reply) => {
    try {
      const template = triggers.getTemplate(request.params.templateId);
      if (!template) {
        return reply.code(404).send({ error: { code: "TRIGGER_TEMPLATE_NOT_FOUND", message: "Trigger template not found." } });
      }
      const parsed = SessionTriggerPropagationInputSchema.parse(request.body || {});
      if (parsed.definitionHash !== template.definitionHash) {
        return reply.code(409).send({ error: { code: "TRIGGER_TEMPLATE_CHANGED", message: "The template changed before propagation." } });
      }
      const result = triggers.propagateTemplate(template.templateId, {
        ...parsed,
        source: template.source,
        action: template.action,
        policy: template.policy,
        templateName: template.name,
      });
      for (const item of result.results.filter((entry) => entry.updated)) {
        const updated = triggers.getSessionTrigger(item.sessionTriggerId);
        if (updated) events.publish("trigger.session.changed", sessionChangedEvent(
          updated,
          triggers.revision(),
          "updated",
          instanceId,
          triggers.hasActiveSessionTriggers(updated.target.aiSessionId),
        ));
      }
      triggerManager.restart();
      publishLegacyTriggerSnapshot();
      return { data: result };
    } catch (error) {
      return sendTriggerError(reply, error);
    }
  });

  app.get<{ Params: { sessionId: string }; Querystring: { sinceRevision?: string } }>("/api/ai-sessions/:sessionId/triggers", async (request, reply) => {
    if (request.query.sinceRevision === undefined) {
      const snapshot = triggers.sessionSnapshot(request.params.sessionId);
      return {
        data: {
          ...snapshot,
          triggers: snapshot.triggers.map((trigger) => withScriptRuntime(trigger, triggerExecutor)),
        },
      };
    }
    const sinceRevision = Number(request.query.sinceRevision);
    if (!Number.isInteger(sinceRevision) || sinceRevision < 0) {
      return reply.code(400).send({ error: { code: "TRIGGER_SESSION_DELTA_INVALID", message: "sinceRevision must be a non-negative integer." } });
    }
    const delta = triggers.sessionDelta(request.params.sessionId, sinceRevision);
    return {
      data: {
        ...delta,
        upserts: delta.upserts.map((trigger) => withScriptRuntime(trigger, triggerExecutor)),
      },
    };
  });

  app.post<{ Params: { sessionId: string }; Body: unknown }>("/api/ai-sessions/:sessionId/triggers", async (request, reply) => {
    try {
      const parsed = SessionTriggerCreateInputSchema.parse(request.body || {});
      if (parsed.target.aiSessionId !== request.params.sessionId) {
        return reply.code(400).send({ error: { code: "TRIGGER_TARGET_MISMATCH", message: "The target session does not match the route session." } });
      }
      const sourceRef = resolveSessionTriggerSourceRef({
        source: parsed.source!,
        sourceRef: parsed.sourceRef,
        target: { id: request.params.sessionId, storyId: aiSessions.get(request.params.sessionId)?.storyId },
        instanceId: triggers.instanceIdValue(),
        allowCrossInstance: isNodeAgentRequest(request),
        resolveSessionById: (sessionId) => aiSessions.get(sessionId),
        sourceSessionSupportsLiveMessages: (source) => aiSessionController.timelineCapabilities().liveItemAgents.includes(source.agent ?? ""),
      });
      const result = triggers.createSessionTrigger({ ...parsed, source: parsed.source!, sourceRef, lifecycle: "temporary" });
      triggerManager.restart();
      if (result.created) publishSessionChange(result.trigger, "created");
      return { data: result };
    } catch (error) {
      return sendTriggerError(reply, error);
    }
  });

  app.post<{ Params: { sessionId: string }; Body: unknown }>("/api/ai-sessions/:sessionId/triggers/apply", async (request, reply) => {
    try {
      const parsed = SessionTriggerApplyTemplateInputSchema.parse(request.body || {});
      if (parsed.target.aiSessionId !== request.params.sessionId) {
        return reply.code(400).send({ error: { code: "TRIGGER_TARGET_MISMATCH", message: "The target session does not match the route session." } });
      }
      const body = request.body as { templateId?: unknown };
      if (typeof body?.templateId !== "string" || !body.templateId.trim()) {
        return reply.code(400).send({ error: { code: "TRIGGER_TEMPLATE_ID_REQUIRED", message: "templateId is required." } });
      }
      const template = triggers.getTemplate(body.templateId);
      if (!template) {
        return reply.code(404).send({ error: { code: "TRIGGER_TEMPLATE_NOT_FOUND", message: `Trigger template ${body.templateId} was not found.` } });
      }
      const sourceRef = resolveSessionTriggerSourceRef({
        source: template.source,
        sourceRef: parsed.sourceRef,
        target: { id: request.params.sessionId, storyId: aiSessions.get(request.params.sessionId)?.storyId },
        instanceId: triggers.instanceIdValue(),
        allowCrossInstance: isNodeAgentRequest(request),
        resolveSessionById: (sessionId) => aiSessions.get(sessionId),
        sourceSessionSupportsLiveMessages: (source) => aiSessionController.timelineCapabilities().liveItemAgents.includes(source.agent ?? ""),
      });
      const result = triggers.applyTemplate({ templateId: body.templateId, ...parsed, sourceRef });
      triggerManager.restart();
      if (result.created) publishSessionChange(result.trigger, "created");
      return { data: result };
    } catch (error) {
      return sendTriggerError(reply, error);
    }
  });

  app.get<{ Params: { sessionId: string } }>("/api/ai-sessions/:sessionId/triggers/runs", async (request) => {
    const ids = new Set(triggers.listSessionTriggers(request.params.sessionId).map((trigger) => trigger.sessionTriggerId));
    return { data: triggers.list().runs.filter((run) => ids.has(run.sessionTriggerId)) };
  });

  app.patch<{ Params: { sessionId: string; sessionTriggerId: string }; Body: unknown }>("/api/ai-sessions/:sessionId/triggers/:sessionTriggerId", async (request, reply) => {
    try {
      const current = triggers.getSessionTrigger(request.params.sessionTriggerId);
      if (!current || current.target.aiSessionId !== request.params.sessionId) {
        return reply.code(404).send({ error: { code: "TRIGGER_SESSION_TRIGGER_NOT_FOUND", message: "Session trigger not found." } });
      }
      const parsed = SessionTriggerUpdateInputSchema.parse(request.body || {});
      const source = parsed.source ?? current.source;
      const sourceRef = source.type === "ai-session"
        ? resolveSessionTriggerSourceRef({
          source,
          sourceRef: current.sourceRef,
          target: { id: current.target.aiSessionId, storyId: aiSessions.get(current.target.aiSessionId)?.storyId },
          instanceId: triggers.instanceIdValue(),
          allowCrossInstance: isNodeAgentRequest(request),
          resolveSessionById: (sessionId) => aiSessions.get(sessionId),
          sourceSessionSupportsLiveMessages: (source) => aiSessionController.timelineCapabilities().liveItemAgents.includes(source.agent ?? ""),
        })
        : undefined;
      const updated = triggers.updateSessionTrigger(request.params.sessionTriggerId, { ...parsed, sourceRef });
      if (!updated) {
        return reply.code(404).send({ error: { code: "TRIGGER_SESSION_TRIGGER_NOT_FOUND", message: "Session trigger not found." } });
      }
      triggerManager.restart();
      publishSessionChange(updated, "updated");
      return { data: updated };
    } catch (error) {
      return sendTriggerError(reply, error);
    }
  });

  app.delete<{ Params: { sessionId: string; sessionTriggerId: string } }>("/api/ai-sessions/:sessionId/triggers/:sessionTriggerId", async (request, reply) => {
    const current = triggers.getSessionTrigger(request.params.sessionTriggerId);
    if (!current || current.target.aiSessionId !== request.params.sessionId || !triggers.removeSessionTrigger(request.params.sessionTriggerId)) {
      return reply.code(404).send({ error: { code: "TRIGGER_SESSION_TRIGGER_NOT_FOUND", message: "Session trigger not found." } });
    }
    triggerManager.restart();
    publishSessionChange(current, "removed");
    return { data: { deleted: true, sessionTriggerId: current.sessionTriggerId } };
  });

  app.post<{ Params: { sessionId: string; sessionTriggerId: string } }>("/api/ai-sessions/:sessionId/triggers/:sessionTriggerId/cancel", async (request, reply) => {
    const current = triggers.getSessionTrigger(request.params.sessionTriggerId);
    if (!current || current.target.aiSessionId !== request.params.sessionId) {
      return reply.code(404).send({ error: { code: "TRIGGER_SESSION_TRIGGER_NOT_FOUND", message: "Session trigger not found." } });
    }
    const updated = triggers.cancelSessionTrigger(request.params.sessionTriggerId);
    triggerManager.restart();
    if (updated) publishSessionChange(updated, "updated");
    return { data: updated };
  });

  app.post<{ Params: { sessionId: string; sessionTriggerId: string }; Body: unknown }>("/api/ai-sessions/:sessionId/triggers/:sessionTriggerId/run", async (request, reply) => {
    try {
      const result = await runSessionTriggerOnce(triggers, triggerManager, request.params.sessionId, request.params.sessionTriggerId, request.body || {});
      publishRunChange(result);
      return { data: result };
    } catch (error) {
      return sendTriggerError(reply, error, "TRIGGER_RUN_FAILED");
    }
  });

  // Compatibility for v0.0.68: the legacy trigger API is a read-only v1
  // projection plus wrappers over template and SessionTrigger mutations.
  app.get("/api/triggers", async () => ({ data: projectTriggerV1Index(triggers.list(), instanceId) }));

  app.get<{ Params: { configHash: string } }>("/api/triggers/:configHash", async (request, reply) => {
    const projectionHash = v1ProjectionConfigHash(triggers, instanceId, request.params.configHash);
    const entry = projectTriggerV1ConfigEntry(triggers.list(), instanceId, projectionHash);
    return entry ? { data: entry } : reply.code(404).send({ error: { code: "TRIGGER_NOT_FOUND", message: "Trigger not found." } });
  });

  app.post<{ Body: unknown }>("/api/triggers", async (request, reply) => {
    try {
      const body = TriggerCreateSchema.parse(request.body || {}) as TriggerCreateInput;
      const templateResult = triggers.saveTemplate({
        name: body.name,
        description: body.description,
        source: body.source,
        action: body.action,
        policy: body.policy,
      });
      if (!body.deployment) {
        publishTemplateChange(templateResult.template, templateResult.created ? "created" : "updated");
        return { data: projectTriggerV1ConfigEntry(triggers.list(), instanceId, templateResult.template.definitionHash) };
      }
      const applied = triggers.applyTemplate({
        templateId: templateResult.template.templateId,
        target: body.deployment.target,
        name: body.deployment.localName,
      });
      if (body.deployment.enabled === false) {
        triggers.updateSessionTrigger(applied.trigger.sessionTriggerId, { state: "paused" });
      }
      triggerManager.restart();
      publishTemplateChange(templateResult.template, templateResult.created ? "created" : "updated");
      publishSessionChange(triggers.getSessionTrigger(applied.trigger.sessionTriggerId)!, "created");
      return { data: projectSessionTriggerV1Result(triggers.getSessionTrigger(applied.trigger.sessionTriggerId)!, templateResult.template, instanceId) };
    } catch (error) {
      return sendTriggerError(reply, error);
    }
  });

  app.patch<{ Params: { configHash: string }; Body: unknown }>("/api/triggers/:configHash", async (request, reply) => {
    try {
      const body = TriggerPatchSchema.parse(request.body || {});
      const templates = triggers.findTemplatesByDefinitionHash(request.params.configHash);
      if (!templates.length) {
        return reply.code(404).send({ error: { code: "TRIGGER_NOT_FOUND", message: "Trigger not found." } });
      }
      let last: ReturnType<SessionTriggerStore["saveTemplate"]>["template"] | undefined;
      for (const template of templates) {
        last = triggers.saveTemplate({
          templateId: template.templateId,
          name: body.name ?? template.name,
          description: body.description === null ? undefined : body.description ?? template.description,
          source: template.source!,
          action: template.action,
          policy: template.policy,
        }).template;
        publishTemplateChange(last, "updated");
      }
      return { data: last! };
    } catch (error) {
      return sendTriggerError(reply, error);
    }
  });

  app.delete<{ Params: { configHash: string } }>("/api/triggers/:configHash", async (request, reply) => {
    const templates = triggers.findTemplatesByDefinitionHash(request.params.configHash);
    if (!templates.length) {
      return reply.code(404).send({ error: { code: "TRIGGER_NOT_FOUND", message: "Trigger not found." } });
    }
    for (const template of templates) {
      triggers.deleteTemplate(template.templateId);
      publishTemplateChange(template, "deleted");
    }
    return { data: { deleted: true } };
  });

  app.delete<{ Params: { configHash: string; deploymentId: string } }>("/api/triggers/:configHash/deployments/:deploymentId", async (request, reply) => {
    const exact = triggers.getSessionTrigger(request.params.deploymentId);
    const legacySessionId = legacyAiSessionIdFromDeploymentId(request.params.deploymentId);
    const matches = exact ? [exact] : sessionTriggersForV1ConfigHash(triggers, request.params.configHash).filter((trigger) => (
      !legacySessionId || trigger.target.aiSessionId === legacySessionId
    ));
    if (!matches.length) {
      return reply.code(404).send({ error: { code: "TRIGGER_DEPLOYMENT_NOT_FOUND", message: "Trigger deployment not found." } });
    }
    for (const trigger of matches) {
      triggers.removeSessionTrigger(trigger.sessionTriggerId);
      publishSessionChange(trigger, "removed");
    }
    triggerManager.restart();
    return { data: { deleted: true } };
  });

  app.post<{ Params: { configHash: string } }>("/api/triggers/:configHash/enable", async (request, reply) => {
    const matches = sessionTriggersForV1ConfigHash(triggers, request.params.configHash);
    if (!matches.length) return reply.code(404).send({ error: { code: "TRIGGER_NOT_FOUND", message: "Trigger not found." } });
    for (const trigger of matches) {
      const updated = triggers.updateSessionTrigger(trigger.sessionTriggerId, { state: "active" });
      if (updated) publishSessionChange(updated, "updated");
    }
    triggerManager.restart();
    return { data: projectTriggerV1ConfigEntry(triggers.list(), instanceId, v1ProjectionConfigHash(triggers, instanceId, request.params.configHash)) };
  });

  app.post<{ Params: { configHash: string } }>("/api/triggers/:configHash/disable", async (request, reply) => {
    const matches = sessionTriggersForV1ConfigHash(triggers, request.params.configHash);
    if (!matches.length) return reply.code(404).send({ error: { code: "TRIGGER_NOT_FOUND", message: "Trigger not found." } });
    for (const trigger of matches) {
      const updated = triggers.updateSessionTrigger(trigger.sessionTriggerId, { state: "paused" });
      if (updated) publishSessionChange(updated, "updated");
    }
    triggerManager.restart();
    return { data: projectTriggerV1ConfigEntry(triggers.list(), instanceId, v1ProjectionConfigHash(triggers, instanceId, request.params.configHash)) };
  });

  const crossInstanceSourceRoute = nodeAgentApiRoute({
    code: "SESSION_TRIGGER_SOURCE_FORBIDDEN",
    message: "Instance registration token is required.",
  });
  app.get("/api/internal/node-agent/session-trigger-sources", crossInstanceSourceRoute, async () => ({
    data: SessionTriggerSourceBindingListSchema.parse({
      revision: triggers.revision(),
      bindings: triggers.list().sessionTriggers
        .filter((trigger) => trigger.state === "active"
          && trigger.source.type === "ai-session"
          && trigger.sourceRef
          && trigger.sourceRef.instanceId !== instanceId)
        .map((trigger) => ({
          instanceId,
          sessionTriggerId: trigger.sessionTriggerId,
          targetSessionId: trigger.target.aiSessionId,
          sourceRef: trigger.sourceRef,
          state: "active",
          revision: triggers.revision(),
        })),
    }),
  }));
  app.post<{ Body: unknown }>("/api/internal/node-agent/session-trigger-sources/events", crossInstanceSourceRoute, async (request, reply) => {
    try {
      const event = TriggerSourceEventSchema.parse(request.body || {});
      triggerManager.handleCrossInstanceSourceEvent(event);
      return { data: { accepted: true } };
    } catch (error) {
      return sendTriggerError(reply, error);
    }
  });

  app.post<{ Params: { configHash: string }; Body: unknown }>("/api/triggers/:configHash/run", async (request, reply) => {
    try {
      const parsed = TriggerRunRequestSchema.parse(request.body || {});
      const exact = parsed.deploymentId ? triggers.getSessionTrigger(parsed.deploymentId) : undefined;
      const trigger = exact ?? sessionTriggersForV1ConfigHash(triggers, request.params.configHash)[0];
      if (!trigger) {
        return reply.code(404).send({ error: { code: "TRIGGER_NOT_FOUND", message: "Trigger not found." } });
      }
      const result = await runSessionTriggerOnce(triggers, triggerManager, trigger.target.aiSessionId, trigger.sessionTriggerId, request.body || {}, { legacyV1: true });
      publishRunChange(result);
      return { data: result };
    } catch (error) {
      return sendTriggerError(reply, error, "TRIGGER_RUN_FAILED");
    }
  });

  app.get("/api/triggers/runs", async () => ({
    data: projectTriggerV1Index(triggers.list(), instanceId).recentRuns,
  }));

  let historySearchInProgress = false;
  app.post("/api/ai-sessions/history/search", { bodyLimit: 4096 }, async (request, reply) => {
    const input = AiSessionHistorySearchInputSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: { code: "AI_SESSION_HISTORY_SEARCH_INVALID", message: "Invalid history search query." } });
    if (historySearchInProgress) return reply.code(429).send({ error: { code: "AI_SESSION_HISTORY_SEARCH_BUSY", message: "History search is busy." } });
    historySearchInProgress = true;
    try {
      const snapshot = withoutAgentRunMemberSessions(aiSessions.boundSnapshot(appSessionsWithSharedCodexAppServer()), agentRunMembers);
      const visible = new Set(snapshot.sessions.filter((session) => !isAiSessionSideChat(session)).map((session) => session.id));
      reply.header("Cache-Control", "private, no-store");
      return { data: await searchInstanceAiSessionHistory(input.data.query, aiSessions.all(), aiSessionHistory, visible,
        (item) => !isAiSessionSideChat(item) && !agentRunMembers.getBySession(item.id)) };
    } finally {
      historySearchInProgress = false;
    }
  });

  app.get<{ Querystring: { agents?: string; hierarchy?: string; builtinProviders?: string | string[] } }>("/api/ai-sessions/history", async (request) => {
    // Compatibility for v0.0.21: legacy clients parse history agents as codex | claude.
    const requested = request.query.agents?.split(",").map((agent) => agent.trim()).filter(Boolean);
    const agents = new Set(requested?.length ? requested : ["codex", "claude"]);
    const hierarchy = aiSessionConsumerHierarchy(request.query);
    return { data: AiSessionHistoryListSchema.parse({
      items: aiSessionHistory.list()
        .filter((item) => (agents.has("*") || agents.has(item.agent)) && !agentRunMembers.getBySession(item.id))
        .map((item) => projectAiSessionHistoryItemForConsumer(item, hierarchy)),
    }) };
  });

  app.post<{ Querystring: Record<string, unknown>; Body: Readable }>("/api/ai-session-attachments/drafts", { bodyLimit: AI_SESSION_ATTACHMENT_UPLOAD_BODY_LIMIT }, async (request, reply) => {
    try {
      const input = AiSessionAttachmentDraftUploadQuerySchema.parse(request.query);
      if (input.scopeType === "session" && !aiSessions.get(input.scopeId)) {
        return reply.code(404).send({ error: { code: "AI_SESSION_NOT_FOUND", message: "AI session not found." } });
      }
      if (input.kind === "image" && !isAiSessionInlineImageMime(input.mime)) {
        return reply.code(400).send({ error: { code: "AI_SESSION_ATTACHMENT_INVALID", message: "Unsupported image MIME type." } });
      }
      const draft = await aiSessionConversationAttachments.createDraft({ ...input, source: request.body });
      return reply.code(201).send({ data: draft });
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Body: unknown }>("/api/ai-session-attachments/draft-streams", async (request, reply) => {
    try {
      const input = AiSessionAttachmentDraftStreamCreateInputSchema.parse(request.body);
      if (input.scopeType === "session" && !aiSessions.get(input.scopeId)) {
        return reply.code(404).send({ error: { code: "AI_SESSION_NOT_FOUND", message: "AI session not found." } });
      }
      return reply.code(201).send({ data: await attachmentDraftStreams.begin(input) });
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.put<{ Params: { attachmentId: string }; Querystring: { offset?: string }; Body: Readable }>("/api/ai-session-attachments/draft-streams/:attachmentId", { bodyLimit: AI_SESSION_ATTACHMENT_DRAFT_STREAM_BODY_LIMIT }, async (request, reply) => {
    try {
      const attachmentId = AiSessionAttachmentDraftStreamIdSchema.parse(request.params.attachmentId);
      const { offset } = AiSessionAttachmentDraftStreamOffsetQuerySchema.parse(request.query);
      return { data: await attachmentDraftStreams.append(attachmentId, offset, request.body) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Params: { attachmentId: string }; Body: unknown }>("/api/ai-session-attachments/draft-streams/:attachmentId/complete", async (request, reply) => {
    try {
      z.object({}).parse(request.body || {});
      const attachmentId = AiSessionAttachmentDraftStreamIdSchema.parse(request.params.attachmentId);
      const draft = await attachmentDraftStreams.complete(attachmentId);
      return { data: draft };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.delete<{ Params: { attachmentId: string } }>("/api/ai-session-attachments/draft-streams/:attachmentId", async (request, reply) => {
    try {
      const attachmentId = AiSessionAttachmentDraftStreamIdSchema.parse(request.params.attachmentId);
      return { data: attachmentDraftStreams.cancel(attachmentId) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.delete<{ Params: { attachmentId: string }; Querystring: Record<string, unknown> }>("/api/ai-session-attachments/drafts/:attachmentId", async (request, reply) => {
    try {
      const scope = z.object({
        scopeType: z.enum(["session", "create-request"]),
        scopeId: z.string().trim().min(1).max(160),
      }).parse(request.query);
      const removed = aiSessionConversationAttachments.cancelDraft(scope.scopeType, scope.scopeId, request.params.attachmentId);
      return removed
        ? { data: { removed: true } }
        : reply.code(404).send({ error: { code: "AI_SESSION_ATTACHMENT_DRAFT_NOT_FOUND", message: "AI session attachment draft not found or expired." } });
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { hierarchy?: string; resourceMentions?: string; browserTargetMentions?: string; instanceMentions?: string; builtinProviders?: string | string[] } }>("/api/ai-sessions/history/:id", { errorHandler: (error, _request, reply) => sendAiSessionControlError(reply, error) }, async (request, reply) => {
    const detail = aiSessionHistory.detail(request.params.id);
    if (!detail) {
      return reply.code(404).send({ error: AiSessionControlErrorSchema.parse({
        code: "AI_SESSION_HISTORY_NOT_FOUND",
        message: "AI session history entry not found.",
      }) });
    }
    reply.header("Vary", `${AI_SESSION_MENTIONS_HEADER}, ${AI_SESSION_RESOURCE_MENTIONS_HEADER}, ${AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER}, ${AI_SESSION_INSTANCE_MENTIONS_HEADER}`);
    const includeMentions = request.headers[AI_SESSION_MENTIONS_HEADER] === "1";
    const includeResourceMentions = request.headers[AI_SESSION_RESOURCE_MENTIONS_HEADER] === "1" || request.query.resourceMentions === "1";
    const includeBrowserTargetMentions = request.headers[AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER] === "1" || request.query.browserTargetMentions === "1";
    const includeInstanceMentions = request.headers[AI_SESSION_INSTANCE_MENTIONS_HEADER] === "1" || request.query.instanceMentions === "1";
    return { data: AiSessionHistoryDetailSchema.parse({
      ...detail,
      item: projectAiSessionHistoryItemForConsumer(detail.item, aiSessionConsumerHierarchy(request.query)),
      turns: projectConversationAttachmentTurns(detail.item.id, detail.turns, aiSessionConversationAttachments)
        ?.map((turn) => projectAiSessionTurnMentions(turn, includeMentions, includeResourceMentions, includeBrowserTargetMentions, includeInstanceMentions)),
    }) };
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/ai-sessions/:id/resume", async (request, reply) => {
    try {
      const body = AiSessionResumeInputSchema.parse(request.body || {});
      const item = aiSessionHistory.get(request.params.id);
      if (!item) throw Object.assign(new Error("AI session history entry not found."), { code: "AI_SESSION_HISTORY_NOT_FOUND", statusCode: 404 });
      let selection: AiSessionModelSelection | undefined;
      if (body.modelSelection) {
        if (item.creationSource !== "ai-session") {
          throw Object.assign(new Error("Only Direct AI Sessions support selecting a model while resuming."), { code: "AI_SESSION_MODEL_SELECTION_UNSUPPORTED", statusCode: 409 });
        }
        const capability = normalizeAiSessionModelSelectionCapabilities(aiSessionProviders.capability(item.agent));
        const changesProvider = Boolean(item.modelSelection && !sameAiSessionModelSelectionProvider(item.modelSelection, body.modelSelection));
        if (!capability.selectModelAtResume || (changesProvider && !capability.selectProviderAtResume)) {
          throw Object.assign(new Error("Model selection is unavailable while resuming this session."), { code: "AI_SESSION_MODEL_SELECTION_UNSUPPORTED", statusCode: 409 });
        }
        selection = resolveControlledPrivateModelSelection(privateModelCatalog, item.agent, body.modelSelection, {
          intent: "target",
          builtin: codexBuiltinSelectionOptions(),
        });
        if (!selection) throw Object.assign(new Error("Model selection is unavailable."), { code: "AI_SESSION_MODEL_SELECTION_UNAVAILABLE", statusCode: 409 });
      }
      if (body.reasoningEffort && (item.creationSource !== "ai-session"
        || !normalizeAiSessionReasoningEffortCapabilities(aiSessionProviders.capability(item.agent)).selectAtCreate)) {
        throw Object.assign(new Error("Reasoning effort selection is unavailable while resuming this session."), { code: "AI_SESSION_REASONING_EFFORT_UNSUPPORTED", statusCode: 409 });
      }
      const result = AiSessionResumeResultSchema.parse(await aiSessionResume.resume(request.params.id, selection, body.reasoningEffort));
      await refreshAndPublishAiSessions("control-action");
      return { data: result };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>("/api/ai-sessions/:id/story-content", async (request, reply) => {
    try {
      const session = aiSessions.get(request.params.id);
      if (!session) throw Object.assign(new Error("AI Session was not found."), { code: "AI_SESSION_NOT_FOUND", statusCode: 404 });
      return { data: { documents: await storyAgentTools.list(session) } };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/ai-sessions/:id/story-content/get", async (request, reply) => {
    try {
      const session = aiSessions.get(request.params.id);
      if (!session) throw Object.assign(new Error("AI Session was not found."), { code: "AI_SESSION_NOT_FOUND", statusCode: 404 });
      return { data: await storyAgentTools.get(session, request.body) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/ai-sessions/:id/story-content/set", async (request, reply) => {
    try {
      const session = aiSessions.get(request.params.id);
      if (!session) throw Object.assign(new Error("AI Session was not found."), { code: "AI_SESSION_NOT_FOUND", statusCode: 404 });
      return { data: await storyAgentTools.set(session, request.body) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Body: unknown }>("/api/ai-sessions", { bodyLimit: 64 * 1024 * 1024 }, async (request, reply) => {
    try {
      const referenced = AiSessionCreateRefInputSchema.extend({ cwd: AiSessionCreateInputSchema.shape.cwd }).safeParse(request.body || {});
      const parsed = referenced.success ? referenced.data : AiSessionCreateInputSchema.parse(request.body || {});
      const body = await applyAssistantStorySessionPolicy(parsed);
      const attachments: AiSessionMessageAttachment[] = [];
      for (const attachment of body.attachments) {
        if (attachment.source.type !== "upload-ref") attachments.push(AiSessionMessageAttachmentSchema.parse(attachment));
      }
      const draftAttachmentIds = (referenced.success ? referenced.data.attachments : [])
        .filter((attachment) => attachment.source.type === "upload-ref")
        .map((attachment) => attachment.id);
      const appendedPrompt = await resolveStoryCreateAppendedPrompt(body.storyId);
      const result = AiSessionCreateResultSchema.parse(await aiSessionCreate.create({
        ...body,
        senderControlPlaneId: aiSessionSenderControlPlaneId(request.headers),
        ...(appendedPrompt ? { appendedPrompt } : {}),
        cwd: body.cwd.path,
        attachments,
        ...(draftAttachmentIds.length ? { draftAttachmentIds, draftScopeType: "create-request", draftScopeId: body.clientRequestId } : {}),
        ...(body.storyId ? { idempotencyFingerprint: aiSessionCreateRequestFingerprint(body) } : {}),
      }));
      publishAiSessionSnapshot("control-action");
      return { data: result };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/ai-sessions/:id/fork", async (request, reply) => {
    try {
      const body = AiSessionForkInputSchema.parse(request.body || {});
      const result = AiSessionForkResultSchema.parse(await aiSessionFork.fork(request.params.id, body));
      publishAiSessionSnapshot("control-action");
      return { data: result };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>("/api/ai-sessions/:id/side-chats", async (request, reply) => {
    try {
      return { data: AiSessionSideChatListSchema.parse(aiSessionSideChat.active(request.params.id)) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/ai-sessions/:id/side-chats", async (request, reply) => {
    try {
      const body = AiSessionSideChatCreateInputSchema.parse(request.body || {});
      const result = AiSessionSideChatCreateResultSchema.parse(await aiSessionSideChat.create(request.params.id, body));
      publishAiSessionSnapshot("control-action");
      return { data: result };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.delete<{ Params: { id: string; sideChatId: string } }>("/api/ai-sessions/:id/side-chats/:sideChatId", async (request, reply) => {
    try {
      const result = AiSessionSideChatDeleteResultSchema.parse(await aiSessionSideChat.delete(request.params.id, request.params.sideChatId));
      publishAiSessionSnapshot("control-action");
      return { data: result };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.put<{ Params: { id: string }; Body: unknown }>("/api/ai-sessions/:id/model-selection", async (request, reply) => {
    try {
      const body = AiSessionModelSelectionInputSchema.parse(request.body || {});
      const session = aiSessions.get(request.params.id);
      if (!session) throw Object.assign(new Error("AI Session was not found."), { code: "AI_SESSION_NOT_FOUND", statusCode: 404 });
      // Switching targets a fresh caller choice, so a missing target must not be
      // reported with resume/send semantics ("the model previously selected for
      // this session"). The control plane reacts to the target code by re-pushing
      // the instance catalog and retrying once.
      const selection = resolveControlledPrivateModelSelection(privateModelCatalog, session.agent, body.modelSelection, {
        intent: "target",
        builtin: codexBuiltinSelectionOptions(),
      });
      if (!selection) throw Object.assign(new Error("Model selection is unavailable."), { code: "AI_SESSION_MODEL_SELECTION_UNAVAILABLE", statusCode: 409 });
      await aiSessionController.updateModelSelection(session.id, selection);
      publishAiSessionSnapshot("control-action");
      return { data: AiSessionModelSelectionActionResponseSchema.parse({ sessionId: session.id, accepted: true }) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.put<{ Params: { id: string }; Body: unknown }>("/api/ai-sessions/:id/reasoning-effort", async (request, reply) => {
    try {
      const body = AiSessionReasoningEffortInputSchema.parse(request.body || {});
      const session = aiSessions.get(request.params.id);
      if (!session) throw Object.assign(new Error("AI Session was not found."), { code: "AI_SESSION_NOT_FOUND", statusCode: 404 });
      await aiSessionController.updateReasoningEffort(session.id, body.reasoningEffort);
      publishAiSessionSnapshot("control-action");
      return { data: AiSessionReasoningEffortActionResponseSchema.parse({ sessionId: session.id, accepted: true }) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.put<{ Params: { id: string; color: string }; Body: unknown }>("/api/ai-sessions/:id/color-tags/:color", async (request, reply) => {
    try {
      const color = AiSessionTagColorSchema.parse(request.params.color);
      const { selected } = AiSessionSetColorTagInputSchema.parse(request.body);
      const session = aiSessions.get(request.params.id);
      if (!session) return reply.code(404).send({ error: { code: "AI_SESSION_NOT_FOUND", message: "AI session not found." } });
      const data = aiSessionClose?.isTransitioning(session) || aiSessionResume.isTransitioning(session)
        ? undefined : aiSessions.setColorTag(session.id, color, selected);
      if (!data) return reply.code(409).send({ error: { code: "AI_SESSION_COLOR_TAGS_UNAVAILABLE", message: "AI session is changing lifecycle or does not support color tags." } });
      if (data.disposition === "updated") publishAiSessionSnapshot("control-action");
      return { data };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });
  app.put<{ Params: { id: string }; Body: unknown }>("/api/ai-sessions/:id/pinned", async (request, reply) => {
    try {
      const { pinned } = AiSessionSetPinnedInputSchema.parse(request.body);
      const session = aiSessions.get(request.params.id);
      if (!session) return reply.code(404).send({ error: { code: "AI_SESSION_NOT_FOUND", message: "AI session not found." } });
      const data = aiSessionClose?.isTransitioning(session) || aiSessionResume.isTransitioning(session)
        ? undefined : aiSessions.setPinned(session.id, pinned);
      if (!data) return reply.code(409).send({ error: { code: "AI_SESSION_PIN_UNAVAILABLE", message: "AI session is changing lifecycle or does not support pinning." } });
      if (data.disposition === "updated") publishAiSessionSnapshot("control-action");
      return { data };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });
  app.put<{ Params: { id: string }; Body: unknown }>("/api/ai-sessions/:id/title", async (request, reply) => {
    try {
      const input = AiSessionRenameInputSchema.parse(request.body || {});
      const result = AiSessionRenameResultSchema.parse(await sessionTitles.renameAiSession(request.params.id, input));
      return { data: result };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/ai-sessions/:id/read", async (request, reply) => {
    try {
      const session = aiSessions.markRead(request.params.id);
      if (!session) throw Object.assign(new Error("AI Session was not found."), { code: "AI_SESSION_NOT_FOUND", statusCode: 404 });
      publishAiSessionSnapshot("control-action");
      return { data: AiSessionReadResultSchema.parse({ sessionId: session.id, unread: session.unread }) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/ai-sessions/:id/unread", async (request, reply) => {
    try {
      const session = aiSessions.markUnread(request.params.id);
      if (!session) throw Object.assign(new Error("AI Session was not found."), { code: "AI_SESSION_NOT_FOUND", statusCode: 404 });
      publishAiSessionSnapshot("control-action");
      return { data: AiSessionReadResultSchema.parse({ sessionId: session.id, unread: session.unread }) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.put<{ Params: { id: string }; Body: unknown }>("/api/ai-sessions/:id/story", async (request, reply) => {
    try {
      const body = AiSessionStoryInputSchema.parse(request.body || {});
      const session = aiSessions.get(request.params.id);
      if (!session) throw Object.assign(new Error("AI Session was not found."), { code: "AI_SESSION_NOT_FOUND", statusCode: 404 });
      const root = aiSessionRootNode(deriveAiSessionForest(aiSessions.all()), session.id)?.session || session;
      if (body.storyId && nodeAgentClient.enabled() && (await nodeAgentClient.supportsAssistantStories())) {
        let policy;
        try {
          policy = await nodeAgentClient.resolveAssistantStoryPolicy(body.storyId);
        } catch (cause) {
          throw assistantStoryPolicyUnavailableError(cause);
        }
        assertAssistantStorySessionAssociation(root, policy);
      }
      const updated = aiSessions.patch(root.id, { storyId: body.storyId || undefined });
      if (body.storyId && nodeAgentClient.enabled()) {
        await nodeAgentClient.resolveStoryAgentToolsForStory(body.storyId);
      }
      publishAiSessionSnapshot("control-action");
      return { data: AiSessionStoryActionResponseSchema.parse({ sessionId: updated.id, storyId: updated.storyId }) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/ai-sessions/:id/open-app", async (request, reply) => {
    try {
      AiSessionOpenAppInputSchema.parse(request.body || {});
      const result = AiSessionOpenAppResultSchema.parse(await aiSessionOpenApp.open(request.params.id));
      await refreshAndPublishAiSessions("control-action");
      return { data: result };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/ai-sessions/:id/close", async (request, reply) => {
    try {
      AiSessionCloseInputSchema.parse(request.body || {});
      const result = AiSessionCloseResultSchema.parse(await aiSessionClose.close(request.params.id));
      publishAiSessionSnapshot("control-action");
      return { data: result };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>("/api/ai-sessions/:id", async (request, reply) => {
    try {
      const result = AiSessionClearResultSchema.parse(await aiSessionClose.clear(request.params.id));
      publishAiSessionSnapshot("control-action");
      return { data: result };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { revision?: string; resourceMentions?: string; browserTargetMentions?: string; instanceMentions?: string } }>("/api/ai-sessions/:id", { errorHandler: (error, _request, reply) => sendAiSessionControlError(reply, error) }, async (request, reply) => {
    const session = aiSessions.conversation(request.params.id);
    if (!session) return reply.code(404).send({ error: { code: "AI_SESSION_NOT_FOUND", message: "AI session not found." } });
    reply.header("Vary", `${AI_SESSION_RESOURCE_MENTIONS_HEADER}, ${AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER}, ${AI_SESSION_INSTANCE_MENTIONS_HEADER}`);
    const includeResourceMentions = request.headers[AI_SESSION_RESOURCE_MENTIONS_HEADER] === "1" || request.query.resourceMentions === "1";
    const includeBrowserTargetMentions = request.headers[AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER] === "1" || request.query.browserTargetMentions === "1";
    const includeInstanceMentions = request.headers[AI_SESSION_INSTANCE_MENTIONS_HEADER] === "1" || request.query.instanceMentions === "1";
    const revision = aiSessionDetailRevision(session);
    if (request.query.revision === revision) {
      return { data: AiSessionDetailReadSchema.parse({ kind: "not-modified", revision }) };
    }
    const detail = AiSessionDetailSchema.parse({
      id: session.id,
      appBindingKeys: session.appBindingKeys,
      cwd: session.cwd,
      error: session.error,
      providerMeta: session.providerMeta,
      queue: projectAiSessionQueueMentions(session.queue, false, includeResourceMentions, includeBrowserTargetMentions, includeInstanceMentions),
      subAgents: session.subAgents,
    });
    return { data: AiSessionDetailReadSchema.parse({ kind: "updated", revision, detail }) };
  });

  app.get<{ Params: { id: string; messageId: string; attachmentId: string } }>("/api/ai-sessions/:id/messages/:messageId/attachments/:attachmentId/content", async (request, reply) => {
    try {
      const content = aiSessionConversationAttachments.content(request.params.id, request.params.messageId, request.params.attachmentId);
      reply.header("Content-Type", content.attachment.mime);
      reply.header("Content-Length", String(content.attachment.size));
      reply.header("ETag", content.etag);
      // Internal proxy metadata. The control-plane consumes and strips this
      // header so its derived cache never outlives controlled-instance policy.
      reply.header("X-Task-Handoff-Attachment-Cache-Until", String(content.cacheUntil));
      reply.header("X-Task-Handoff-Attachment-Size", String(content.attachment.size));
      reply.header("Cache-Control", "private, max-age=0, must-revalidate");
      reply.header("X-Content-Type-Options", "nosniff");
      reply.header("Accept-Ranges", "none");
      const inlineRaster = new Set(["image/bmp", "image/gif", "image/jpeg", "image/png", "image/webp"]).has(content.attachment.mime.toLowerCase());
      reply.header("Content-Disposition", `${inlineRaster ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(content.attachment.name)}`);
      if (request.headers["if-none-match"] === content.etag) return reply.code(304).send();
      return reply.send(fs.createReadStream(content.path));
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { revision?: string } }>("/api/ai-sessions/:id/timeline", async (request, reply) => {
    try {
      const query = AiSessionTimelineReadQuerySchema.parse(request.query);
      const timeline = AiSessionTimelineSchema.parse(await aiSessionController.timeline(request.params.id));
      const revision = aiSessionTimelineRevision(timeline.items);
      if (query.revision === revision) {
        return { data: AiSessionTimelineReadSchema.parse({ kind: "not-modified", revision }) };
      }
      return { data: AiSessionTimelineReadSchema.parse({ kind: "updated", revision, timeline }) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/ai-sessions/:id/timeline/sync", async (request, reply) => {
    try {
      const input = AiSessionTimelineSyncInputSchema.parse(request.body || {});
      const timeline = AiSessionTimelineSchema.parse(await aiSessionController.timeline(request.params.id));
      return { data: AiSessionTimelineSyncReadSchema.parse(syncAiSessionTimelineItems(timeline.items, input.knownItems)) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.get<{ Params: { id: string; turnId: string }; Querystring: { revision?: string } }>("/api/ai-sessions/:id/turns/:turnId/timeline", async (request, reply) => {
    try {
      const query = AiSessionTimelineReadQuerySchema.parse(request.query);
      const timeline = AiSessionTurnTimelineSchema.parse(await aiSessionController.turnTimeline(request.params.id, request.params.turnId));
      const revision = aiSessionTimelineRevision(timeline.items);
      if (query.revision === revision) {
        return { data: AiSessionTurnTimelineReadSchema.parse({ kind: "not-modified", revision }) };
      }
      return { data: AiSessionTurnTimelineReadSchema.parse({ kind: "updated", revision, timeline }) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Params: { id: string; turnId: string }; Body: unknown }>("/api/ai-sessions/:id/turns/:turnId/timeline/sync", async (request, reply) => {
    try {
      const input = AiSessionTimelineSyncInputSchema.parse(request.body || {});
      const timeline = AiSessionTurnTimelineSchema.parse(await aiSessionController.turnTimeline(request.params.id, request.params.turnId));
      return { data: AiSessionTimelineSyncReadSchema.parse(syncAiSessionTimelineItems(timeline.items, input.knownItems)) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.get<{ Params: { id: string; turnId: string } }>("/api/ai-sessions/:id/turns/:turnId/tool-activity", async (request, reply) => {
    try {
      const window = AiSessionToolActivityWindowSchema.parse(
        await aiSessionController.toolActivityWindow(request.params.id, request.params.turnId),
      );
      return { data: window };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.get<{ Params: { id: string; turnId: string; activityId: string } }>("/api/ai-sessions/:id/turns/:turnId/tool-activity/:activityId/image", async (request, reply) => {
    const { id, turnId, activityId } = request.params;
    try {
      const timeline = await aiSessionController.turnTimeline(id, turnId);
      const activity = timeline.items.find((item) => item.id === activityId && item.turnId === turnId);
      const imagePath = activity?.type === "activity" && activity.activityKind === "imageView"
        && activity.status !== "running" && activity.status !== "failed" && activity.paths?.[0];
      const image = imagePath ? await openAiSessionToolImage(imagePath, aiSessions.get(id)?.cwd) : undefined;
      if (!image) return reply.code(404).send({ error: { code: "AI_SESSION_TOOL_IMAGE_UNAVAILABLE", message: "Tool image is unavailable." } });
      return reply.type(image.mime).header("Content-Length", String(image.size))
        .header("Cache-Control", "private, no-store").header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "default-src 'none'; sandbox").send(image.stream);
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { afterTurnId?: string; afterRevision?: string; projection?: string; revision?: string } }>("/api/ai-sessions/:id/turns", { errorHandler: (error, _request, reply) => sendAiSessionControlError(reply, error) }, async (request, reply) => {
    const session = aiSessions.conversation(request.params.id);
    if (!session) {
      return reply.code(404).send({ error: { code: "AI_SESSION_NOT_FOUND", message: "AI session not found." } });
    }
    const afterTurnId = String(request.query.afterTurnId || "").trim();
    const afterRevision = Number(request.query.afterRevision);
    const turns = session.turns || [];
    const indexedTurns = aiSessionConversationTurns(session);
    if (request.query.projection === "index") {
      const revision = aiSessionTurnsRevision(session);
      if (request.query.revision === revision) {
        return { data: AiSessionTurnIndexReadSchema.parse({ kind: "not-modified", revision }) };
      }
      const index = AiSessionTurnIndexSchema.parse({
        sessionId: session.id,
        revision,
        turns: indexedTurns.map((turn) => ({
          id: turn.id,
          providerTurnId: turn.providerTurnId,
          status: turn.status,
          phase: turn.phase,
          revision: turn.revision,
          startedAt: turn.startedAt,
          updatedAt: turn.updatedAt,
          completedAt: turn.completedAt,
          bodyRevision: aiSessionTurnBodyRevision(turn),
        })),
      });
      return { data: AiSessionTurnIndexReadSchema.parse({ kind: "updated", revision, index }) };
    }
    const afterIndex = afterTurnId ? turns.findIndex((entry) => entry.id === afterTurnId) : -1;
    const filtered = turns.filter((turn) => {
      if (!afterTurnId) {
        return true;
      }
      if (afterIndex < 0) {
        return true;
      }
      if (turn.id !== afterTurnId) {
        return turns.findIndex((entry) => entry.id === turn.id) > afterIndex;
      }
      return Number.isFinite(afterRevision) ? turn.revision > afterRevision : false;
    });
    const last = filtered.at(-1);
    return {
      data: {
        sessionId: session.id,
        turns: filtered.map((turn) => projectAiSessionTurnMentions(turn, false)),
        nextCursor: last ? { turnId: last.id, revision: last.revision } : afterTurnId ? { turnId: afterTurnId, revision: Number.isFinite(afterRevision) ? afterRevision : 0 } : undefined,
      },
    };
  });

  function isActiveMessage(id: string, message: { turnId: string; itemId: string }, includeCompletedItem = false) {
    const session = aiSessions.get(id);
    if (!session || (session.status !== "running" && session.status !== "waiting")) return false;
    const activeTurn = session.turns?.find((turn) => turn.id === session.activeTurnId || turn.providerTurnId === session.activeTurnId);
    return (!session.activeTurnId || session.activeTurnId === message.turnId || activeTurn?.providerTurnId === message.turnId || activeTurn?.id === message.turnId)
      && (includeCompletedItem || !(activeTurn?.source === "realtime" && activeTurn.lastMessageItemId === message.itemId));
  }

  app.get<{ Params: { id: string } }>("/api/ai-sessions/:id/active-message", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const message = aiSessionMessageDeltas.activeMessage(request.params.id);
    return { data: { message: message && isActiveMessage(request.params.id, message) ? message : null } };
  });

  app.get<{ Params: { id: string; turnId: string }; Querystring: { revision?: string; resourceMentions?: string; browserTargetMentions?: string; instanceMentions?: string } }>("/api/ai-sessions/:id/turns/:turnId", { errorHandler: (error, _request, reply) => sendAiSessionControlError(reply, error) }, async (request, reply) => {
    const session = aiSessions.conversation(request.params.id);
    if (!session) return reply.code(404).send({ error: { code: "AI_SESSION_NOT_FOUND", message: "AI session not found." } });
    const turn = (session.turns || [])
      .find((candidate) => candidate.id === request.params.turnId || candidate.providerTurnId === request.params.turnId);
    if (!turn) return reply.code(404).send({ error: { code: "AI_SESSION_TURN_NOT_FOUND", message: "AI session Turn not found." } });
    reply.header("Vary", `${AI_SESSION_MENTIONS_HEADER}, ${AI_SESSION_RESOURCE_MENTIONS_HEADER}, ${AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER}, ${AI_SESSION_INSTANCE_MENTIONS_HEADER}`);
    const revision = aiSessionTurnBodyRevision(turn);
    if (request.query.revision === revision) {
      return { data: AiSessionTurnBodyReadSchema.parse({ kind: "not-modified", revision }) };
    }
    const includeLegacyMentions = request.headers[AI_SESSION_MENTIONS_HEADER] === "1";
    const includeResourceMentions = request.headers[AI_SESSION_RESOURCE_MENTIONS_HEADER] === "1" || request.query.resourceMentions === "1";
    const includeBrowserTargetMentions = request.headers[AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER] === "1" || request.query.browserTargetMentions === "1";
    const includeInstanceMentions = request.headers[AI_SESSION_INSTANCE_MENTIONS_HEADER] === "1" || request.query.instanceMentions === "1";
    const body = AiSessionTurnBodySchema.parse({ sessionId: session.id, revision, turn: projectAiSessionTurnMentions(turn, includeLegacyMentions, includeResourceMentions, includeBrowserTargetMentions, includeInstanceMentions) });
    return { data: AiSessionTurnBodyReadSchema.parse({ kind: "updated", revision, body }) };
  });

  app.get<{ Params: { id: string }; Querystring: { tail?: string } }>("/api/ai-sessions/:id/transcript", async (request, reply) => {
    const session = aiSessions.get(request.params.id);
    if (!session?.transcriptPath) {
      return reply.code(404).send({ error: { code: "AI_SESSION_TRANSCRIPT_NOT_FOUND", message: "AI session transcript not found." } });
    }
    try {
      return { data: tailTextFile(session.transcriptPath, Number(request.query.tail) || 200) };
    } catch (error) {
      return reply.code(404).send({ error: { code: "AI_SESSION_TRANSCRIPT_NOT_READABLE", message: error instanceof Error ? error.message : String(error) } });
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/ai-sessions/:id/messages", { bodyLimit: 64 * 1024 * 1024 }, async (request, reply) => {
    const startedAt = performance.now();
    const traceIdHeader = request.headers["x-task-handoff-trace-id"];
    const traceId = Array.isArray(traceIdHeader) ? traceIdHeader[0] : traceIdHeader;
    const finishTiming = (outcome: "completed" | "failed") => {
      const durationMs = performance.now() - startedAt;
      reply.header("server-timing", `instance_action;dur=${durationMs.toFixed(1)}`);
      if (traceId && /^[A-Za-z0-9._:-]{1,128}$/.test(traceId)) reply.header("x-task-handoff-trace-id", traceId);
      request.log.info({ traceId, aiSessionId: request.params.id, outcome, durationMs }, "AI session message action timing");
    };
    try {
      // Compatibility for v0.0.21: accept the prior materialized inline model
      // while newer control-planes send controlled-instance draft handles.
      const referenced = AiSessionMessageRefInputSchema.safeParse(request.body || {});
      const body = referenced.success ? referenced.data : AiSessionMessageInputSchema.parse(request.body || {});
      const draftAttachmentIds = (referenced.success ? referenced.data.attachments : [])
        .filter((attachment) => attachment.source.type === "upload-ref")
        .map((attachment) => attachment.id);
      const attachments: AiSessionMessageAttachment[] = [];
      for (const attachment of body.attachments) {
        if (attachment.source.type !== "upload-ref") attachments.push(AiSessionMessageAttachmentSchema.parse(attachment));
      }
      const result = AiSessionActionResultSchema.parse(await aiSessionController.sendMessage(request.params.id, {
        ...body,
        senderControlPlaneId: aiSessionSenderControlPlaneId(request.headers),
        attachments,
        ...(draftAttachmentIds.length ? {
          draftAttachmentIds,
          draftScopeType: "session",
          draftScopeId: request.params.id,
        } : {}),
      }));
      publishAiSessionSnapshot("control-action");
      finishTiming("completed");
      return { data: projectAiSessionActionResponse(result) };
    } catch (error: unknown) {
      finishTiming("failed");
      return sendAiSessionControlError(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>("/api/ai-sessions/:id/mentions", async (request, reply) => {
    const session = aiSessions.get(request.params.id);
    if (!session) return reply.code(404).send({ error: { code: "AI_SESSION_NOT_FOUND", message: "AI session not found." } });
    try {
      return { data: await aiSessionMentions.catalog(session) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { query?: string } }>("/api/ai-sessions/:id/mentions/resources", async (request, reply) => {
    const session = aiSessions.get(request.params.id);
    if (!session) return reply.code(404).send({ error: { code: "AI_SESSION_NOT_FOUND", message: "AI session not found." } });
    try {
      const { query } = AiSessionResourceMentionQuerySchema.parse(request.query || {});
      return { data: buildResourceMentionCatalog({
        session,
        instanceId,
        appSessions: listAppSessions(),
        query,
      }) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { query?: string } }>("/api/ai-sessions/:id/mentions/browser-targets", async (request, reply) => {
    const session = aiSessions.get(request.params.id);
    if (!session) return reply.code(404).send({ error: { code: "AI_SESSION_NOT_FOUND", message: "AI session not found." } });
    const capability = aiSessionProviders.capabilities().find((provider) => provider.agent === session.agent);
    const mentions = normalizeAiSessionMentionCapabilities(capability);
    if (!mentions.browserTabs || !mentions.references.browserTabs) {
      return reply.code(404).send({
        error: { code: "AI_SESSION_BROWSER_TARGET_MENTIONS_UNSUPPORTED", message: "Browser tab mentions are not supported for this provider." },
      });
    }
    try {
      const { query } = AiSessionBrowserTargetMentionQuerySchema.parse(request.query || {});
      return { data: buildBrowserTargetMentionCatalog({
        sessionId: session.id,
        instanceId,
        pages: browserControl.allPages(),
        query,
      }) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/ai-sessions/:id/mentions/files", async (request, reply) => {
    const session = aiSessions.get(request.params.id);
    if (!session) return reply.code(404).send({ error: { code: "AI_SESSION_NOT_FOUND", message: "AI session not found." } });
    try {
      const input = AiSessionMentionFileSearchInputSchema.parse(request.body || {});
      return { data: await aiSessionMentions.searchFiles(session, input.query) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/ai-sessions/:id/commands", async (request, reply) => {
    const session = aiSessions.get(request.params.id);
    if (!session) return reply.code(404).send({ error: { code: "AI_SESSION_NOT_FOUND", message: "AI session not found." } });
    try {
      const input = AiSessionCommandInputSchema.parse(request.body || {});
      // Compatibility for v0.0.31: the composer exposed rename as a Codex command.
      const result = input.command === "rename"
        ? AiSessionCommandResultSchema.parse({
            command: "rename",
            value: (await sessionTitles.renameAiSession(session.id, {
              title: input.argument || "",
              clientRequestId: `legacy_command_rename_${crypto.randomUUID()}`,
            })).title,
          })
        : AiSessionCommandResultSchema.parse(await codexAppServer.executeCommand(session, input));
      publishAiSessionSnapshot("control-action");
      return { data: result };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { resourceMentions?: string; browserTargetMentions?: string; instanceMentions?: string } }>("/api/ai-sessions/:id/queue", async (request, reply) => {
    const session = aiSessions.get(request.params.id);
    if (!session) {
      return reply.code(404).send({ error: { code: "AI_SESSION_NOT_FOUND", message: "AI session not found." } });
    }
    reply.header("Vary", `${AI_SESSION_MENTIONS_HEADER}, ${AI_SESSION_RESOURCE_MENTIONS_HEADER}, ${AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER}, ${AI_SESSION_INSTANCE_MENTIONS_HEADER}`);
    return { data: projectAiSessionQueueMentions(
      session.queue,
      request.headers[AI_SESSION_MENTIONS_HEADER] === "1",
      request.headers[AI_SESSION_RESOURCE_MENTIONS_HEADER] === "1" || request.query.resourceMentions === "1",
      request.headers[AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER] === "1" || request.query.browserTargetMentions === "1",
      request.headers[AI_SESSION_INSTANCE_MENTIONS_HEADER] === "1" || request.query.instanceMentions === "1",
    ) };
  });

  app.post<{ Params: { id: string; queueId: string } }>("/api/ai-sessions/:id/queue/:queueId/steer", async (request, reply) => {
    try {
      const result = AiSessionActionResultSchema.parse(await aiSessionController.steerQueuedMessage(request.params.id, request.params.queueId));
      publishAiSessionSnapshot("control-action");
      return { data: projectAiSessionActionResponse(result) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Params: { id: string; queueId: string } }>("/api/ai-sessions/:id/queue/:queueId/retry", async (request, reply) => {
    try {
      const session = await aiSessionController.retryQueuedMessage(request.params.id, request.params.queueId);
      publishAiSessionSnapshot("control-action");
      return { data: AiSessionQueueMutationResponseSchema.parse({ sessionId: session.id, queueRevision: session.queue.revision, action: "retry", queueId: request.params.queueId }) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.delete<{ Params: { id: string; queueId: string } }>("/api/ai-sessions/:id/queue/:queueId", async (request, reply) => {
    try {
      const session = await aiSessionController.removeQueuedMessage(request.params.id, request.params.queueId);
      publishAiSessionSnapshot("control-action");
      return { data: AiSessionQueueMutationResponseSchema.parse({ sessionId: session.id, queueRevision: session.queue.revision, action: "remove", queueId: request.params.queueId }) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.patch<{ Params: { id: string; queueId: string }; Body: unknown }>("/api/ai-sessions/:id/queue/:queueId", async (request, reply) => {
    try {
      const body = AiSessionQueueEditInputSchema.parse(request.body || {});
      const retainedAttachmentIds = body.attachments?.flatMap((attachment) => attachment.source.type === "retained" ? [attachment.id] : []) || [];
      const draftAttachmentIds = body.attachments?.flatMap((attachment) => attachment.source.type === "upload-ref" ? [attachment.id] : []) || [];
      const attachments = body.attachments?.flatMap((attachment) => attachment.source.type === "runtime-path"
        ? [AiSessionMessageAttachmentSchema.parse(attachment)]
        : []) || [];
      const session = await aiSessionController.editQueuedMessage(
        request.params.id,
        request.params.queueId,
        body.expectedRevision,
        body.message,
        body.attachments === undefined ? undefined : {
          retainedAttachmentIds,
          attachments,
          draftAttachmentIds,
          draftScopeType: "session",
          draftScopeId: request.params.id,
        },
      );
      publishAiSessionSnapshot("control-action");
      return { data: AiSessionQueueMutationResponseSchema.parse({ sessionId: session.id, queueRevision: session.queue.revision, action: "edit", queueId: request.params.queueId }) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.patch<{ Params: { id: string }; Body: unknown }>("/api/ai-sessions/:id/queue/reorder", async (request, reply) => {
    try {
      const body = AiSessionQueueReorderInputSchema.parse(request.body || {});
      const session = await aiSessionController.reorderQueuedMessages(request.params.id, body.expectedRevision, body.queueIds);
      publishAiSessionSnapshot("control-action");
      return { data: AiSessionQueueMutationResponseSchema.parse({ sessionId: session.id, queueRevision: session.queue.revision, action: "reorder" }) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/ai-sessions/:id/queue/pause", async (request, reply) => {
    try {
      const body = AiSessionQueuePauseInputSchema.parse(request.body || {});
      const session = await aiSessionController.setQueuePaused(request.params.id, body.paused);
      publishAiSessionSnapshot("control-action");
      if (!body.paused) void drainAiSessionQueue(session.id);
      return { data: AiSessionQueueMutationResponseSchema.parse({ sessionId: session.id, queueRevision: session.queue.revision, action: "pause" }) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/ai-sessions/:id/interrupt", async (request, reply) => {
    try {
      internalTriggers.cancel(request.params.id);
      const result = AiSessionActionResultSchema.parse(await aiSessionController.interrupt(request.params.id));
      publishAiSessionSnapshot("control-action");
      return { data: projectAiSessionActionResponse(result) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/ai-sessions/:id/approval", async (request, reply) => {
    try {
      const body = AiSessionApprovalInputSchema.parse(request.body || {});
      const result = AiSessionActionResultSchema.parse(await aiSessionController.resolveApproval(request.params.id, body.decision, body.approvalRequestId));
      publishAiSessionSnapshot("control-action");
      return { data: projectAiSessionActionResponse(result) };
    } catch (error: unknown) {
      return sendAiSessionControlError(reply, error);
    }
  });

  app.get("/api/diagnostics", async () => ({
    data: {
      ...runtimeDiagnostics(storagePaths, noVncRoot, appRuntime),
      sessionStreams: {
        ai: {
          streamId: aiSessionStreamId,
          revision: aiSessionSnapshotRevision,
          retainedEventCount: aiSessionEventHistory.length,
          discoveryUnchanged: streamDiagnostics.aiDiscoveryUnchanged,
          discoveryCorrections: streamDiagnostics.aiDiscoveryCorrections,
          persistence: aiSessions.persistenceSnapshot(),
          messageDeltaCoalescing: {
            windowMs: aiSessionMessageDeltas.windowMs,
            pendingMessageCount: aiSessionMessageDeltas.pendingCount,
            ...aiSessionMessageDeltas.diagnostics(),
          },
        },
        app: {
          streamId: appSessionStreamId,
          revision: appSessionSnapshotRevision,
          retainedEventCount: appSessionEventHistory.length,
          unchangedRefreshes: streamDiagnostics.appUnchanged,
        },
      },
    },
  }));

  app.get("/api/apps/catalog", async () => ({
    data: appRuntime.catalog(),
  }));

  app.get("/api/apps/management", async () => ({
    data: await appManagement.refreshSnapshot(),
  }));

  const appManagementError = (reply: { code: (statusCode: number) => { send: (payload: unknown) => unknown } }, error: unknown) => {
    if (error instanceof z.ZodError) {
      return reply.code(400).send({ error: { code: "app_management_input_invalid", message: appLaunchInvalidMessage(error) } });
    }
    if (error instanceof AppManagementRequestError) {
      return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } });
    }
    return reply.code(500).send({ error: { code: "app_management_failed", message: error instanceof Error ? error.message : String(error) } });
  };

  const installEnvironmentError = (reply: { code: (statusCode: number) => { send: (payload: unknown) => unknown } }, error: unknown) => {
    if (error instanceof z.ZodError) {
      return reply.code(400).send({ error: { code: "install_sources_input_invalid", message: appLaunchInvalidMessage(error) } });
    }
    if (error instanceof AppInstallEnvironmentError) {
      return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
    }
    return reply.code(500).send({ error: { code: "install_environment_failed", message: error instanceof Error ? error.message : String(error) } });
  };

  app.get("/api/apps/install-environment", async () => ({
    data: installEnvironment.snapshot(),
  }));

  app.put<{ Body: unknown }>("/api/apps/install-environment", async (request, reply) => {
    try {
      const input = AppInstallSourceUpdateSchema.parse(request.body || {});
      const environment = installEnvironment.update(input);
      appManagement.refreshUpdateSources();
      return { data: { environment } };
    } catch (error) {
      return installEnvironmentError(reply, error);
    }
  });

  app.post("/api/apps/install-environment/test", async (_request, reply) => {
    try {
      return { data: await installEnvironment.testSources() };
    } catch (error) {
      return installEnvironmentError(reply, error);
    }
  });

  app.post("/api/apps/install-environment/prepare", async (_request, reply) => {
    try {
      const input = AppInstallEnvironmentPrepareRequestSchema.parse(_request.body || {});
      const environment = await installEnvironment.prepareNodeToolchain(input);
      appManagement.refreshUpdateSources();
      return { data: { environment } };
    } catch (error) {
      return installEnvironmentError(reply, error);
    }
  });

  app.post<{ Params: { appId: string }; Body: unknown }>("/api/apps/:appId/install", async (request, reply) => {
    try {
      const input = AppManagementOperationRequestSchema.parse(request.body || {});
      await appManagement.refreshSnapshot();
      return reply.code(202).send({ data: { job: appManagement.request(request.params.appId, "install", input.requestId, input.targetVersion) } });
    } catch (error) {
      return appManagementError(reply, error);
    }
  });

  app.post<{ Params: { appId: string }; Body: unknown }>("/api/apps/:appId/uninstall", async (request, reply) => {
    try {
      const input = AppManagementOperationRequestSchema.parse(request.body || {});
      await appManagement.refreshSnapshot();
      return reply.code(202).send({ data: { job: appManagement.request(request.params.appId, "uninstall", input.requestId, input.targetVersion) } });
    } catch (error) {
      return appManagementError(reply, error);
    }
  });

  app.post<{ Params: { appId: string }; Body: unknown }>("/api/apps/:appId/update", async (request, reply) => {
    try {
      const input = AppManagementOperationRequestSchema.parse(request.body || {});
      await appManagement.refreshSnapshot();
      return reply.code(202).send({ data: { job: appManagement.request(request.params.appId, "update", input.requestId, input.targetVersion) } });
    } catch (error) {
      return appManagementError(reply, error);
    }
  });

  app.post<{ Params: { appId: string }; Body: unknown }>("/api/apps/:appId/update-check", async (request, reply) => {
    try {
      AppManagementOperationRequestSchema.parse(request.body || {});
      await appManagement.refreshSnapshot();
      return { data: { check: await appManagement.checkForUpdate(request.params.appId) } };
    } catch (error) {
      return appManagementError(reply, error);
    }
  });

  app.get<{ Params: { jobId: string } }>("/api/apps/jobs/:jobId", async (request, reply) => {
    try {
      return { data: { job: appManagement.getJob(request.params.jobId) } };
    } catch (error) {
      return appManagementError(reply, error);
    }
  });

  app.put<{ Body: unknown }>("/api/internal/model-environment", nodeAgentApiRoute({
    code: "MANAGED_MODEL_ENVIRONMENT_FORBIDDEN",
    message: "Instance registration token is required.",
  }), async (request) => {
    const next = ManagedModelEnvironmentSchema.parse(request.body || {});
    for (const key of MANAGED_MODEL_ENV_KEYS) {
      if (key !== "CODEX_HOME") delete managedModelEnv[key];
    }
    Object.assign(managedModelEnv, next);
    const codex = applyManagedCodexModelConfig(managedModelEnv, privateModelCatalog, codexManagedSettings, codexModelConfigOptions);
    const claude = applyManagedClaudeModelConfig(managedModelEnv);
    replaceManagedAppEnvironment();
    return { data: {
      applied: true,
      codexAuthConfigured: Boolean(next.OPENAI_API_KEY),
      claudeAuthConfigured: Boolean(next.ANTHROPIC_API_KEY),
      configUpdated: codex.applied || claude.applied,
    } };
  });

  app.put<{ Body: unknown }>("/api/internal/node-agent-connection", nodeAgentApiRoute({
    code: "NODE_AGENT_CONNECTION_UPDATE_FORBIDDEN",
    message: "Instance registration token is required.",
    requireControlled: true,
  }), async (request, reply) => {
    const parsed = UpdateControlledInstanceNodeAgentConnectionSchema.safeParse(request.body || {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: "NODE_AGENT_CONNECTION_UPDATE_INVALID",
          message: parsed.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; "),
        },
      });
    }
    const input = parsed.data;
    return { data: { applied: true, nodeAgentUrl: nodeAgentClient.updateNodeAgentUrl(input.nodeAgentUrl) } };
  });

  app.put<{ Body: unknown }>("/api/internal/model-catalog", nodeAgentApiRoute({
    code: "MANAGED_MODEL_CATALOG_FORBIDDEN",
    message: "Instance registration token is required.",
  }), async (request) => {
    privateModelCatalog = ControlledPrivateModelCatalogSchema.parse(request.body);
    privateModelCatalogSource = "live-sync";
    privateModelCatalogLoadedAt = new Date().toISOString();
    for (const key of Object.keys(managedModelEnv)) {
      if (key.startsWith("TASK_HANDOFF_CODEX_PROVIDER_")) delete managedModelEnv[key];
    }
    codexManagedConfig = applyManagedCodexModelConfig(managedModelEnv, privateModelCatalog, codexManagedSettings, codexModelConfigOptions);
    Object.assign(managedModelEnv, codexManagedConfig.providerEnvironment || {});
    replaceManagedAppEnvironment();
    return { data: { applied: true, configUpdated: codexManagedConfig.applied } };
  });

  // Diagnostic read of the catalog this runtime actually holds in memory. Keys
  // are never projected: comparing identities is enough to detect divergence
  // between the node-agent assignment and the running instance.
  app.get("/api/internal/model-catalog", nodeAgentApiRoute({
    code: "MANAGED_MODEL_CATALOG_FORBIDDEN",
    message: "Instance registration token is required.",
  }), async () => ({
    data: {
      source: privateModelCatalogSource,
      loadedAt: privateModelCatalogLoadedAt || null,
      catalog: privateModelCatalog ? summarizeInstancePrivateModelCatalog(privateModelCatalog) : null,
    },
  }));

  app.put<{ Body: unknown }>("/api/internal/opencode-settings", nodeAgentApiRoute({
    code: "OPENCODE_SETTINGS_FORBIDDEN",
    message: "Instance registration token is required.",
  }), async (request, reply) => {
    const settings = z.object({ briefToolUpdates: z.boolean() }).safeParse(request.body);
    if (!settings.success) return reply.code(400).send({ error: {
      code: "OPENCODE_SETTINGS_INVALID", message: "briefToolUpdates must be a boolean.",
    } });
    openCode.setBriefToolUpdates(settings.data.briefToolUpdates);
    return { data: { applied: true } };
  });

  app.put<{ Body: unknown }>("/api/internal/codex-settings", nodeAgentApiRoute({
    code: "CODEX_SETTINGS_FORBIDDEN",
    message: "Instance registration token is required.",
  }), async (request) => {
    codexManagedSettings = CodexInstanceSettingsSchema.parse(request.body || {});
    codexManagedConfig = applyManagedCodexModelConfig(managedModelEnv, privateModelCatalog, codexManagedSettings, codexModelConfigOptions);
    const defaults = codexThreadStartDefaults(codexBuiltinProviderRuntime.state().enabled, codexManagedConfig);
    threadStartDefaults.model = defaults.model;
    threadStartDefaults.modelProvider = defaults.modelProvider;
    return { data: { applied: true, configUpdated: codexManagedConfig.applied } };
  });

  const codexBuiltinProviderRoute = nodeAgentApiRoute({
    code: "CODEX_BUILTIN_PROVIDER_FORBIDDEN",
    message: "Instance registration token is required.",
  });
  const sendCodexBuiltinProviderError = (reply: any, error: unknown) => {
    const record = error && typeof error === "object" ? error as Record<string, unknown> : {};
    return reply.code(typeof record.statusCode === "number" ? record.statusCode : 500).send({
      error: {
        code: typeof record.code === "string" ? record.code : "CODEX_BUILTIN_PROVIDER_FAILED",
        message: error instanceof Error ? error.message : "Codex built-in provider update failed.",
      },
    });
  };
  app.get("/api/internal/codex-builtin-provider", codexBuiltinProviderRoute, async () => ({
    data: codexBuiltinProviderRuntime.state(),
  }));
  app.put<{ Body: unknown }>("/api/internal/codex-builtin-provider", codexBuiltinProviderRoute, async (request, reply) => {
    const parsed = z.object({ enabled: z.boolean() }).safeParse(request.body || {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: "CODEX_BUILTIN_PROVIDER_INVALID",
          message: "Codex built-in provider settings are invalid.",
        },
      });
    }
    try {
      return { data: await codexBuiltinProviderRuntime.updateDesired(parsed.data.enabled) };
    } catch (error) {
      return sendCodexBuiltinProviderError(reply, error);
    }
  });
  app.post("/api/internal/codex-builtin-provider/apply", codexBuiltinProviderRoute, async (_request, reply) => {
    try {
      return { data: await codexBuiltinProviderRuntime.applyPendingRestart() };
    } catch (error) {
      return sendCodexBuiltinProviderError(reply, error);
    }
  });

  const configSyncProject = async (expected?: ConfigSyncRequest["expectedPrimaryFolder"]): Promise<ConfigSyncOptions> =>
    process.env.TASK_HANDOFF_CONTROL_MODE === "controlled" && process.env.TASK_HANDOFF_RUNTIME_KIND === "local"
      ? { projectRoot: await nodeAgentClient.configSyncRoot(expected) } : {};

  const configSyncRuntimeOptions = (): ConfigSyncOptions => {
    let browserProfiles: ConfigSyncOptions["browserProfiles"] = [];
    try {
      browserProfiles = appRuntime.appProfiles("chromium").map((profile) => ({
        id: profile.id,
        name: profile.name,
        directory: profile.directory,
        isDefault: profile.isDefault,
      }));
    } catch {
      browserProfiles = [];
    }
    return {
      browserProfiles,
      assertProfileIdle: (profileId) => appRuntime.assertAppProfileIdle("chromium", profileId),
    };
  };

  app.get("/api/config-sync/presets", async () => ({
    data: configSyncPresets(configSyncRuntimeOptions()),
  }));

  app.get("/api/config-sync/programs", async () => ({
    data: configSyncPrograms(),
  }));

  app.get<{ Querystring: unknown }>("/api/config-sync/folders", async (request, reply) => {
    const query = z.object({
      path: z.string().trim().max(1000).optional(),
      depth: z.coerce.number().int().min(0).max(2).default(0),
    }).parse(request.query || {});
    try {
      return { data: listConfigSyncFolders(query.path, query.depth, await configSyncProject()) };
    } catch (error: unknown) {
      const record = error && typeof error === "object" ? error as Record<string, unknown> : {};
      return reply.code(typeof record.statusCode === "number" ? record.statusCode : 500).send({
        error: {
          code: typeof record.code === "string" ? record.code : "CONFIG_SYNC_FOLDER_LIST_FAILED",
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  });

  app.post<{ Body: unknown }>("/api/config-sync", async (request, reply) => {
    try {
      const input = ConfigSyncRequestSchema.parse(request.body || {});
      const result = runConfigSyncBatch(input, { ...configSyncRuntimeOptions(), ...await configSyncProject(input.expectedPrimaryFolder) });
      if (input.direction === "import") {
        if (input.programIds.includes("codex")) applyManagedCodexModelConfig(managedModelEnv, privateModelCatalog, codexManagedSettings, codexModelConfigOptions);
        if (input.programIds.includes("claude")) applyManagedClaudeModelConfig(managedModelEnv);
      }
      return { data: result };
    } catch (error: unknown) {
      const record = error && typeof error === "object" ? error as Record<string, unknown> : {};
      return reply.code(typeof record.statusCode === "number" ? record.statusCode : 500).send({
        error: {
          code: typeof record.code === "string" ? record.code : "CONFIG_SYNC_FAILED",
          message: error instanceof Error ? error.message : String(error),
          ...(record.details && typeof record.details === "object" && !Array.isArray(record.details) ? { details: record.details } : {}),
        },
      });
    }
  });

  app.post<{ Params: { direction: "import" | "export"; preset: string } }>("/api/config-sync/:direction/:preset", async (request, reply) => {
    const direction = request.params.direction;
    if (direction !== "import" && direction !== "export") {
      return reply.code(400).send({ error: { code: "CONFIG_SYNC_DIRECTION_INVALID", message: "Config sync direction must be import or export." } });
    }
    try {
      const body = ConfigSyncLegacyRequestSchema.parse(request.body || {});
      const result = runConfigSync(direction, request.params.preset, body.preset, { ...configSyncRuntimeOptions(), ...await configSyncProject() });
      if (direction === "import" && request.params.preset === "codex") {
        applyManagedCodexModelConfig(managedModelEnv, privateModelCatalog, codexManagedSettings, codexModelConfigOptions);
      }
      if (direction === "import" && request.params.preset === "claude") {
        applyManagedClaudeModelConfig(managedModelEnv);
      }
      return { data: result };
    } catch (error: unknown) {
      const record = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
      return reply.code(typeof record.statusCode === "number" ? record.statusCode : 500).send({
        error: {
          code: typeof record.code === "string" ? record.code : "CONFIG_SYNC_FAILED",
          message: error instanceof Error ? error.message : String(error),
          ...(record.details && typeof record.details === "object" && !Array.isArray(record.details) ? { details: record.details } : {}),
        },
      });
    }
  });

  app.get("/api/apps/catalog/custom", async (_request, reply) => {
    const custom = appRuntime.customCatalog();
    if (custom.error || !custom.data) {
      return reply.code(400).send({ error: custom.error || { code: "APP_CATALOG_INVALID", message: "Custom app catalog is invalid." } });
    }
    return { data: custom.data };
  });

  app.patch<{ Body: { items?: AppCatalogItem[] } }>("/api/apps/catalog/custom", async (request, reply) => {
    try {
      return { data: appRuntime.saveCustomCatalog(request.body?.items || []) };
    } catch (error: unknown) {
      return reply.code(400).send({ error: { code: "APP_CATALOG_INVALID", message: error instanceof Error ? error.message : String(error) } });
    }
  });

  app.get<{ Querystring: { streamId?: string; sinceRevision?: string } }>("/api/apps/sessions", async (request, reply) => {
    if (request.query.sinceRevision !== undefined) {
      const sinceRevision = Number(request.query.sinceRevision);
      if (!Number.isInteger(sinceRevision) || sinceRevision < 0) {
        return reply.code(400).send({ error: { code: "APP_SESSION_DELTA_INVALID", message: "sinceRevision must be a non-negative integer." } });
      }
      if (!request.query.streamId) return reply.code(400).send({ error: { code: "APP_SESSION_DELTA_INVALID", message: "streamId is required with sinceRevision." } });
      return { data: appSessionDeltaSince(request.query.streamId, sinceRevision) };
    }
    return { data: {
      streamId: appSessionStreamId,
      revision: appSessionSnapshotRevision,
      lastEventAt: appSessionEventHistory.at(-1)?.payload.meta.generatedAt || startedAt,
      snapshot: activeAppSessionsSnapshotFromRecords(appRuntime.listSessions() as unknown as Array<Record<string, unknown>>),
    } };
  });

  app.get("/api/apps/sessions/state", async () => ({
    data: {
      streamId: appSessionStreamId,
      revision: appSessionSnapshotRevision,
      lastEventAt: appSessionEventHistory.at(-1)?.payload.meta.generatedAt || startedAt,
      snapshot: activeAppSessionsSnapshotFromRecords(appRuntime.listSessions() as unknown as Array<Record<string, unknown>>),
    },
  }));

  app.post<{ Body: AppLaunchRequestBody }>("/api/apps/sessions", async (request, reply) => {
    try {
      const launch = appLaunchRequest(request.body);
      return { data: appRuntime.start(launch.appId, launch.options) };
    } catch (error: unknown) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "APP_LAUNCH_FAILED";
      return reply.code(appRuntimeErrorStatus(code)).send(appRuntimeErrorPayload(error, "APP_LAUNCH_INVALID"));
    }
  });

  app.get<{ Params: { appId: string } }>("/api/apps/:appId/profiles", async (request, reply) => {
    try {
      return { data: AppProfileListSchema.parse(await appRuntime.listAppProfiles(request.params.appId)) };
    } catch (error: unknown) {
      return reply.code(appRuntimeErrorStatus(error && typeof error === "object" && "code" in error ? String(error.code) : "APP_PROFILES_FAILED"))
        .send(appRuntimeErrorPayload(error, "APP_PROFILES_FAILED"));
    }
  });

  app.post<{ Params: { appId: string }; Body: unknown }>("/api/apps/:appId/profiles", async (request, reply) => {
    try {
      const input = AppProfileCreateInputSchema.parse(request.body || {});
      return { data: AppProfileSchema.parse(appRuntime.createAppProfile(request.params.appId, input.name)) };
    } catch (error: unknown) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "APP_PROFILE_CREATE_FAILED";
      return reply.code(appRuntimeErrorStatus(code)).send(appRuntimeErrorPayload(error, "APP_PROFILE_CREATE_FAILED"));
    }
  });

  app.patch<{ Params: { appId: string; profileId: string }; Body: unknown }>("/api/apps/:appId/profiles/:profileId", async (request, reply) => {
    try {
      const input = AppProfileRenameInputSchema.parse(request.body || {});
      return { data: AppProfileSchema.parse(appRuntime.renameAppProfile(request.params.appId, request.params.profileId, input.name)) };
    } catch (error: unknown) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "APP_PROFILE_RENAME_FAILED";
      return reply.code(appRuntimeErrorStatus(code)).send(appRuntimeErrorPayload(error, "APP_PROFILE_RENAME_FAILED"));
    }
  });

  app.post<{ Params: { appId: string; profileId: string } }>("/api/apps/:appId/profiles/:profileId/default", async (request, reply) => {
    try {
      return { data: AppProfileSchema.parse(appRuntime.setDefaultAppProfile(request.params.appId, request.params.profileId)) };
    } catch (error: unknown) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "APP_PROFILE_DEFAULT_FAILED";
      return reply.code(appRuntimeErrorStatus(code)).send(appRuntimeErrorPayload(error, "APP_PROFILE_DEFAULT_FAILED"));
    }
  });

  app.delete<{ Params: { appId: string; profileId: string } }>("/api/apps/:appId/profiles/:profileId", async (request, reply) => {
    try {
      appRuntime.removeAppProfile(request.params.appId, request.params.profileId);
      return { data: { removed: true } };
    } catch (error: unknown) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "APP_PROFILE_DELETE_FAILED";
      return reply.code(appRuntimeErrorStatus(code)).send(appRuntimeErrorPayload(error, "APP_PROFILE_DELETE_FAILED"));
    }
  });

  app.get<{ Params: { id: string } }>("/api/apps/sessions/:id", async (request, reply) => {
    const session = appRuntime.getSession(request.params.id);
    if (!session) {
      return reply.code(404).send({ error: { code: "APP_SESSION_NOT_FOUND", message: "App session not found." } });
    }
    return { data: session };
  });

  app.patch<{ Params: { id: string }; Body: unknown }>("/api/apps/sessions/:id", async (request, reply) => {
    try {
      const { title } = AppSessionRenameSchema.parse(request.body || {});
      // Compatibility for v0.0.31: preserve the AppSession PATCH response while
      // routing linked sessions through the shared title coordinator.
      return { data: await sessionTitles.renameAppSession(request.params.id, title) };
    } catch (error: unknown) {
      if (error instanceof z.ZodError) {
        return reply.code(400).send({ error: { code: "APP_SESSION_UPDATE_INVALID", message: appLaunchInvalidMessage(error) } });
      }
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "APP_SESSION_UPDATE_FAILED";
      return reply.code(code === "APP_SESSION_NOT_FOUND" ? 404 : 400).send({ error: { code, message: error instanceof Error ? error.message : String(error) } });
    }
  });

  app.post<{ Params: { id: string } }>("/api/apps/sessions/:id/stop", async (request, reply) => {
    try {
      const closed = await aiSessionClose.closeForAppSession(request.params.id);
      if (closed) {
        publishAiSessionSnapshot("control-action");
      }
      const session = closed
        ? appRuntime.getSession(request.params.id)
        : appRuntime.stop(request.params.id);
      return { data: AppSessionRecordSchema.parse(session) };
    } catch (error: unknown) {
      return reply.code(404).send({ error: { code: "APP_SESSION_NOT_FOUND", message: error instanceof Error ? error.message : String(error) } });
    }
  });

  app.post<{ Params: { id: string } }>("/api/apps/sessions/:id/restart", async (request, reply) => {
    try {
      return { data: appRuntime.restart(request.params.id) };
    } catch (error: unknown) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "APP_RESTART_FAILED";
      return reply.code(code === "APP_SESSION_NOT_FOUND" ? 404 : 400).send({ error: { code, message: error instanceof Error ? error.message : String(error) } });
    }
  });

  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>("/api/apps/sessions/:id/display", async (request, reply) => {
    try {
      return { data: appRuntime.resizeDisplay(request.params.id, AppDisplaySchema.parse(request.body || {})) };
    } catch (error: unknown) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "APP_DISPLAY_RESIZE_FAILED";
      if (error instanceof z.ZodError) {
        return reply.code(400).send({ error: { code: "APP_DISPLAY_INVALID", message: appLaunchInvalidMessage(error) } });
      }
      return reply.code(code === "APP_DISPLAY_NOT_FOUND" ? 404 : 400).send({ error: { code, message: error instanceof Error ? error.message : String(error) } });
    }
  });

  app.delete<{ Params: { id: string } }>("/api/apps/sessions/:id", async (request, reply) => {
    try {
      return { data: await appRuntime.delete(request.params.id) };
    } catch (error: unknown) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "APP_DELETE_FAILED";
      return reply.code(code === "APP_SESSION_NOT_FOUND" ? 404 : 400).send({ error: { code, message: error instanceof Error ? error.message : String(error) } });
    }
  });

  app.get<{ Params: { id: string }; Querystring: { maxBytes?: string } }>("/api/apps/sessions/:id/logs", async (request, reply) => {
    try {
      const requestedMaxBytes = Number(request.query.maxBytes || 64 * 1024);
      const maxBytes = Number.isFinite(requestedMaxBytes) ? Math.min(Math.max(1024, requestedMaxBytes), 512 * 1024) : 64 * 1024;
      return { data: appRuntime.readLogs(request.params.id, maxBytes) };
    } catch (error: unknown) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "APP_LOGS_FAILED";
      return reply.code(code === "APP_SESSION_NOT_FOUND" ? 404 : 400).send({ error: { code, message: error instanceof Error ? error.message : String(error) } });
    }
  });

  app.get<{ Params: { id: string }; Querystring: { tail?: string } }>("/api/apps/sessions/:id/terminal-snapshot", async (request, reply) => {
    try {
      const { tail } = AiSessionTerminalSnapshotQuerySchema.parse(request.query || {});
      const snapshot = appRuntime.terminalSnapshot(request.params.id, {
        tailLines: tail,
        maxBytes: AI_SESSION_TERMINAL_SNAPSHOT_MAX_BYTES,
      });
      const data = AiSessionTerminalSnapshotSchema.parse({
        instanceId,
        appSessionId: request.params.id,
        title: snapshot.title,
        status: snapshot.status,
        ...(snapshot.cwd ? { cwd: snapshot.cwd } : {}),
        content: snapshot.content,
        requestedLines: tail,
        lineCount: snapshot.lineCount,
        columnCount: snapshot.columnCount,
        byteCount: Buffer.byteLength(snapshot.content, "utf8"),
        truncated: snapshot.truncated,
        capturedAt: new Date().toISOString(),
      });
      return reply.header("Cache-Control", "no-store").send({ data });
    } catch (error: unknown) {
      if (error instanceof z.ZodError) {
        return reply.code(400).send({ error: { code: "APP_TERMINAL_SNAPSHOT_INVALID", message: appLaunchInvalidMessage(error) } });
      }
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "APP_TERMINAL_SNAPSHOT_FAILED";
      const statusCode = code === "APP_SESSION_NOT_FOUND" ? 404 : code === "APP_TERMINAL_SNAPSHOT_UNAVAILABLE" ? 409 : 400;
      return reply.code(statusCode).send({ error: { code, message: error instanceof Error ? error.message : String(error) } });
    }
  });

  app.post<{ Params: { id: string } }>("/api/apps/sessions/:id/terminal-input", async (request, reply) => {
    const input = AppTerminalInputSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: { code: "APP_TERMINAL_INPUT_INVALID", message: "Invalid terminal input." } });
    try {
      appRuntime.terminalInput(request.params.id, input.data.data);
      return { data: { accepted: true } };
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      if (code === "APP_SESSION_NOT_FOUND" || code === "APP_TERMINAL_INPUT_UNAVAILABLE") {
        return reply.code(code === "APP_SESSION_NOT_FOUND" ? 404 : 409).send({ error: { code, message: error instanceof Error ? error.message : "Terminal unavailable." } });
      }
      return reply.code(500).send({ error: { code: "APP_TERMINAL_INPUT_FAILED", message: "Terminal write failed." } });
    }
  });

  app.get<{ Params: { id: string } }>("/api/apps/sessions/:id/screenshot", async (request, reply) => {
    try {
      const image = appRuntime.screenshot(request.params.id);
      return reply.header("Cache-Control", "no-store").type("image/png").send(image);
    } catch (error: unknown) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "APP_SCREENSHOT_FAILED";
      const statusCode = code === "APP_SESSION_NOT_FOUND" ? 404 : code === "APP_SCREENSHOT_UNAVAILABLE" ? 409 : 400;
      return reply.code(statusCode).send({ error: { code, message: error instanceof Error ? error.message : String(error) } });
    }
  });

  app.get<{ Params: { id: string } }>("/api/apps/sessions/:id/snapshot", async (request, reply) => {
    try {
      const image = appRuntime.screenshot(request.params.id);
      return reply.header("Cache-Control", "no-store").type("image/png").send(image);
    } catch (error: unknown) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "APP_SNAPSHOT_FAILED";
      const statusCode = code === "APP_SESSION_NOT_FOUND" ? 404 : code === "APP_SCREENSHOT_UNAVAILABLE" ? 409 : 400;
      return reply.code(statusCode).send({ error: { code, message: error instanceof Error ? error.message : String(error) } });
    }
  });

  app.get<{ Params: { id: string } }>("/api/apps/sessions/:id/automation", async (request, reply) => {
    try {
      return { data: await appRuntime.automationStatus(request.params.id) };
    } catch (error: unknown) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "APP_AUTOMATION_FAILED";
      const statusCode = code === "APP_SESSION_NOT_FOUND" ? 404 : code === "APP_AUTOMATION_UNAVAILABLE" ? 409 : 400;
      return reply.code(statusCode).send({ error: { code, message: error instanceof Error ? error.message : String(error) } });
    }
  });

  app.get<{ Params: { id: string } }>("/api/apps/sessions/:id/tty", { websocket: true }, (socket, request) => {
    appRuntime.attachTty(request.params.id, socket);
  });

  app.get<{ Params: { id: string } }>("/api/apps/sessions/:id/vnc", { websocket: true }, (socket, request) => {
    const target = appRuntime.vncTarget(request.params.id);
    if (!target) {
      socket.send(JSON.stringify({ error: { code: "VNC_SESSION_NOT_FOUND", message: "VNC session not found." } }), { compress: false });
      socket.close();
      return;
    }
    const upstream = net.connect(target.port, target.host);
    upstream.on("data", (chunk) => {
      if (socket.readyState === socket.OPEN) {
        socket.send(chunk, { binary: true, compress: false });
      }
    });
    upstream.on("close", () => socket.close());
    upstream.on("error", () => socket.close());
    socket.on("message", (message) => {
      upstream.write(websocketMessageToBuffer(message));
    });
    socket.on("close", () => upstream.destroy());
  });

  app.get("/api/browser-tunnel", { websocket: true }, (socket) => {
    attachBrowserTunnel(socket as any);
  });

  const webSocketProxyHandler = (socket: { send: (data: unknown, options?: { binary?: boolean; compress?: boolean }) => void; close: () => void; on: (event: "message" | "close" | "error", listener: (message?: unknown, isBinary?: boolean) => void) => void; readyState: number; OPEN: number }, request: { params: { id: string }; raw: { url?: string }; headers: http.IncomingHttpHeaders }) => {
    const target = appRuntime.webTarget(request.params.id);
    if (!target) {
      socket.send(JSON.stringify({ error: { code: "WEB_SESSION_NOT_FOUND", message: "Web session not found." } }));
      socket.close();
      return;
    }
    const upstreamOrigin = `http://${target.host}:${target.port}`;
    const extraHeaders = appRuntime.getSession(request.params.id)?.vnc?.backend === "kasmvnc"
      ? {
          authorization: kasmVncAuthorizationHeader(),
          origin: upstreamOrigin,
          "sec-websocket-origin": request.headers.origin || upstreamOrigin,
        }
      : { origin: upstreamOrigin };
    const startedAt = Date.now();
    const upstreamUrl = `ws://${target.host}:${target.port}${proxyPath(request.params.id, request.raw.url)}`;
    const upstreamProtocols = proxyWebSocketProtocols(request.headers) || (appRuntime.getSession(request.params.id)?.vnc?.backend === "kasmvnc" ? ["binary"] : undefined);

    const connect = () => {
      if (socket.readyState !== socket.OPEN) {
        return;
      }
      const upstream = new WebSocketClient(upstreamUrl, upstreamProtocols, {
        headers: proxyWebSocketHeaders(request.headers, target.host, target.port, extraHeaders),
        perMessageDeflate: false,
      });
      bridgeWebSockets(socket, upstream, {
        onUpstreamCloseBeforeOpen: () => {
          if (Date.now() - startedAt < WEB_PROXY_STARTUP_RETRY_MS) {
            void sleep(WEB_PROXY_STARTUP_RETRY_INTERVAL_MS).then(connect);
            return true;
          }
          return false;
        },
        onUpstreamErrorBeforeOpen: (error) => isRetryableWebProxyError(error),
      });
    };
    connect();
  };

  const webProxyHandler = async (request: { params: { id: string }; raw: http.IncomingMessage; method: string; headers: http.IncomingHttpHeaders; body?: unknown }, reply: { raw: http.ServerResponse; hijack: () => void; code: (statusCode: number) => { send: (payload: unknown) => unknown } }) => {
    const target = appRuntime.webTarget(request.params.id);
    if (!target) {
      return sendProxyError(reply, "WEB_SESSION_NOT_FOUND", "Web session not found.", 404);
    }
    const isKasmVnc = appRuntime.getSession(request.params.id)?.vnc?.backend === "kasmvnc";
    const extraHeaders = isKasmVnc ? { authorization: kasmVncAuthorizationHeader() } : {};
    reply.hijack();
    const requestBody = normalizeProxyRequestBody(request.body);
    const canRetry = requestBody !== undefined || request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS";
    const startedAt = Date.now();
    const upstreamBase = `http://${target.host}:${target.port}`;
    const upstreamUrl = new URL(proxyPath(request.params.id, request.raw.url), `${upstreamBase}/`).toString();
    for (;;) {
      try {
        const response = await proxyFetch(upstreamBase, upstreamUrl, proxyRequestInit({
          method: request.method,
          headers: proxyHeaders(request.headers, target.host, target.port, extraHeaders),
          requestBody,
          rawRequest: request.raw,
          streamRawRequest: requestBody === undefined && !canRetry,
        }));
        const headers = fetchHeadersToNode(response.headers);
        if (request.method !== "HEAD" && isKasmVnc && shouldThemeKasmVncResponse(headers)) {
          const themedBody = Buffer.from(themeKasmVncResponseBody(Buffer.from(await response.arrayBuffer()), headers), "utf8");
          const outgoingHeaders = { ...headers, "content-length": String(themedBody.byteLength) };
          delete outgoingHeaders.etag;
          reply.raw.writeHead(response.status || 502, response.statusText, outgoingHeaders);
          reply.raw.end(themedBody);
          break;
        }
        reply.raw.writeHead(response.status || 502, response.statusText, fetchHeadersToOutgoing(response.headers));
        if (!response.body || request.method === "HEAD") {
          reply.raw.end();
          break;
        }
        await pipeline(readableFromWebStream(response.body), reply.raw);
        break;
      } catch (error) {
        if (canRetry && isRetryableWebProxyError(error) && Date.now() - startedAt < WEB_PROXY_STARTUP_RETRY_MS) {
          await sleep(WEB_PROXY_STARTUP_RETRY_INTERVAL_MS);
          continue;
        }
        if (reply.raw.headersSent || reply.raw.destroyed) {
          if (!reply.raw.destroyed) {
            reply.raw.destroy(error instanceof Error ? error : undefined);
          }
          break;
        }
        if (!reply.raw.headersSent) {
          reply.raw.writeHead(502, { "content-type": "application/json" });
        }
        reply.raw.end(JSON.stringify({ error: { code: "WEB_PROXY_FAILED", message: error instanceof Error ? error.message : String(error) } }));
        break;
      }
    }
    return reply;
  };

  app.route<{ Params: { id: string } }>({
    method: "GET",
    url: "/api/apps/sessions/:id/web/*",
    wsHandler: webSocketProxyHandler,
    handler: webProxyHandler,
  });

  for (const method of ["DELETE", "OPTIONS", "PATCH", "POST", "PUT"] as const) {
    app.route<{ Params: { id: string } }>({
      method,
      url: "/api/apps/sessions/:id/web/*",
      bodyLimit: 64 * 1024 * 1024,
      handler: webProxyHandler,
    });
  }

  app.get<{ Params: { id: string }; Querystring: { resize?: string } }>("/api/apps/sessions/:id/novnc/vnc.html", async (request, reply) => {
    const session = appRuntime.getSession(request.params.id);
    if (!session?.vnc) {
      return reply.code(404).send({ error: { code: "VNC_SESSION_NOT_FOUND", message: "VNC session not found." } });
    }
    const resize = request.query.resize === "remote" ? "remote" : "scale";
    const params = new URLSearchParams({
      path: session.vnc.webPath.replace(/^\//, ""),
      autoconnect: "1",
      resize,
    });
    return reply.redirect(`/api/novnc/vnc.html?${params.toString()}`);
  });

  app.setNotFoundHandler(async (request, reply) => {
    if (request.url.startsWith("/api/")) {
      return reply.code(404).send({ error: { code: "NOT_FOUND", message: "Not found." } });
    }
    const indexPath = path.join(staticDir, "index.html");
    if (fs.existsSync(indexPath)) {
      return reply.type("text/html").send(fs.readFileSync(indexPath, "utf8"));
    }
    return reply.type("text/plain").send("TaskHandoff Web UI has not been built yet. Run pnpm web:build.");
  });

  return app;
}

export async function runWebServer(options: Partial<RunWebServerOptions> = {}) {
  installLogStreamErrorHandlers();
  const host = options.host || process.env.TASK_HANDOFF_WEB_HOST || "127.0.0.1";
  const port = Number(options.port || process.env.TASK_HANDOFF_WEB_PORT || 8080);
  const localLock = process.env.TASK_HANDOFF_CONTROL_MODE === "controlled" && process.env.TASK_HANDOFF_RUNTIME_KIND === "local"
    ? acquireLocalControlledInstanceLock({
        instanceId: process.env.TASK_HANDOFF_INSTANCE_ID || "unknown",
        dataDir: process.env.TASK_HANDOFF_DATA_DIR,
        host,
        port,
      }, process.env.TASK_HANDOFF_LOCAL_CONTROLLED_INSTANCE_LOCK_PATH)
    : undefined;
  try {
    const app = await createWebApp({ ...options, agentToolsBaseUrl: `http://127.0.0.1:${port}` });
    if (localLock) app.addHook("onClose", async () => localLock.release());
    installGracefulShutdown(app);
    await app.listen({ host, port });
    return app;
  } catch (error) {
    localLock?.release();
    throw error;
  }
}
