import crypto from "node:crypto";
import fs from "node:fs";
import { StandardReconnectBackoff } from "@task-handoff/core/core/reconnect";
import type { ConfigSyncRequest } from "@task-handoff/protocol/config-sync";
import {
  NODE_AGENT_PROTOCOL_VERSION_HEADER,
  projectControlledInstanceHeartbeatForNodeAgentProtocol,
  projectControlledInstanceRegisterForNodeAgentProtocol,
  ProtocolVersionSchema,
  UpdateControlledInstanceNodeAgentConnectionSchema,
  type ImageSelection,
  type InstanceAppInventory,
} from "@task-handoff/protocol/control-plane";
import {
  GitCredentialHttpsResolveResponseSchema,
  GitCredentialSshAgentResponseSchema,
  GitCredentialSshPrepareResponseSchema,
} from "@task-handoff/protocol/managed-git-credentials";
import {
  sanitizeStoryContentPageResult,
  StoryContentPageResultSchema,
  StoryRevisionSchema,
  type StoryContentPageResult,
} from "@task-handoff/protocol/stories";
import { StoryAgentContentSetResultSchema } from "@task-handoff/protocol/story-agent-tools";
import { NotificationInvocationSchema } from "@task-handoff/protocol/node-notifications";
import { SendNotificationResultSchema } from "@task-handoff/protocol/notification-agent-tools";
import {
  sanitizeStoryAgentToolResolution,
  type StoryAgentToolName,
  type StoryAgentToolPolicyInvalidated,
  type StoryAgentToolResolution,
} from "@task-handoff/protocol/story-agent-tools";
import { STORY_AGENT_TOOL_SCHEMAS } from "@task-handoff/protocol/story-agent-tools";
import {
  TH_MINI_APP_AGENT_TOOL_SCHEMAS,
  type ThMiniAppAgentToolName,
} from "@task-handoff/protocol/th-mini-app-agent-tools";
import { aiSessionAgentToolNames, sanitizeInstanceAgentToolResolution, type AiSessionAgentToolName } from "@task-handoff/protocol/ai-session-agent-tools";
import { AgentInvocationRequestSchema, AgentInvocationToolInputSchema } from "@task-handoff/protocol/agent-invocation-tools";
import { AgentRunToolResultSchema } from "@task-handoff/protocol/agent-runs";
import {
  SessionTriggerSourceAuthorizationInputSchema,
  SessionTriggerSourceAuthorizationResultSchema,
} from "@task-handoff/protocol/session-trigger-agent-tools";
import type { TriggerSourceRef, TriggerSourceV2 } from "@task-handoff/protocol/triggers";
import { StoryToolPolicyCache } from "./story-tool-policy-cache.ts";
import {
  sanitizeStoryContextResolution,
  type StoryContextPurpose,
} from "@task-handoff/protocol/story-context";
import { supportsNodeAssistantStories, supportsNodeStorySessionPrompting } from "@task-handoff/protocol/node-agent-capabilities";
import {
  sanitizeAssistantStoryExecutionPolicy,
  type AssistantStoryExecutionPolicy,
} from "@task-handoff/protocol/assistant-stories";

export type NodeAgentRegistrationConfig = {
  controlMode: "standalone" | "controlled";
  nodeAgentUrl?: string;
  registrationToken?: string;
  instanceId?: string;
  projectId?: string;
  nodeId?: string;
  runtimeId?: string;
  imageSelection?: ImageSelection;
  heartbeatIntervalMs: number;
};

export type ControlledInstanceSnapshot = {
  status: "running" | "unhealthy" | "failed" | "stopped";
  health: "ok" | "degraded" | "failed" | "unknown";
  instanceVersion?: string;
  protocolVersion: string;
  build?: Record<string, unknown>;
  controlMode: "standalone" | "controlled";
  capabilities: Record<string, unknown>;
  appInventory: InstanceAppInventory;
  target: Record<string, unknown>;
  workspace: Record<string, unknown>;
  apps: {
    runningCount: number;
    problemCount?: number;
    updatedAt?: string;
    revision?: number;
  };
  aiSessions?: {
    runningCount: number;
    waitingCount: number;
    staleCount: number;
    sessions: Array<Record<string, unknown>>;
    updatedAt: string;
  };
  aiSessionsStreamId?: string;
  aiSessionsRevision?: number;
  triggers?: Record<string, unknown>;
};

export type SnapshotProvider = () => Promise<ControlledInstanceSnapshot>;

export type StoryAgentToolAccess = {
  storyId: string;
  enabledTools: AiSessionAgentToolName[];
  revision?: string;
  source: "node-agent" | "fail-closed";
  diagnostic?: string;
};

export type InstanceAgentToolAccess = {
  enabledTools: AiSessionAgentToolName[];
  source: "node-agent" | "fail-closed";
  diagnostic?: string;
};

export function nodeAgentRegistrationConfigFromEnv(env: NodeJS.ProcessEnv = process.env): NodeAgentRegistrationConfig {
  return {
    controlMode: env.TASK_HANDOFF_CONTROL_MODE === "controlled" ? "controlled" : "standalone",
    nodeAgentUrl: env.TASK_HANDOFF_NODE_AGENT_URL,
    registrationToken: env.TASK_HANDOFF_REGISTRATION_TOKEN,
    instanceId: env.TASK_HANDOFF_INSTANCE_ID,
    projectId: env.TASK_HANDOFF_PROJECT_ID,
    nodeId: env.TASK_HANDOFF_NODE_ID,
    runtimeId: env.TASK_HANDOFF_RUNTIME_ID,
    imageSelection: env.TASK_HANDOFF_IMAGE_ID ? {
      imageId: env.TASK_HANDOFF_IMAGE_ID,
      ...(env.TASK_HANDOFF_IMAGE_TAG ? { tag: env.TASK_HANDOFF_IMAGE_TAG } : {}),
    } : undefined,
    heartbeatIntervalMs: Number(env.TASK_HANDOFF_HEARTBEAT_INTERVAL_MS) || 10_000,
  };
}

export class NodeAgentRegistrationClient {
  private registeredInstanceId = "";
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inFlight: Promise<void> | undefined;
  private stopped = true;
  private readonly reconnectBackoff = new StandardReconnectBackoff();
  private readonly processIncarnationId = crypto.randomUUID();
  private connectionRevision = 0;
  private nodeAgentProtocolVersion: string | undefined;
  private readonly config: NodeAgentRegistrationConfig;
  private readonly snapshotProvider: SnapshotProvider;
  private readonly fetchImpl: typeof fetch;
  private readonly storyToolPolicies = new StoryToolPolicyCache();
  private storyToolPolicyCapability: "unknown" | "supported" = "unknown";
  private storyContextPromptingCapability: "unknown" | "supported" | "unsupported" = "unknown";
  private assistantStoryCapability: "unknown" | "supported" | "unsupported" = "unknown";

  constructor(
    config: NodeAgentRegistrationConfig,
    snapshotProvider: SnapshotProvider,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.config = config;
    // Node Agent and controlled instance share one internal release domain.
    // Kubernetes reads this process-local identity through bounded exec to bind
    // an existing registration to the current Pod, without public Pod fields.
    if (process.env.TASK_HANDOFF_RUNTIME_KIND === "kubernetes") {
      fs.writeFileSync("/tmp/task-handoff-process-incarnation", this.processIncarnationId, { mode: 0o600, flag: "w" });
    }
    this.snapshotProvider = snapshotProvider;
    this.fetchImpl = fetchImpl;
  }

  enabled() {
    return Boolean(this.config.controlMode === "controlled" && this.config.nodeAgentUrl && this.config.registrationToken && this.config.instanceId);
  }

  updateNodeAgentUrl(nodeAgentUrl: string) {
    const input = UpdateControlledInstanceNodeAgentConnectionSchema.parse({ nodeAgentUrl });
    const parsed = new URL(input.nodeAgentUrl);
    const normalized = parsed.origin;
    if (normalized === this.config.nodeAgentUrl?.replace(/\/$/, "")) return normalized;
    this.config.nodeAgentUrl = normalized;
    this.connectionRevision += 1;
    this.nodeAgentProtocolVersion = undefined;
    this.storyToolPolicyCapability = "unknown";
    this.storyContextPromptingCapability = "unknown";
    this.assistantStoryCapability = "unknown";
    this.storyToolPolicies.clear();
    this.registeredInstanceId = "";
    this.reconnectBackoff.reset();
    if (!this.stopped) this.schedule(0);
    return normalized;
  }

  async start() {
    if (!this.enabled() || !this.stopped) return;
    this.stopped = false;
    this.schedule(0);
  }

  stop() {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  async register() {
    return this.runExclusive(() => this.registerOnce());
  }

  async heartbeat() {
    // A scheduled cycle may already be publishing a snapshot that predates the
    // state change this caller just made. Chain a follow-up heartbeat so the
    // newer snapshot cannot silently wait for the next interval.
    const running = this.inFlight;
    if (running) await running.catch(() => undefined);
    return this.runExclusive(() => this.heartbeatOnce());
  }

  async resolveGitHttps(remoteUrl: string) {
    return GitCredentialHttpsResolveResponseSchema.parse(await this.request(
      `node-agent/instances/${encodeURIComponent(this.requiredInstanceId())}/git-credentials/https`,
      { remoteUrl },
    ));
  }

  async prepareGitSsh(remoteUrl: string) {
    return GitCredentialSshPrepareResponseSchema.parse(await this.request(
      `node-agent/instances/${encodeURIComponent(this.requiredInstanceId())}/git-credentials/ssh/prepare`,
      { remoteUrl },
    ));
  }

  async exchangeGitSshAgent(invocationId: string, frame: string) {
    return GitCredentialSshAgentResponseSchema.parse(await this.request(
      `node-agent/instances/${encodeURIComponent(this.requiredInstanceId())}/git-credentials/ssh/agent`,
      { invocationId, frame },
    ));
  }

  async releaseGitSsh(invocationId: string) {
    await this.request(
      `node-agent/instances/${encodeURIComponent(this.requiredInstanceId())}/git-credentials/ssh/${encodeURIComponent(invocationId)}`,
      {},
      "DELETE",
    );
  }

  async listStoryContent(sessionId: string, page: number, pageSize: number): Promise<StoryContentPageResult> {
    const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    const result = await this.request(
      `node-agent/instances/${encodeURIComponent(this.requiredInstanceId())}/ai-sessions/${encodeURIComponent(sessionId)}/story-content?${query}`,
      {},
      "GET",
    );
    return StoryContentPageResultSchema.parse(sanitizeStoryContentPageResult(result));
  }

  async downloadStoryContent(sessionId: string, storyPath: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ storyPath });
    const response = await this.rawRequest(
      `node-agent/instances/${encodeURIComponent(this.requiredInstanceId())}/ai-sessions/${encodeURIComponent(sessionId)}/story-content/file?${query}`,
      { method: "GET", signal },
    );
    const revision = StoryRevisionSchema.parse(response.headers.get("x-story-revision"));
    if (!response.body) throw new Error("Story content response has no body.");
    return { body: response.body, revision };
  }

  async uploadStoryContent(sessionId: string, input: {
    storyPath: string;
    title?: string;
    expectedRevision?: string;
    body: BodyInit;
    size: number;
    signal?: AbortSignal;
  }) {
    const query = new URLSearchParams({ storyPath: input.storyPath });
    if (input.title) query.set("title", input.title);
    if (input.expectedRevision) query.set("expectedRevision", input.expectedRevision);
    const response = await this.rawRequest(
      `node-agent/instances/${encodeURIComponent(this.requiredInstanceId())}/ai-sessions/${encodeURIComponent(sessionId)}/story-content/file?${query}`,
      {
        method: "PUT",
        headers: { "content-type": "application/octet-stream", "content-length": String(input.size) },
        body: input.body,
        duplex: "half",
        signal: input.signal,
      } as RequestInit,
    );
    const payload = (await response.json()) as { data?: unknown };
    return StoryAgentContentSetResultSchema.strip().parse(payload.data);
  }

  async invokeStoryAgentTool(sessionId: string, tool: StoryAgentToolName, args: unknown) {
    const input = STORY_AGENT_TOOL_SCHEMAS[tool].input.parse(args ?? {});
    const result = await this.request(
      `node-agent/instances/${encodeURIComponent(this.requiredInstanceId())}/ai-sessions/${encodeURIComponent(sessionId)}/story-agent-tools/${encodeURIComponent(tool)}`,
      { input },
    );
    return STORY_AGENT_TOOL_SCHEMAS[tool].output.parse(result);
  }

  async invokeThMiniAppAgentTool(
    sessionId: string,
    tool: ThMiniAppAgentToolName,
    args: unknown,
    options: { headers?: Record<string, string>; signal?: AbortSignal } = {},
  ) {
    const input = TH_MINI_APP_AGENT_TOOL_SCHEMAS[tool].input.parse(args ?? {});
    const result = await this.request(
      `node-agent/instances/${encodeURIComponent(this.requiredInstanceId())}/ai-sessions/${encodeURIComponent(sessionId)}/th-mini-app-agent-tools/${encodeURIComponent(tool)}`,
      { input },
      "POST",
      options.headers,
      options.signal,
    );
    return TH_MINI_APP_AGENT_TOOL_SCHEMAS[tool].output.parse(result);
  }

  async sendNotification(sessionId: string, clientRequestId: string, input: unknown) {
    const response = await this.request(
      `node-agent/instances/${encodeURIComponent(this.requiredInstanceId())}/ai-sessions/${encodeURIComponent(sessionId)}/notifications`,
      NotificationInvocationSchema.parse({ clientRequestId, input }),
    );
    const receipt = SendNotificationResultSchema.safeParse(response);
    if (!receipt.success) throw Object.assign(new Error("Invalid notification receipt."), { code: "NOTIFICATION_RESPONSE_INVALID", statusCode: 502 });
    return receipt.data;
  }

  async invokeAgentRun(sessionId: string, clientRequestId: string, args: unknown) {
    const request = AgentInvocationRequestSchema.parse({
      clientRequestId,
      input: AgentInvocationToolInputSchema.parse(args),
    });
    return AgentRunToolResultSchema.parse(await this.request(
      `node-agent/instances/${encodeURIComponent(this.requiredInstanceId())}/ai-sessions/${encodeURIComponent(sessionId)}/agent-runs`,
      request,
    ));
  }

  async invokeAgentRunForMember(runId: string, memberId: string, sessionId: string, clientRequestId: string, args: unknown) {
    const request = AgentInvocationRequestSchema.parse({
      clientRequestId,
      input: AgentInvocationToolInputSchema.parse(args),
    });
    return AgentRunToolResultSchema.parse(await this.request(
      `node-agent/agent-runs/${encodeURIComponent(runId)}/members/${encodeURIComponent(memberId)}/ai-sessions/${encodeURIComponent(sessionId)}/agent-runs`,
      request,
    ));
  }

  async authorizeSessionTriggerSource(input: {
    sessionId: string;
    source: TriggerSourceV2;
    sourceRef: TriggerSourceRef;
  }) {
    const parsed = SessionTriggerSourceAuthorizationInputSchema.parse(input);
    const result = await this.request(
      `node-agent/instances/${encodeURIComponent(this.requiredInstanceId())}/session-trigger-agent-tools/authorize`,
      parsed,
    );
    return SessionTriggerSourceAuthorizationResultSchema.parse(result);
  }

  async resolveStoryAgentToolsForStory(storyId: string): Promise<StoryAgentToolAccess> {
    return this.resolveStoryAgentTools(
      storyId,
      `node-agent/instances/${encodeURIComponent(this.requiredInstanceId())}/story-agent-tools?${new URLSearchParams({ storyId })}`,
    );
  }

  async resolveStoryAgentToolsForSession(sessionId: string, storyId: string): Promise<StoryAgentToolAccess> {
    return this.resolveStoryAgentTools(
      storyId,
      `node-agent/instances/${encodeURIComponent(this.requiredInstanceId())}/ai-sessions/${encodeURIComponent(sessionId)}/story-agent-tools`,
    );
  }

  async supportsStoryContextPrompting() {
    if (this.storyContextPromptingCapability !== "unknown") {
      return this.storyContextPromptingCapability === "supported";
    }
    try {
      const capabilities = await this.request(
        `node-agent/instances/${encodeURIComponent(this.requiredInstanceId())}/capabilities`,
        {},
        "GET",
      );
      this.storyContextPromptingCapability = supportsNodeStorySessionPrompting(capabilities)
        ? "supported"
        : "unsupported";
    } catch {
      // An old or temporarily unavailable Node cannot resolve Story context.
      // Keep the session path working without injecting partial instructions.
      this.storyContextPromptingCapability = "unsupported";
    }
    return this.storyContextPromptingCapability === "supported";
  }

  async resolveStoryContext(storyId: string, purpose: StoryContextPurpose, caller?: { instanceId: string; sessionId?: string }) {
    const result = await this.request(
      `node-agent/instances/${encodeURIComponent(this.requiredInstanceId())}/stories/${encodeURIComponent(storyId)}/context/resolve`,
      { purpose, ...(caller ? { caller } : {}), excludeSessionIds: [] },
    );
    const resolution = sanitizeStoryContextResolution(result);
    if (resolution.storyId !== storyId) {
      throw Object.assign(new Error("Node agent returned Story context for another Story."), {
        code: "STORY_CONTEXT_SCOPE_MISMATCH",
        statusCode: 502,
      });
    }
    return resolution;
  }

  async supportsAssistantStories() {
    if (this.assistantStoryCapability !== "unknown") return this.assistantStoryCapability === "supported";
    try {
      const capabilities = await this.request(
        `node-agent/instances/${encodeURIComponent(this.requiredInstanceId())}/capabilities`,
        {},
        "GET",
      );
      this.assistantStoryCapability = supportsNodeAssistantStories(capabilities) ? "supported" : "unsupported";
    } catch {
      this.assistantStoryCapability = "unsupported";
    }
    return this.assistantStoryCapability === "supported";
  }

  async resolveAssistantStoryPolicy(storyId: string): Promise<AssistantStoryExecutionPolicy> {
    const policy = sanitizeAssistantStoryExecutionPolicy(await this.request(
      `node-agent/instances/${encodeURIComponent(this.requiredInstanceId())}/assistant-story-policy?${new URLSearchParams({ storyId })}`,
      {},
      "GET",
    ));
    if (policy.assistant && (policy.storyId !== storyId || policy.targetInstanceId !== this.requiredInstanceId())) {
      throw Object.assign(new Error("Node agent returned an assistant workspace policy for another Story or instance."), {
        code: "ASSISTANT_STORY_POLICY_SCOPE_MISMATCH",
        statusCode: 502,
      });
    }
    return policy;
  }

  async configSyncRoot(expectedPrimaryFolder?: ConfigSyncRequest["expectedPrimaryFolder"]): Promise<string> {
    const result = await this.request(`node-agent/instances/${encodeURIComponent(this.requiredInstanceId())}/config-sync-root`, { expectedPrimaryFolder });
    if (typeof result.path !== "string" || !result.path) {
      throw Object.assign(new Error("Node agent did not return a primary folder."), { statusCode: 502, code: "CONFIG_SYNC_PRIMARY_FOLDER_UNAVAILABLE" });
    }
    return result.path;
  }

  async resolveInstanceAgentTools(): Promise<InstanceAgentToolAccess> {
    try {
      const resolution = sanitizeInstanceAgentToolResolution(await this.request(
        `node-agent/instances/${encodeURIComponent(this.requiredInstanceId())}/instance-agent-tools`,
        {},
        "GET",
      ));
      return {
        enabledTools: resolution.enabledTools,
        source: "node-agent",
      };
    } catch (error) {
      return {
        enabledTools: [],
        source: "fail-closed",
        diagnostic: error instanceof Error ? error.message : String(error),
      };
    }
  }

  cachedStoryAgentTools(storyId: string) {
    return this.storyToolPolicies.get(storyId);
  }

  invalidateStoryAgentTools(input: StoryAgentToolPolicyInvalidated | unknown) {
    return this.storyToolPolicies.invalidate(input);
  }

  storyAgentToolCapability() {
    return this.storyToolPolicyCapability;
  }

  private async resolveStoryAgentTools(storyId: string, path: string): Promise<StoryAgentToolAccess> {
    try {
      const resolution = sanitizeStoryAgentToolResolution(await this.request(path, {}, "GET"));
      if (resolution.storyId !== storyId) {
        throw Object.assign(new Error("Node agent returned Story tool permissions for another Story."), {
          code: "STORY_AGENT_TOOL_SCOPE_MISMATCH",
        });
      }
      this.storyToolPolicyCapability = "supported";
      this.storyToolPolicies.remember(resolution);
      return accessFromResolution(resolution);
    } catch (error) {
      return {
        storyId,
        enabledTools: [],
        source: "fail-closed",
        diagnostic: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async registerOnce() {
    const connectionRevision = this.connectionRevision;
    const snapshot = await this.snapshotProvider();
    const instanceId = this.requiredInstanceId();
    const response = await this.registerRequest(`node-agent/instances/${encodeURIComponent(instanceId)}/register`, projectControlledInstanceRegisterForNodeAgentProtocol({
      instanceId: this.config.instanceId,
      projectId: this.config.projectId,
      nodeId: this.config.nodeId,
      runtimeId: this.config.runtimeId,
      imageSelection: this.config.imageSelection,
      instanceVersion: snapshot.instanceVersion,
      protocolVersion: snapshot.protocolVersion,
      build: snapshot.build,
      controlMode: "controlled",
      capabilities: snapshot.capabilities,
      appInventory: snapshot.appInventory,
      workspace: snapshot.workspace,
      processIncarnationId: this.processIncarnationId,
    }, this.nodeAgentProtocolVersion));
    if (connectionRevision !== this.connectionRevision) return;
    this.registeredInstanceId = String(response.id || instanceId);
    await this.heartbeatOnce();
  }

  private async heartbeatOnce() {
    const instanceId = this.registeredInstanceId || this.config.instanceId;
    if (!instanceId) {
      return;
    }
    const snapshot = await this.snapshotProvider();
    try {
      const heartbeat = projectControlledInstanceHeartbeatForNodeAgentProtocol({
        status: snapshot.status,
        health: snapshot.health,
        protocolVersion: snapshot.protocolVersion,
        build: snapshot.build,
        capabilities: snapshot.capabilities,
        appInventory: snapshot.appInventory,
        apps: snapshot.apps,
        aiSessions: snapshot.aiSessions,
        aiSessionsStreamId: snapshot.aiSessionsStreamId,
        aiSessionsRevision: snapshot.aiSessionsRevision,
        triggers: snapshot.triggers,
        workspace: snapshot.workspace,
        processIncarnationId: this.processIncarnationId,
      }, this.nodeAgentProtocolVersion);
      await this.request(`node-agent/instances/${encodeURIComponent(instanceId)}/heartbeat`, heartbeat);
    } catch (error) {
      if (requestStatus(error) === 404) this.registeredInstanceId = "";
      throw error;
    }
  }

  private schedule(delayMs: number) {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.runCycle();
    }, delayMs);
    this.timer.unref?.();
  }

  private async runCycle() {
    if (this.stopped) return;
    const connectionRevision = this.connectionRevision;
    let succeeded = false;
    try {
      await this.runExclusive(() => this.registeredInstanceId ? this.heartbeatOnce() : this.registerOnce());
      this.reconnectBackoff.reset();
      succeeded = true;
    } catch (error) {
      console.warn(`node agent registration sync failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (!this.stopped) {
        this.schedule(connectionRevision === this.connectionRevision
          ? succeeded ? this.config.heartbeatIntervalMs : this.reconnectBackoff.next().delay
          : 0);
      }
    }
  }

  private runExclusive(operation: () => Promise<void>) {
    if (this.inFlight) return this.inFlight;
    const running = operation().finally(() => {
      if (this.inFlight === running) this.inFlight = undefined;
    });
    this.inFlight = running;
    return running;
  }

  private async request(
    path: string,
    body: Record<string, unknown>,
    method = "POST",
    extraHeaders?: Record<string, string>,
    signal?: AbortSignal,
  ) {
    const response = await this.rawRequest(path, {
      method,
      headers: { "content-type": "application/json", ...extraHeaders },
      ...(method === "GET" || method === "HEAD" ? {} : { body: JSON.stringify(stripUndefined(body)) }),
      ...(signal ? { signal } : {}),
    });
    const payload = (await response.json().catch(() => ({}))) as { data?: Record<string, unknown> };
    return payload.data || {};
  }

  private async registerRequest(path: string, body: Record<string, unknown>) {
    const response = await this.rawRequest(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(stripUndefined(body)),
    });
    const peerProtocol = ProtocolVersionSchema.safeParse(response.headers.get(NODE_AGENT_PROTOCOL_VERSION_HEADER));
    this.nodeAgentProtocolVersion = peerProtocol.success ? peerProtocol.data : undefined;
    const payload = (await response.json().catch(() => ({}))) as { data?: Record<string, unknown> };
    return payload.data || {};
  }

  private async rawRequest(path: string, init: RequestInit) {
    const baseUrl = this.config.nodeAgentUrl?.replace(/\/$/, "");
    if (!baseUrl) {
      throw new Error("Node agent URL is required.");
    }
    const headerTimeout = new AbortController();
    const timer = setTimeout(() => headerTimeout.abort(Object.assign(new Error("Node agent response header timed out."), {
      code: "NODE_AGENT_RESPONSE_HEADER_TIMEOUT",
    })), 30_000);
    timer.unref?.();
    const signal = init.signal
      ? AbortSignal.any([init.signal, headerTimeout.signal])
      : headerTimeout.signal;
    const response = await this.fetchImpl(`${baseUrl}/api/${path}`, {
      ...init,
      signal,
      headers: {
        ...Object.fromEntries(new Headers(init.headers).entries()),
        authorization: `Bearer ${this.config.registrationToken}`,
      },
    }).finally(() => clearTimeout(timer));
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
      throw Object.assign(
        new Error(payload.error?.message || `Node agent request failed with HTTP ${response.status}`),
        { statusCode: response.status, ...(payload.error?.code ? { code: payload.error.code } : {}) },
      );
    }
    return response;
  }

  private requiredInstanceId() {
    if (!this.config.instanceId) {
      throw new Error("Instance id is required for controlled mode registration.");
    }
    return this.config.instanceId;
  }
}

function requestStatus(error: unknown) {
  return error && typeof error === "object" && "statusCode" in error
    ? Number((error as { statusCode?: unknown }).statusCode)
    : undefined;
}

function accessFromResolution(resolution: StoryAgentToolResolution): StoryAgentToolAccess {
  return {
    storyId: resolution.storyId,
    enabledTools: aiSessionAgentToolNames(resolution),
    revision: resolution.revision,
    source: "node-agent",
  };
}

function stripUndefined(value: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}
