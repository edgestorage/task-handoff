import fs from "node:fs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { isAiSessionRootSession } from "@task-handoff/protocol/ai-sessions";
import {
  STORY_DEFAULT_MAX_FILE_BYTES,
  StoryActionRunResultSchema,
  StoryAutomationInputSchema,
  StoryAutomationListSchema,
  StoryAutomationManualRunInputSchema,
  StoryAutomationRunSchema,
  StoryAutomationRunsSchema,
  StoryAutomationStatusSchema,
  StoryAutomationUpdateInputSchema,
  StoryAutomationWithActionInputSchema,
  StoryContentListSchema,
  StoryContentDeleteInputSchema,
  StoryContentPageInputSchema,
  StoryContentPageResultSchema,
  StoryCreateInputSchema,
  StoryDecisionCancelInputSchema,
  StoryDecisionDecideInputSchema,
  StoryDecisionListSchema,
  StoryDecisionSchema,
  StoryDocumentUpdateInputSchema,
  StoryIdSchema,
  StoryPathSchema,
  StoryUpdateInputSchema,
} from "@task-handoff/protocol/stories";
import {
  AssistantStoryExecutionPolicySchema,
  AssistantStorySnapshotSchema,
  AssistantStoryVisibilityInputSchema,
  AssistantStoryWorkspaceUpdateInputSchema,
} from "@task-handoff/protocol/assistant-stories";
import {
  STORY_AGENT_ACTION_PROMPT_PREVIEW_CHARS,
  STORY_AGENT_TOOL_SCHEMAS,
  StoryAgentActionListInputSchema,
  StoryAgentActionListResultSchema,
  StoryAgentActionRunInputSchema,
  StoryAgentActionRunResultSchema,
  StoryAgentAutomationCreateInputSchema,
  StoryAgentAutomationDeleteInputSchema,
  StoryAgentAutomationListInputSchema,
  StoryAgentAutomationRunInputSchema,
  StoryAgentAutomationRunSchema,
  StoryAgentAutomationRunsInputSchema,
  StoryAgentAutomationStatusSchema,
  StoryAgentAutomationSetInputSchema,
  StoryAgentAiSessionGetInputSchema,
  StoryAgentAiSessionGetResultSchema,
  StoryAgentAiSessionListInputSchema,
  StoryAgentAiSessionListResultSchema,
  StoryAgentAiSessionTurnInputSchema,
  StoryAgentAiSessionTurnResultSchema,
  StoryAgentDecisionRequestResultSchema,
  StoryAgentDeleteResultSchema,
  StoryAgentToolPolicyUpdateInputSchema,
  StoryAgentToolResolutionSchema,
  StoryAgentToolNameSchema,
  storyAgentPagination,
} from "@task-handoff/protocol/story-agent-tools";
import {
  TH_MINI_APP_AGENT_TOOL_NAMES,
  ThMiniAppAgentCreateInputSchema,
  ThMiniAppAgentRevisionInputSchema,
  ThMiniAppAgentCheckoutResultSchema,
  ThMiniAppAgentListInputSchema,
  ThMiniAppAgentListResultSchema,
  ThMiniAppAgentResultSchema,
  ThMiniAppAgentToolNameSchema,
  ThMiniAppAgentUpdateInputSchema,
} from "@task-handoff/protocol/th-mini-app-agent-tools";
import { InstanceAgentToolResolutionSchema } from "@task-handoff/protocol/ai-session-agent-tools";
import { SESSION_TRIGGER_AGENT_TOOL_NAMES } from "@task-handoff/protocol/session-trigger-agent-tools";
import { NOTIFICATION_AGENT_TOOL_NAMES } from "@task-handoff/protocol/notification-agent-tools";
import { THCTL_INSTANCE_AGENT_TOOL_NAMES } from "@task-handoff/protocol/thctl-instance-agent-tools";
import {
  ThMiniAppAgentAppSummarySchema,
  ThMiniAppAgentCallInputSchema,
  ThMiniAppAgentCloseInputSchema,
  ThMiniAppAgentCloseResultSchema,
  ThMiniAppAgentDescribeInputSchema,
  ThMiniAppAgentDescribeResultSchema,
  ThMiniAppAgentPresentInputSchema,
  ThMiniAppAgentPresentResultSchema,
  ThMiniAppToolCallResultSchema,
} from "@task-handoff/protocol/th-mini-app-widget";
import {
  TH_MINI_APP_DEBUG_EXPECTED_CONTROL_PLANE_HEADER,
  ThMiniAppDebugAccessInputSchema,
  ThMiniAppDebugAccessResultSchema,
} from "@task-handoff/protocol/th-mini-app-debug";
import type { NodeAgentState } from "../state.ts";
import { NodeStoryStore } from "./store.ts";
import type { StoryCommandService } from "./command-service.ts";
import type { StoryScheduler } from "./scheduler.ts";
import type { StoryToolPolicyService } from "./tool-policy-service.ts";
import type { StoryAgentToolPolicyInvalidated } from "@task-handoff/protocol/story-agent-tools";
import type { StoryActionExecutionService } from "./action-execution-service.ts";
import type { StoryAiSessionReadService } from "./ai-session-read-service.ts";
import { AgentInvocationRequestSchema } from "@task-handoff/protocol/agent-invocation-tools";
import { AgentRunToolResultSchema } from "@task-handoff/protocol/agent-runs";
import type { AgentRunService } from "../agents/run-service.ts";
import type { StoryDecisionCommandService } from "./decision-service.ts";
import {
  StoryContextResolveInputSchema,
  StoryContextResolutionSchema,
  StoryContextSettingsSchema,
  StoryContextSettingsUpdateInputSchema,
} from "@task-handoff/protocol/story-context";
import type { StoryContextSettingsService } from "./context-settings-service.ts";
import type { StoryContextResolutionService } from "./story-context-resolution-service.ts";
import type { AiSessionProjectionReader } from "../events.ts";
import type { ThMiniAppService } from "../th-mini-apps/service.ts";
import type { ThMiniAppDebugService } from "../th-mini-apps/debug-service.ts";
import type { ThMiniAppRecord } from "@task-handoff/protocol/th-mini-app-internal";
import type { ThMiniAppRevisionMetadata } from "../th-mini-apps/store.ts";
import type { AssistantStoryService } from "./assistant-service.ts";
import {
  supportsControlledInstanceThMiniAppDebug,
  supportsControlledInstanceThMiniApps,
} from "@task-handoff/protocol/control-plane";

type NodeStoryRouteOptions = {
  fetchImpl?: typeof fetch;
  resolveInstanceWeb?: (instance: ReturnType<NodeAgentState["requireInstance"]>) => Promise<string>;
  onRetentionSettingsChanged?: () => void | Promise<void>;
  commands?: StoryCommandService;
  scheduler?: StoryScheduler;
  toolPolicy?: StoryToolPolicyService;
  onToolPolicyInvalidated?: (event: StoryAgentToolPolicyInvalidated) => void | Promise<void>;
  actionExecution?: StoryActionExecutionService;
  aiSessionRead?: StoryAiSessionReadService;
  aiSessionProjection?: AiSessionProjectionReader;
  agentRuns?: AgentRunService;
  decisions?: StoryDecisionCommandService;
  senderControlPlaneIdForRequest?: (request: FastifyRequest) => string | undefined;
  contextSettings?: StoryContextSettingsService;
  contextResolution?: StoryContextResolutionService;
  thMiniApps?: ThMiniAppService;
  thMiniAppDebug?: ThMiniAppDebugService;
  assistantStories?: AssistantStoryService;
};

const StoryParamsSchema = z.object({ storyId: StoryIdSchema });
const StoryDocumentParamsSchema = StoryParamsSchema.extend({ storyPath: z.string().min(1).max(2048) });
const StoryAutomationParamsSchema = StoryParamsSchema.extend({ automationId: z.string().trim().min(1).max(120) });
const InstanceSessionParamsSchema = z.object({
  id: z.string().trim().min(1).max(120),
  sessionId: z.string().trim().min(1).max(120),
});
const InstanceSessionToolParamsSchema = InstanceSessionParamsSchema.extend({ tool: StoryAgentToolNameSchema });
const InstanceSessionThMiniAppToolParamsSchema = InstanceSessionParamsSchema.extend({ tool: ThMiniAppAgentToolNameSchema });
const StoryActionParamsSchema = StoryParamsSchema.extend({ actionId: z.string().trim().min(1).max(120) });
const StoryDecisionParamsSchema = StoryParamsSchema.extend({ decisionId: z.string().trim().min(1).max(160) });
const StoryPathQuerySchema = z.object({ storyPath: StoryPathSchema });
const StoryWriteQuerySchema = StoryPathQuerySchema.extend({
  title: z.string().trim().min(1).max(240).optional(),
  expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});
const StoryToolResolutionQuerySchema = z.object({ storyId: StoryIdSchema });

function bearerToken(headers: Record<string, unknown>) {
  const authorization = headers.authorization;
  return typeof authorization === "string" && authorization.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length).trim()
    : undefined;
}

function projectAgentAutomationRun(run: z.infer<typeof StoryAutomationRunSchema>) {
  return StoryAgentAutomationRunSchema.parse({
    id: run.id,
    eventType: run.eventType,
    status: run.status,
    scheduledFor: run.scheduledFor,
    session: run.aiSessionId ? { instanceId: run.targetInstanceId, sessionId: run.aiSessionId } : undefined,
    error: run.error,
    startedAt: run.startedAt,
    completedAt: run.completedAt,
  });
}

function projectThMiniApp(record: ThMiniAppRecord, metadata?: ThMiniAppRevisionMetadata) {
  return ThMiniAppAgentResultSchema.parse({
    instanceId: record.instanceId,
    appId: record.id,
    ...(record.storyId ? { storyId: record.storyId } : {}),
    name: record.name,
    ...(record.description ? { description: record.description } : {}),
    revision: record.revision,
    status: record.status,
    retention: record.retention,
    source: record.storeOrigin ? "store" : "local",
    frontendDigest: record.frontend.digest,
    ...(record.backend ? { backendDigest: record.backend.digest } : {}),
    updatedAt: record.updatedAt,
    ...(metadata ? {
      surfaces: metadata.surfaces,
      agentToolCount: metadata.agentTools.length,
    } : {}),
  });
}

function projectAgentAutomationStatus(status: z.infer<typeof StoryAutomationStatusSchema>) {
  return StoryAgentAutomationStatusSchema.parse({
    id: status.automation.id,
    actionId: status.automation.actionId,
    schedule: status.automation.schedule,
    enabled: status.automation.enabled,
    policy: status.automation.policy,
    updatedAt: status.automation.updatedAt,
    effectiveStatus: status.effectiveStatus,
    blockedReason: status.blockedReason,
    nextRunAt: status.nextRunAt,
    activeRunCount: status.currentRuns.length,
    lastRun: status.lastRun ? projectAgentAutomationRun(status.lastRun) : undefined,
  });
}

function sessionFromProjection(
  instance: ReturnType<NodeAgentState["authenticateInstance"]>,
  sessionId: string,
  projection?: AiSessionProjectionReader,
) {
  const snapshot = projection?.aiSessionSnapshot(instance.id);
  return (snapshot ? snapshot.sessions : instance.aiSessions.sessions)
    .find((candidate) => candidate.id === sessionId && isAiSessionRootSession(candidate));
}

async function sessionForTool(
  state: NodeAgentState,
  instanceId: string,
  sessionId: string,
  token?: string,
  projection?: AiSessionProjectionReader,
) {
  const instance = state.authenticateInstance(instanceId, token);
  const session = sessionFromProjection(instance, sessionId, projection);
  if (!session) throw Object.assign(new Error("AI Session was not found in the authoritative instance snapshot."), { code: "AI_SESSION_NOT_FOUND", statusCode: 404 });
  return { instance, session };
}

async function storyForSession(
  state: NodeAgentState,
  store: NodeStoryStore,
  instanceId: string,
  sessionId: string,
  token?: string,
  projection?: AiSessionProjectionReader,
) {
  const { session } = await sessionForTool(state, instanceId, sessionId, token, projection);
  if (!session.storyId) throw Object.assign(new Error("AI Session is not assigned to a Story."), { code: "STORY_CONTEXT_REQUIRED", statusCode: 409 });
  return await store.get(session.storyId) || (() => { throw Object.assign(new Error("Story was not found."), { code: "STORY_NOT_FOUND", statusCode: 404 }); })();
}

async function storySessionForTool(
  state: NodeAgentState,
  store: NodeStoryStore,
  instanceId: string,
  sessionId: string,
  token?: string,
  projection?: AiSessionProjectionReader,
) {
  const { session } = await sessionForTool(state, instanceId, sessionId, token, projection);
  if (!session.storyId) throw Object.assign(new Error("AI Session is not assigned to a Story."), { code: "STORY_CONTEXT_REQUIRED", statusCode: 409 });
  const story = await store.get(session.storyId);
  if (!story) throw Object.assign(new Error("Story was not found."), { code: "STORY_NOT_FOUND", statusCode: 404 });
  return { session, story };
}

function sendStoryFile(reply: FastifyReply, stream: NodeJS.ReadableStream, revision: string, size: number) {
  reply.header("content-type", "application/octet-stream");
  reply.header("content-length", String(size));
  reply.header("x-story-revision", revision);
  return reply.send(stream);
}

export function registerNodeStoryRoutes(app: FastifyInstance, state: NodeAgentState, store: NodeStoryStore, options: NodeStoryRouteOptions = {}) {
  if (!app.hasContentTypeParser("application/octet-stream")) {
    app.addContentTypeParser("application/octet-stream", (_request, payload, done) => done(null, payload));
  }

  app.get("/api/node-agent/stories", async (request) => {
    const query = z.object({ excludeAssistantStories: z.enum(["true", "false"]).optional() }).parse(request.query);
    const stories = await store.list();
    if (query.excludeAssistantStories !== "true") return { data: { stories } };
    if (!options.assistantStories) throw Object.assign(new Error("Assistant Stories are unavailable."), { code: "ASSISTANT_STORY_UNAVAILABLE", statusCode: 503 });
    const assistantStoryIds = await options.assistantStories.assistantStoryIds();
    return { data: { stories: stories.filter((story) => !assistantStoryIds.has(story.id)) } };
  });

  app.get("/api/node-agent/assistant-stories/default", async () => {
    if (!options.assistantStories) throw Object.assign(new Error("The default assistant is unavailable."), { code: "ASSISTANT_STORY_UNAVAILABLE", statusCode: 503 });
    return { data: AssistantStorySnapshotSchema.parse(await options.assistantStories.snapshot()) };
  });

  app.put("/api/node-agent/assistant-stories/default/workspace", async (request) => {
    if (!options.assistantStories) throw Object.assign(new Error("The default assistant is unavailable."), { code: "ASSISTANT_STORY_UNAVAILABLE", statusCode: 503 });
    const input = AssistantStoryWorkspaceUpdateInputSchema.parse(request.body || {});
    return { data: AssistantStorySnapshotSchema.parse(await options.assistantStories.updateWorkspace(input)) };
  });

  for (const action of ["hide", "show"] as const) {
    app.post(`/api/node-agent/assistant-stories/default/${action}`, async (request) => {
      if (!options.assistantStories) throw Object.assign(new Error("The default assistant is unavailable."), { code: "ASSISTANT_STORY_UNAVAILABLE", statusCode: 503 });
      const input = AssistantStoryVisibilityInputSchema.parse(request.body || {});
      const snapshot = action === "hide"
        ? await options.assistantStories.hide(input)
        : await options.assistantStories.show(input);
      return { data: AssistantStorySnapshotSchema.parse(snapshot) };
    });
  }

  app.get("/api/node-agent/instances/:id/assistant-story-policy", async (request) => {
    const { id } = z.object({ id: z.string().trim().min(1).max(120) }).parse(request.params);
    state.authenticateInstance(id, bearerToken(request.headers));
    if (!options.assistantStories) return { data: AssistantStoryExecutionPolicySchema.parse({ assistant: false }) };
    const { storyId } = z.object({ storyId: StoryIdSchema }).parse(request.query);
    const policy = await options.assistantStories.executionPolicy(storyId, id);
    if (!policy) return { data: AssistantStoryExecutionPolicySchema.parse({ assistant: false }) };
    return {
      data: AssistantStoryExecutionPolicySchema.parse({
        assistant: true,
        protocolVersion: "2026-11-29",
        storyId: policy.storyId,
        nodeId: policy.nodeId,
        targetInstanceId: policy.targetInstanceId,
        cwdFolderId: policy.cwdFolderId,
        runtimeCwd: policy.runtimeCwd,
        revision: policy.revision,
      }),
    };
  });

  app.post("/api/node-agent/stories", async (request, reply) => {
    const input = StoryCreateInputSchema.parse(request.body);
    const story = options.commands ? await options.commands.create(input) : await store.create(input);
    void options.onRetentionSettingsChanged?.();
    return reply.code(201).send({ data: story });
  });

  app.get("/api/node-agent/stories/:storyId", async (request) => {
    const { storyId } = StoryParamsSchema.parse(request.params);
    return { data: await store.get(storyId) || (() => { throw Object.assign(new Error("Story was not found."), { code: "STORY_NOT_FOUND", statusCode: 404 }); })() };
  });

  app.patch("/api/node-agent/stories/:storyId", async (request) => {
    const { storyId } = StoryParamsSchema.parse(request.params);
    const input = StoryUpdateInputSchema.parse(request.body);
    const story = options.commands ? await options.commands.update(storyId, input) : await store.update(storyId, input);
    if (input.maxIdleAiSessions !== undefined) void options.onRetentionSettingsChanged?.();
    return { data: story };
  });

  app.get("/api/node-agent/stories/:storyId/settings", async (request) => {
    const { storyId } = StoryParamsSchema.parse(request.params);
    return { data: await store.retentionSettings(storyId) };
  });

  app.get("/api/node-agent/stories/:storyId/settings/context", async (request) => {
    const { storyId } = StoryParamsSchema.parse(request.params);
    if (!options.contextSettings) throw Object.assign(new Error("Story context settings are unavailable."), { code: "STORY_CONTEXT_UNAVAILABLE", statusCode: 503 });
    return { data: StoryContextSettingsSchema.parse(await options.contextSettings.get(storyId)) };
  });

  app.put("/api/node-agent/stories/:storyId/settings/context", async (request) => {
    const { storyId } = StoryParamsSchema.parse(request.params);
    if (!options.contextSettings) throw Object.assign(new Error("Story context settings are unavailable."), { code: "STORY_CONTEXT_UNAVAILABLE", statusCode: 503 });
    const input = StoryContextSettingsUpdateInputSchema.parse(request.body);
    return { data: StoryContextSettingsSchema.parse(await options.contextSettings.update(storyId, input)) };
  });

  app.get("/api/node-agent/stories/:storyId/settings/agent-tools", async (request) => {
    const { storyId } = StoryParamsSchema.parse(request.params);
    if (!options.toolPolicy) throw Object.assign(new Error("Story Agent Tool policy is unavailable."), { code: "STORY_AGENT_TOOL_POLICY_UNAVAILABLE", statusCode: 503 });
    return { data: await options.toolPolicy.settings(storyId) };
  });

  app.post("/api/node-agent/instances/:id/stories/:storyId/context/resolve", async (request) => {
    const { id, storyId } = z.object({
      id: z.string().trim().min(1).max(120),
      storyId: StoryIdSchema,
    }).parse(request.params);
    state.authenticateInstance(id, bearerToken(request.headers));
    if (!options.contextResolution) throw Object.assign(new Error("Story context resolution is unavailable."), { code: "STORY_CONTEXT_UNAVAILABLE", statusCode: 503 });
    const input = StoryContextResolveInputSchema.omit({ storyId: true }).parse(request.body || {});
    return { data: StoryContextResolutionSchema.parse(await options.contextResolution.resolve({ storyId, ...input })) };
  });

  app.post("/api/node-agent/stories/:storyId/actions/:actionId/run", async (request) => {
    const { storyId, actionId } = StoryActionParamsSchema.parse(request.params);
    if (!options.actionExecution) throw Object.assign(new Error("Story Action execution is unavailable."), { code: "STORY_ACTION_EXECUTION_UNAVAILABLE", statusCode: 503 });
    const input = StoryAgentActionRunInputSchema.omit({ actionId: true }).parse(request.body || {});
    return { data: StoryActionRunResultSchema.parse(await options.actionExecution.run(
      storyId,
      actionId,
      input.clientRequestId,
      options.senderControlPlaneIdForRequest?.(request),
    )) };
  });

  app.put("/api/node-agent/stories/:storyId/settings/agent-tools", async (request) => {
    const { storyId } = StoryParamsSchema.parse(request.params);
    if (!options.toolPolicy) throw Object.assign(new Error("Story Agent Tool policy is unavailable."), { code: "STORY_AGENT_TOOL_POLICY_UNAVAILABLE", statusCode: 503 });
    const { policy } = StoryAgentToolPolicyUpdateInputSchema.parse(request.body);
    const settings = await options.toolPolicy.update(storyId, policy);
    const story = await store.get(storyId);
    if (story) store.notifyUpdated(story);
    const resolution = await options.toolPolicy.resolve(storyId);
    await options.onToolPolicyInvalidated?.({ storyId, revision: resolution.revision });
    return { data: settings };
  });

  app.get("/api/node-agent/stories/:storyId/decisions", async (request) => {
    const { storyId } = StoryParamsSchema.parse(request.params);
    if (!options.decisions) throw Object.assign(new Error("Story decisions are unavailable."), { code: "STORY_DECISION_UNAVAILABLE", statusCode: 503 });
    return { data: StoryDecisionListSchema.parse(await options.decisions.list(storyId)) };
  });

  app.get("/api/node-agent/stories/:storyId/decisions/:decisionId", async (request) => {
    const { storyId, decisionId } = StoryDecisionParamsSchema.parse(request.params);
    if (!options.decisions) throw Object.assign(new Error("Story decisions are unavailable."), { code: "STORY_DECISION_UNAVAILABLE", statusCode: 503 });
    return { data: StoryDecisionSchema.parse(await options.decisions.get(storyId, decisionId)) };
  });

  app.post("/api/node-agent/stories/:storyId/decisions/:decisionId/decide", async (request) => {
    const { storyId, decisionId } = StoryDecisionParamsSchema.parse(request.params);
    if (!options.decisions) throw Object.assign(new Error("Story decisions are unavailable."), { code: "STORY_DECISION_UNAVAILABLE", statusCode: 503 });
    const input = StoryDecisionDecideInputSchema.parse(request.body || {});
    return { data: StoryDecisionSchema.parse(await options.decisions.decide(
      storyId,
      decisionId,
      input,
      options.senderControlPlaneIdForRequest?.(request),
    )) };
  });

  app.post("/api/node-agent/stories/:storyId/decisions/:decisionId/cancel", async (request) => {
    const { storyId, decisionId } = StoryDecisionParamsSchema.parse(request.params);
    if (!options.decisions) throw Object.assign(new Error("Story decisions are unavailable."), { code: "STORY_DECISION_UNAVAILABLE", statusCode: 503 });
    const input = StoryDecisionCancelInputSchema.parse(request.body || {});
    return { data: StoryDecisionSchema.parse(await options.decisions.cancel(storyId, decisionId, input)) };
  });

  app.post("/api/node-agent/stories/:storyId/archive", async (request) => ({
    data: options.commands
      ? await options.commands.archive(StoryParamsSchema.parse(request.params).storyId)
      : await store.archive(StoryParamsSchema.parse(request.params).storyId),
  }));

  app.post("/api/node-agent/stories/:storyId/restore", async (request) => ({
    data: options.commands
      ? await options.commands.restore(StoryParamsSchema.parse(request.params).storyId)
      : await store.restore(StoryParamsSchema.parse(request.params).storyId),
  }));

  app.delete("/api/node-agent/stories/:storyId", async (request) => {
    const { storyId } = StoryParamsSchema.parse(request.params);
    if (!options.commands) throw Object.assign(new Error("Story command service is unavailable."), { code: "STORY_COMMAND_UNAVAILABLE", statusCode: 503 });
    return { data: { deleted: await options.commands.delete(storyId) } };
  });

  if (options.scheduler) {
    const scheduler = options.scheduler;
    const requireScopedAutomation = async (storyId: string, automationId: string) => {
      const status = await scheduler.status(automationId);
      if (status.automation.storyId !== storyId) {
        throw Object.assign(new Error("Story Automation belongs to another Story."), { code: "STORY_AUTOMATION_STORY_MISMATCH", statusCode: 409 });
      }
      return status;
    };

    app.get("/api/node-agent/stories/:storyId/automations", async (request) => {
      const { storyId } = StoryParamsSchema.parse(request.params);
      await store.require(storyId);
      return { data: StoryAutomationListSchema.parse({ automations: await scheduler.list(storyId) }) };
    });

    app.post("/api/node-agent/stories/:storyId/automations", async (request, reply) => {
      const { storyId } = StoryParamsSchema.parse(request.params);
      const input = StoryAutomationInputSchema.parse(request.body);
      if (input.storyId !== storyId) throw Object.assign(new Error("Automation storyId does not match the route."), { code: "STORY_AUTOMATION_STORY_MISMATCH", statusCode: 409 });
      return reply.code(201).send({ data: StoryAutomationStatusSchema.parse(await scheduler.create(input)) });
    });

    app.post("/api/node-agent/stories/:storyId/automations/with-action", async (request, reply) => {
      const { storyId } = StoryParamsSchema.parse(request.params);
      if (!options.commands) throw Object.assign(new Error("Story command service is unavailable."), { code: "STORY_COMMAND_UNAVAILABLE", statusCode: 503 });
      const input = StoryAutomationWithActionInputSchema.parse(request.body);
      return reply.code(201).send({ data: StoryAutomationStatusSchema.parse(await options.commands.createAutomationWithAction(storyId, input)) });
    });

    app.get("/api/node-agent/stories/:storyId/automations/:automationId", async (request) => {
      const { storyId, automationId } = StoryAutomationParamsSchema.parse(request.params);
      return { data: StoryAutomationStatusSchema.parse(await requireScopedAutomation(storyId, automationId)) };
    });

    app.patch("/api/node-agent/stories/:storyId/automations/:automationId", async (request) => {
      const { storyId, automationId } = StoryAutomationParamsSchema.parse(request.params);
      await requireScopedAutomation(storyId, automationId);
      return { data: StoryAutomationStatusSchema.parse(await scheduler.update(automationId, StoryAutomationUpdateInputSchema.parse(request.body))) };
    });

    app.delete("/api/node-agent/stories/:storyId/automations/:automationId", async (request) => {
      const { storyId, automationId } = StoryAutomationParamsSchema.parse(request.params);
      await requireScopedAutomation(storyId, automationId);
      return { data: { deleted: await scheduler.delete(automationId) } };
    });

    for (const action of ["enable", "disable"] as const) {
      app.post(`/api/node-agent/stories/:storyId/automations/:automationId/${action}`, async (request) => {
        const { storyId, automationId } = StoryAutomationParamsSchema.parse(request.params);
        await requireScopedAutomation(storyId, automationId);
        return { data: StoryAutomationStatusSchema.parse(await scheduler.setEnabled(automationId, action === "enable")) };
      });
    }

    app.post("/api/node-agent/stories/:storyId/automations/:automationId/run", async (request) => {
      const { storyId, automationId } = StoryAutomationParamsSchema.parse(request.params);
      await requireScopedAutomation(storyId, automationId);
      const input = StoryAutomationManualRunInputSchema.parse(request.body);
      const senderControlPlaneId = options.senderControlPlaneIdForRequest?.(request);
      return { data: senderControlPlaneId
        ? await scheduler.manualRun(automationId, input, senderControlPlaneId)
        : await scheduler.manualRun(automationId, input) };
    });

    app.get("/api/node-agent/stories/:storyId/automations/:automationId/runs", async (request) => {
      const { storyId, automationId } = StoryAutomationParamsSchema.parse(request.params);
      await requireScopedAutomation(storyId, automationId);
      return { data: StoryAutomationRunsSchema.parse({ runs: await scheduler.runs(automationId) }) };
    });
  }

  app.get("/api/node-agent/stories/:storyId/content", async (request) => {
    const { storyId } = StoryParamsSchema.parse(request.params);
    return { data: StoryContentListSchema.parse({ documents: await store.listContent(storyId) }) };
  });

  app.get("/api/node-agent/stories/:storyId/content/file", async (request, reply) => {
    const { storyId } = StoryParamsSchema.parse(request.params);
    const { storyPath } = StoryPathQuerySchema.parse(request.query);
    const content = await store.readContent(storyId, storyPath);
    return sendStoryFile(reply, content.stream, content.revision, content.size);
  });

  app.put("/api/node-agent/stories/:storyId/content/file", { bodyLimit: STORY_DEFAULT_MAX_FILE_BYTES + 1024 }, async (request) => {
    const { storyId } = StoryParamsSchema.parse(request.params);
    const input = StoryWriteQuerySchema.parse(request.query);
    const { storyPath, revision, size } = await store.writeContent(storyId, { ...input, stream: request.body as NodeJS.ReadableStream });
    // Compatibility for v0.0.32: the management upload response remains unchanged;
    // only the controlled-instance Agent boundary receives the authoritative title.
    return { data: { storyPath, revision, size } };
  });

  app.patch("/api/node-agent/stories/:storyId/documents/:storyPath", async (request) => {
    const params = StoryDocumentParamsSchema.parse(request.params);
    const currentPath = StoryPathSchema.parse(decodeURIComponent(params.storyPath));
    return { data: await store.updateDocument(params.storyId, currentPath, StoryDocumentUpdateInputSchema.parse(request.body)) };
  });

  app.delete("/api/node-agent/stories/:storyId/documents/:storyPath", async (request) => {
    const params = StoryDocumentParamsSchema.parse(request.params);
    return { data: { deleted: await store.deleteDocument(params.storyId, StoryPathSchema.parse(decodeURIComponent(params.storyPath))) } };
  });

  app.post("/api/node-agent/stories/:storyId/documents/order", async (request) => {
    const { storyId } = StoryParamsSchema.parse(request.params);
    return { data: await store.reorderDocuments(storyId, request.body) };
  });

  app.get("/api/node-agent/instances/:id/ai-sessions/:sessionId/story-content", async (request) => {
    const { id, sessionId } = InstanceSessionParamsSchema.parse(request.params);
    const story = await storyForSession(state, store, id, sessionId, bearerToken(request.headers));
    await options.toolPolicy?.assertEnabled(story.id, "story_list_content");
    const { page, pageSize } = StoryContentPageInputSchema.parse(request.query || {});
    return { data: StoryContentPageResultSchema.parse(await store.pageContent(story.id, page, pageSize)) };
  });

  app.get("/api/node-agent/instances/:id/story-agent-tools", async (request) => {
    const { id } = z.object({ id: z.string().trim().min(1).max(120) }).parse(request.params);
    const { storyId } = StoryToolResolutionQuerySchema.parse(request.query);
    state.authenticateInstance(id, bearerToken(request.headers));
    if (!options.toolPolicy) throw Object.assign(new Error("Story Agent Tool policy is unavailable."), { code: "STORY_AGENT_TOOL_POLICY_UNAVAILABLE", statusCode: 503 });
    return { data: StoryAgentToolResolutionSchema.parse(await options.toolPolicy.resolve(storyId)) };
  });

  app.get("/api/node-agent/instances/:id/instance-agent-tools", async (request) => {
    const { id } = z.object({ id: z.string().trim().min(1).max(120) }).parse(request.params);
    const instance = state.authenticateInstance(id, bearerToken(request.headers));
    const available = instance.config.thMiniAppToolsEnabled && Boolean(options.thMiniApps) && supportsControlledInstanceThMiniApps(instance.capabilities);
    const debugAvailable = available
      && Boolean(options.thMiniAppDebug)
      && supportsControlledInstanceThMiniAppDebug(instance.capabilities);
    return {
      data: InstanceAgentToolResolutionSchema.parse({
        enabledTools: [
          ...(instance.config.sessionTriggerToolsEnabled ? SESSION_TRIGGER_AGENT_TOOL_NAMES : []),
          ...(instance.config.notificationToolsEnabled ? NOTIFICATION_AGENT_TOOL_NAMES : []),
          ...(instance.config.thctlConnectionToolsEnabled ? THCTL_INSTANCE_AGENT_TOOL_NAMES : []),
          ...(available ? TH_MINI_APP_AGENT_TOOL_NAMES.filter((name) => name !== "th_mini_app_debug_access" || debugAvailable) : []),
        ],
      }),
    };
  });

  app.get("/api/node-agent/instances/:id/ai-sessions/:sessionId/story-agent-tools", async (request) => {
    const { id, sessionId } = InstanceSessionParamsSchema.parse(request.params);
    const story = await storyForSession(state, store, id, sessionId, bearerToken(request.headers));
    if (!options.toolPolicy) throw Object.assign(new Error("Story Agent Tool policy is unavailable."), { code: "STORY_AGENT_TOOL_POLICY_UNAVAILABLE", statusCode: 503 });
    return { data: StoryAgentToolResolutionSchema.parse(await options.toolPolicy.resolve(story.id)) };
  });

  app.post("/api/node-agent/instances/:id/ai-sessions/:sessionId/agent-runs", async (request) => {
    const { id, sessionId } = InstanceSessionParamsSchema.parse(request.params);
    const story = await storyForSession(state, store, id, sessionId, bearerToken(request.headers));
    if (!options.toolPolicy || !options.agentRuns) {
      throw Object.assign(new Error("Story Agent invocation is unavailable."), { code: "STORY_AGENT_INVOCATION_UNAVAILABLE", statusCode: 503 });
    }
    const invocation = AgentInvocationRequestSchema.parse(request.body);
    const entry = await options.toolPolicy.assertAgentInvocation(story.id, invocation.input.agentId, invocation.input.orchestrationId);
    const run = await options.agentRuns.create({
      clientRequestId: invocation.clientRequestId,
      orchestrationId: entry.orchestrationId,
      entryAgentId: entry.agentId,
      input: { prompt: invocation.input.prompt },
      provenance: {
        initiatingInstanceId: id,
        initiatingAiSessionId: sessionId,
        storyId: story.id,
      },
      budget: invocation.input.budget,
    });
    return { data: AgentRunToolResultSchema.parse(await options.agentRuns.waitForToolResult(run.runId, request.signal)) };
  });

  app.post("/api/node-agent/instances/:id/ai-sessions/:sessionId/th-mini-app-agent-tools/:tool", async (request) => {
    const { id, sessionId, tool } = InstanceSessionThMiniAppToolParamsSchema.parse(request.params);
    const { instance } = await sessionForTool(state, id, sessionId, bearerToken(request.headers), options.aiSessionProjection);
    if (!instance.config.thMiniAppToolsEnabled) {
      throw Object.assign(new Error("TH Mini App tools are disabled for this instance."), { code: "AGENT_TOOL_DISABLED", statusCode: 403 });
    }
    if (!options.thMiniApps || !supportsControlledInstanceThMiniApps(instance.capabilities)) {
      throw Object.assign(new Error("TH App Agent tools are unavailable."), { code: "TH_MINI_APP_AGENT_TOOLS_UNAVAILABLE", statusCode: 503 });
    }
    const body = z.object({ input: z.unknown() }).parse(request.body || {});
    if (tool === "th_mini_app_list") {
      const { page, pageSize, retention, source } = ThMiniAppAgentListInputSchema.parse(body.input ?? {});
      const apps = (await options.thMiniApps.listAgentApps(id)).filter(({ record }) =>
        (!retention || retention === record.retention) && (!source || source === (record.storeOrigin ? "store" : "local")));
      const offset = (page - 1) * pageSize;
      return {
        data: ThMiniAppAgentListResultSchema.parse({
          apps: apps.slice(offset, offset + pageSize).map(({ record, metadata }) => projectThMiniApp(record, metadata)),
          pagination: storyAgentPagination(apps.length, page, pageSize),
        }),
      };
    }
    if (tool === "th_mini_app_describe") {
      const input = ThMiniAppAgentDescribeInputSchema.parse(body.input ?? {});
      const result = await options.thMiniApps.getAgentApp(id, input.appId);
      if (!result?.metadata) throw Object.assign(new Error("TH App was not found."), { code: "TH_MINI_APP_NOT_FOUND", statusCode: 404 });
      const { record, metadata } = result;
      return {
        data: ThMiniAppAgentDescribeResultSchema.parse({
          app: ThMiniAppAgentAppSummarySchema.parse({
            instanceId: id,
            appId: record.id,
            ...(record.storyId ? { storyId: record.storyId } : {}),
            name: record.name,
            ...(record.description ? { description: record.description } : {}),
            revision: record.revision,
            status: record.status,
            retention: record.retention,
            source: record.storeOrigin ? "store" : "local",
            hasBackend: Boolean(record.backend),
            surfaces: metadata.surfaces,
            agentToolCount: metadata.agentTools.length,
            updatedAt: record.updatedAt,
          }),
          tools: metadata.agentTools,
        }),
      };
    }
    if (tool === "th_mini_app_present") {
      const input = ThMiniAppAgentPresentInputSchema.parse(body.input ?? {});
      const change = await options.thMiniApps.presentSessionWidget(id, sessionId, input.appId);
      const appRevision = change.snapshot.widget?.appRevision;
      if (!appRevision) throw Object.assign(new Error("TH App could not be presented."), { code: "TH_MINI_APP_NOT_FOUND", statusCode: 404 });
      return {
        data: ThMiniAppAgentPresentResultSchema.parse({
          appId: change.snapshot.widget?.appId ?? input.appId,
          appRevision,
          presented: true,
          reason: change.reason,
        }),
      };
    }
    if (tool === "th_mini_app_close") {
      ThMiniAppAgentCloseInputSchema.parse(body.input ?? {});
      const change = await options.thMiniApps.dismissSessionWidget(id, sessionId);
      return {
        data: ThMiniAppAgentCloseResultSchema.parse({
          cleared: change.snapshot.widget === null,
          revision: change.snapshot.revision,
        }),
      };
    }
    if (tool === "th_mini_app_call") {
      const input = ThMiniAppAgentCallInputSchema.parse(body.input ?? {});
      return {
        data: ThMiniAppToolCallResultSchema.parse(await options.thMiniApps.invokeAgentTool(
          id,
          sessionId,
          input.appId,
          input.name,
          input.arguments,
          request.signal,
        )),
      };
    }
    if (tool === "th_mini_app_checkout") {
      const input = ThMiniAppAgentRevisionInputSchema.extend({ workspace: z.string().min(1).max(4096) }).parse(body.input);
      return { data: ThMiniAppAgentCheckoutResultSchema.parse(await options.thMiniApps.checkout(id, input.appId, input.expectedRevision, input.workspace)) };
    }
    if (tool === "th_mini_app_save" || tool === "th_mini_app_fork") {
      const { appId, expectedRevision } = ThMiniAppAgentRevisionInputSchema.parse(body.input);
      const record = await options.thMiniApps.lifecycle(id, appId, { expectedRevision, action: tool === "th_mini_app_save" ? "save" : "fork" });
      return { data: projectThMiniApp(record) };
    }
    if (tool === "th_mini_app_create") {
      const input = ThMiniAppAgentCreateInputSchema.parse(body.input ?? {});
      const record = await options.thMiniApps.create(id, input);
      return { data: ThMiniAppAgentResultSchema.parse(projectThMiniApp(record)) };
    }
    if (tool === "th_mini_app_debug_access") {
      if (!options.thMiniAppDebug || !supportsControlledInstanceThMiniAppDebug(instance.capabilities)) {
        return {
          data: ThMiniAppDebugAccessResultSchema.parse({
            status: "unsupported",
            code: "TH_MINI_APP_DEBUG_UNSUPPORTED",
            message: "TH App debugging is unavailable for this controlled instance.",
          }),
        };
      }
      const input = ThMiniAppDebugAccessInputSchema.parse(body.input ?? {});
      const expectedHeader = request.headers[TH_MINI_APP_DEBUG_EXPECTED_CONTROL_PLANE_HEADER];
      const expectedControlPlaneId = (Array.isArray(expectedHeader) ? expectedHeader[0] : expectedHeader)?.trim();
      return { data: await options.thMiniAppDebug.access(
        id,
        sessionId,
        input,
        expectedControlPlaneId && expectedControlPlaneId.length <= 160 ? expectedControlPlaneId : undefined,
      ) };
    }
    const input = ThMiniAppAgentUpdateInputSchema.parse(body.input ?? {});
    const updated = await options.thMiniApps.update(id, input.appId, {
      expectedRevision: input.expectedRevision,
      projectPath: input.projectPath,
    });
    const record = input.storyId === undefined
      ? updated
      : await options.thMiniApps.setAgentStory(id, input.appId, updated.stateRevision, input.storyId);
    return { data: ThMiniAppAgentResultSchema.parse(projectThMiniApp(record)) };
  });

  app.post("/api/node-agent/instances/:id/ai-sessions/:sessionId/story-agent-tools/:tool", async (request) => {
    const { id, sessionId, tool } = InstanceSessionToolParamsSchema.parse(request.params);
    const token = bearerToken(request.headers);
    const story = await storyForSession(state, store, id, sessionId, token, options.aiSessionProjection);
    await options.toolPolicy?.assertEnabled(story.id, tool);
    const body = z.object({ input: z.unknown() }).parse(request.body || {});
    const input = STORY_AGENT_TOOL_SCHEMAS[tool].input.parse(body.input ?? {});
    if (tool === "story_delete_content") {
      const { storyPath, expectedRevision } = StoryContentDeleteInputSchema.parse(input);
      return { data: StoryAgentDeleteResultSchema.parse({ deleted: await store.deleteDocument(story!.id, storyPath, expectedRevision) }) };
    }
    if (tool === "story_list_actions") {
      const { page, pageSize } = StoryAgentActionListInputSchema.parse(input);
      const offset = (page - 1) * pageSize;
      const availableInstanceIds = new Set(state.listInstances()
        .filter((instance) => instance.nodeId === state.node.id)
        .map((instance) => instance.id));
      const actions = story.actions.slice(offset, offset + pageSize).map((action) => {
        const unavailableReason = story.archivedAt
          ? "STORY_ARCHIVED" as const
          : !action.targetInstanceId
            ? "STORY_ACTION_TARGET_REQUIRED" as const
            : !availableInstanceIds.has(action.targetInstanceId)
              ? "STORY_ACTION_TARGET_UNAVAILABLE" as const
              : undefined;
        return {
          id: action.id,
          title: action.title,
          promptPreview: action.promptTemplate.slice(0, STORY_AGENT_ACTION_PROMPT_PREVIEW_CHARS),
          promptTruncated: action.promptTemplate.length > STORY_AGENT_ACTION_PROMPT_PREVIEW_CHARS,
          executable: !unavailableReason,
          unavailableReason,
        };
      });
      const totalItems = story.actions.length;
      const data = StoryAgentActionListResultSchema.parse({
        actions,
        pagination: storyAgentPagination(totalItems, page, pageSize),
      });
      return { data };
    }
    if (tool === "story_run_action") {
      if (!options.actionExecution) throw Object.assign(new Error("Story Action execution is unavailable."), { code: "STORY_ACTION_EXECUTION_UNAVAILABLE", statusCode: 503 });
      const action = StoryAgentActionRunInputSchema.parse(input);
      const result = await options.actionExecution.run(story.id, action.actionId, action.clientRequestId);
      return { data: StoryAgentActionRunResultSchema.parse({ session: { instanceId: result.targetInstanceId, sessionId: result.aiSessionId } }) };
    }
    if (tool === "story_list_automations") {
      const { page, pageSize } = StoryAgentAutomationListInputSchema.parse(input);
      if (!options.scheduler) throw Object.assign(new Error("Story Automation scheduler is unavailable."), { code: "STORY_AUTOMATION_UNAVAILABLE", statusCode: 503 });
      const statuses = await options.scheduler.list(story.id);
      const offset = (page - 1) * pageSize;
      return { data: STORY_AGENT_TOOL_SCHEMAS[tool].output.parse({
        automations: statuses.slice(offset, offset + pageSize).map(projectAgentAutomationStatus),
        pagination: storyAgentPagination(statuses.length, page, pageSize),
      }) };
    }
    if (tool === "story_set_automation") {
      if (!options.scheduler) throw Object.assign(new Error("Story Automation scheduler is unavailable."), { code: "STORY_AUTOMATION_UNAVAILABLE", statusCode: 503 });
      const { automationId, expectedUpdatedAt, ...patch } = StoryAgentAutomationSetInputSchema.parse(input);
      if (automationId === undefined) {
        const automation = StoryAgentAutomationCreateInputSchema.parse(patch);
        const created = await options.scheduler.create({ storyId: story.id, ...automation });
        return { data: STORY_AGENT_TOOL_SCHEMAS[tool].output.parse(projectAgentAutomationStatus(created)) };
      }
      const current = await options.scheduler.status(automationId);
      if (current.automation.storyId !== story.id) throw automationScopeError();
      return { data: STORY_AGENT_TOOL_SCHEMAS[tool].output.parse(projectAgentAutomationStatus(await options.scheduler.update(automationId, patch, expectedUpdatedAt))) };
    }
    if (tool === "story_delete_automation") {
      if (!options.scheduler) throw Object.assign(new Error("Story Automation scheduler is unavailable."), { code: "STORY_AUTOMATION_UNAVAILABLE", statusCode: 503 });
      const { automationId, expectedUpdatedAt } = StoryAgentAutomationDeleteInputSchema.parse(input);
      const current = await options.scheduler.status(automationId);
      if (current.automation.storyId !== story.id) throw automationScopeError();
      return { data: StoryAgentDeleteResultSchema.parse({ deleted: await options.scheduler.delete(automationId, expectedUpdatedAt) }) };
    }
    if (tool === "story_run_automation") {
      if (!options.scheduler) throw Object.assign(new Error("Story Automation scheduler is unavailable."), { code: "STORY_AUTOMATION_UNAVAILABLE", statusCode: 503 });
      const { automationId, clientRequestId } = StoryAgentAutomationRunInputSchema.parse(input);
      const current = await options.scheduler.status(automationId);
      if (current.automation.storyId !== story.id) throw automationScopeError();
      return { data: STORY_AGENT_TOOL_SCHEMAS[tool].output.parse(projectAgentAutomationRun(await options.scheduler.manualRun(automationId, { clientRequestId }))) };
    }
    if (tool === "story_list_automation_runs") {
      if (!options.scheduler) throw Object.assign(new Error("Story Automation scheduler is unavailable."), { code: "STORY_AUTOMATION_UNAVAILABLE", statusCode: 503 });
      const { automationId, page, pageSize } = StoryAgentAutomationRunsInputSchema.parse(input);
      const current = await options.scheduler.status(automationId);
      if (current.automation.storyId !== story.id) throw automationScopeError();
      const runs = await options.scheduler.runs(automationId);
      const offset = (page - 1) * pageSize;
      return { data: STORY_AGENT_TOOL_SCHEMAS[tool].output.parse({
        runs: runs.slice(offset, offset + pageSize).map(projectAgentAutomationRun),
        pagination: storyAgentPagination(runs.length, page, pageSize),
      }) };
    }
    const caller = { instanceId: id, sessionId, storyId: story.id };
    if (tool === "story_request_decision") {
      if (!options.decisions) throw Object.assign(new Error("Story decisions are unavailable."), { code: "STORY_DECISION_UNAVAILABLE", statusCode: 503 });
      const { session } = await storySessionForTool(state, store, id, sessionId, bearerToken(request.headers), options.aiSessionProjection);
      const decision = await options.decisions.register(
        { storyId: story.id, sessionId, turnId: session.activeTurnId },
        STORY_AGENT_TOOL_SCHEMAS[tool].input.parse(input),
      );
      return { data: StoryAgentDecisionRequestResultSchema.parse({ decisionId: decision.id, status: decision.status }) };
    }
    if (tool === "story_list_ai_sessions") {
      if (!options.aiSessionRead) throw Object.assign(new Error("Story AI Session read is unavailable."), { code: "STORY_AI_SESSION_READ_UNAVAILABLE", statusCode: 503 });
      const { page, pageSize } = StoryAgentAiSessionListInputSchema.parse(input);
      return { data: StoryAgentAiSessionListResultSchema.parse(options.aiSessionRead.list(caller, page, pageSize)) };
    }
    if (tool === "story_get_ai_session") {
      if (!options.aiSessionRead) throw Object.assign(new Error("Story AI Session read is unavailable."), { code: "STORY_AI_SESSION_READ_UNAVAILABLE", statusCode: 503 });
      const target = StoryAgentAiSessionGetInputSchema.parse(input);
      return { data: StoryAgentAiSessionGetResultSchema.parse(await options.aiSessionRead.get(caller, target.instanceId, target.sessionId, target.page, target.pageSize)) };
    }
    if (tool === "story_get_ai_session_turn") {
      if (!options.aiSessionRead) throw Object.assign(new Error("Story AI Session read is unavailable."), { code: "STORY_AI_SESSION_READ_UNAVAILABLE", statusCode: 503 });
      const target = StoryAgentAiSessionTurnInputSchema.parse(input);
      return { data: StoryAgentAiSessionTurnResultSchema.parse(await options.aiSessionRead.turn(
        caller,
        target.instanceId,
        target.sessionId,
        target.turnId,
        target.page,
        target.pageSize,
        target.maxTextChars,
      )) };
    }
    throw Object.assign(new Error("Story Agent Tool is not implemented."), { code: "STORY_AGENT_TOOL_NOT_IMPLEMENTED", statusCode: 501 });
  });

  app.get("/api/node-agent/instances/:id/ai-sessions/:sessionId/story-content/file", async (request, reply) => {
    const { id, sessionId } = InstanceSessionParamsSchema.parse(request.params);
    const story = await storyForSession(state, store, id, sessionId, bearerToken(request.headers));
    await options.toolPolicy?.assertEnabled(story.id, "story_get_content");
    const { storyPath } = StoryPathQuerySchema.parse(request.query);
    const content = await store.readContent(story.id, storyPath);
    return sendStoryFile(reply, content.stream, content.revision, content.size);
  });

  app.put("/api/node-agent/instances/:id/ai-sessions/:sessionId/story-content/file", {
    bodyLimit: STORY_DEFAULT_MAX_FILE_BYTES + 1024,
  }, async (request) => {
    const { id, sessionId } = InstanceSessionParamsSchema.parse(request.params);
    const story = await storyForSession(state, store, id, sessionId, bearerToken(request.headers));
    await options.toolPolicy?.assertEnabled(story.id, "story_set_content");
    const input = StoryWriteQuerySchema.parse(request.query);
    return { data: await store.writeContent(story.id, {
      ...input,
      stream: request.body as NodeJS.ReadableStream,
    }) };
  });

  app.put("/api/node-agent/instances/:id/ai-sessions/:sessionId/story", async (request) => {
    const { id, sessionId } = InstanceSessionParamsSchema.parse(request.params);
    const instance = state.requireInstance(id);
    const body = z.object({ storyId: StoryIdSchema.nullable() }).parse(request.body || {});
    if (body.storyId) {
      const story = await store.get(body.storyId);
      if (!story) throw Object.assign(new Error("Story belongs to another node or was not found."), { code: "STORY_NODE_MISMATCH", statusCode: 409 });
      if (story.archivedAt) throw Object.assign(new Error("Archived Story cannot receive new Session associations."), { code: "STORY_ARCHIVED", statusCode: 409 });
      await options.assistantStories?.assertSessionAssociation({ storyId: story.id, instanceId: instance.id, sessionId });
    }
    if (!options.fetchImpl || !options.resolveInstanceWeb || !instance.registrationToken) {
      throw Object.assign(new Error("Managed instance Session association is unavailable."), { code: "STORY_SESSION_ASSOCIATION_UNAVAILABLE", statusCode: 503 });
    }
    const base = await options.resolveInstanceWeb(instance);
    const response = await options.fetchImpl(`${base}/api/ai-sessions/${encodeURIComponent(sessionId)}/story`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${instance.registrationToken}` },
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(payload.error?.message || "Controlled instance rejected Story association."), { code: payload.error?.code || "STORY_SESSION_ASSOCIATION_FAILED", statusCode: response.status });
    return payload;
  });
}

function automationScopeError() {
  return Object.assign(new Error("Story Automation belongs to another Story."), { code: "STORY_AUTOMATION_STORY_MISMATCH", statusCode: 409 });
}
