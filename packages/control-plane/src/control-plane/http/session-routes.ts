import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import fs from "node:fs";
import crypto from "node:crypto";
import { Readable, Transform } from "node:stream";
import { z } from "zod";
import { PROXY_HOP_BY_HOP_HEADERS } from "@task-handoff/core/core/http-proxy";
import { AI_SESSION_ATTACHMENT_DRAFT_STREAM_BODY_LIMIT, AI_SESSION_ATTACHMENT_DRAFT_STREAM_CHUNK_BYTES, AI_SESSION_ATTACHMENT_UPLOAD_BODY_LIMIT, AI_SESSION_DEFAULT_MAX_FILE_ATTACHMENT_BYTES, AiSessionApprovalInputSchema, AiSessionAttachmentDraftSchema, AiSessionAttachmentDraftStreamCreateInputSchema, AiSessionAttachmentDraftStreamIdSchema, AiSessionAttachmentDraftStreamOffsetQuerySchema, AiSessionAttachmentDraftStreamOffsetSchema, AiSessionAttachmentDraftUploadQuerySchema, AiSessionCloseInputSchema, AiSessionCommandInputSchema, AiSessionCreateRefInputSchema, AiSessionForkInputSchema, AiSessionMentionFileSearchInputSchema, AiSessionMessageRefInputSchema, AiSessionModelSelectionInputSchema, AiSessionOpenAppInputSchema, AiSessionQueueEditInputSchema, AiSessionQueuePauseInputSchema, AiSessionQueueReorderInputSchema, AiSessionReasoningEffortInputSchema, AiSessionRenameInputSchema, AiSessionResumeInputSchema, AiSessionResourceMentionQuerySchema, AiSessionSideChatCreateInputSchema, AiSessionTimelineSyncInputSchema, AiSessionWorkspaceCheckoutInputSchema, AiSessionsSyncRequestSchema, isAiSessionInlineImageMime, normalizeAiSessionBuiltinProviders, projectAiSessionDeltaForConsumer, projectAiSessionHistoryItemForConsumer, projectAiSessionsSnapshotForConsumer, type AiSessionHierarchyConsumer, type AiSessionsSyncResponse } from "@task-handoff/protocol/ai-sessions";
import type { ControlPlaneService } from "../application/service.ts";
import type { ControlPlaneAuth } from "../auth/service.ts";
import { createId } from "@task-handoff/runtime-shared/persistence/store";
import { AppTerminalInputSchema } from "@task-handoff/protocol/app-sessions";
import { AiSessionSetColorTagInputSchema, AiSessionSetPinnedInputSchema, AiSessionTagColorSchema } from "@task-handoff/protocol/ai-sessions";
import { AppProfileCreateInputSchema, AppProfileRenameInputSchema } from "@task-handoff/protocol/app-profiles";
import type { ControlPlaneEventBus } from "../events/bus.ts";
import type { ControlPlaneAiSessionAggregator } from "../sessions/ai-session-aggregator.ts";
import { searchControlPlaneAiSessionHistory } from "../sessions/ai-session-history-search.ts";
import { ControlPlaneAiSessionHistorySearchInputSchema } from "@task-handoff/protocol/ai-sessions";
import type { ControlPlaneAppSessionAggregator } from "../sessions/app-session-aggregator.ts";
import type { AiSessionAttachmentStore } from "../sessions/ai-session-attachments.ts";
import type { AiSessionAttachmentCache } from "../sessions/ai-session-attachment-cache.ts";
import { appendServerTiming, clientRequestTraceId, serverTimingDuration, traceId as normalizedTraceId, TRACE_ID_HEADER, type RequestTimingDiagnostics } from "@task-handoff/runtime-shared/http/server-timing";
import {
  IdParamsSchema,
  InstanceSessionParamsSchema,
  InstanceSessionAttachmentParamsSchema,
  InstanceSessionTurnParamsSchema,
  InstanceSessionQueueParamsSchema,
  InstanceSessionSideChatParamsSchema,
} from "./route-params.ts";
import { assertRequestInstanceVisible, requestCanAccessInstance, requestVisibleInstanceIds } from "./access-projection.ts";
import { controlPlaneRequestActor } from "./request-actor.ts";
import { registerNotificationCenter } from "./notification-center.ts";
import { nodeJson } from "./node-agent-request.ts";
import { errorDiagnostic } from "../common/helpers.ts";
import { parseResponse } from "@task-handoff/protocol/response-validation";
import { STORY_TEXT_PREVIEW_MAX_BYTES, StoryContentListSchema, StoryContentPreviewSchema } from "@task-handoff/protocol/stories";
import { AiSessionCreationMentionFileSearchInputSchema } from "@task-handoff/protocol/repository";
import { AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER, AI_SESSION_INSTANCE_MENTIONS_HEADER, AI_SESSION_MENTIONS_HEADER, AI_SESSION_RESOURCE_MENTIONS_HEADER, AiSessionBrowserTargetMentionQuerySchema, AiSessionTerminalSnapshotQuerySchema } from "@task-handoff/protocol/ai-sessions";

const AiSessionWorkspaceQuerySchema = z.object({ cwdFolderId: z.string().trim().min(1).max(120).optional() });
const AiSessionProjectionQuerySchema = z.object({
  revision: z.string().trim().min(1).max(64).optional(),
  resourceMentions: z.enum(["1"]).optional(),
  browserTargetMentions: z.enum(["1"]).optional(),
  instanceMentions: z.enum(["1"]).optional(),
});
const AiSessionToolImageParamsSchema = InstanceSessionTurnParamsSchema.extend({ activityId: z.string().trim().min(1).max(240) });
const AiSessionTranscriptQuerySchema = z.object({ tail: z.coerce.number().int().min(1).max(1000).optional() });
const AppSessionLogsQuerySchema = z.object({ maxBytes: z.coerce.number().int().min(1024).max(512 * 1024).optional() });
const StoryContentFileQuerySchema = z.object({ storyPath: z.string().trim().min(1).max(1024) });
const AttachmentDraftStreamParamsSchema = z.object({
  id: z.string().trim().min(1),
  attachmentId: AiSessionAttachmentDraftStreamIdSchema,
});

type StreamingProxyResponse = { status: number; headers: Record<string, string>; body: ReadableStream<Uint8Array> | null };

/** 二进制/流式实例响应原样透传；错误状态仍是实例的 JSON 错误信封。 */
function replyInstanceStream(reply: FastifyReply, response: StreamingProxyResponse) {
  for (const [key, value] of Object.entries(response.headers)) {
    const lower = key.toLowerCase();
    if (PROXY_HOP_BY_HOP_HEADERS.has(lower) || lower === "content-encoding") continue;
    reply.header(key, value);
  }
  if (!response.body) return reply.code(response.status).send();
  const readable = Readable.fromWeb(response.body as never);
  reply.raw.once("close", () => readable.destroy());
  return reply.code(response.status).send(readable);
}

export type RegisterSessionRoutesOptions = {
  auth: ControlPlaneAuth;
  app: FastifyInstance;
  service: ControlPlaneService;
  events: ControlPlaneEventBus;
  appSessionAggregator: ControlPlaneAppSessionAggregator;
  aiSessionAggregator: ControlPlaneAiSessionAggregator;
  aiSessionAttachments: AiSessionAttachmentStore;
  aiSessionAttachmentCache: AiSessionAttachmentCache;
};

const AppLaunchRequestSchema = z
  .object({
    appId: z.string().trim().min(1).max(120).default("terminal-tty"),
    cwdFolderId: z.string().trim().min(1).max(120).optional(),
    options: z.record(z.string(), z.unknown()).default({}),
  })
  .default({ appId: "terminal-tty", options: {} });

const AppSessionRenameRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
  });

const AppSessionAccessRevokeRequestSchema = z
  .object({ token: z.string().trim().min(1).max(512) });

const EmptyRequestSchema = z.object({});

const AppProfileParamsSchema = z
  .object({
    id: z.string().trim().min(1).max(160),
    appId: z.string().trim().min(1).max(120),
  });

const AppProfileTargetParamsSchema = AppProfileParamsSchema.extend({
  profileId: z.string().trim().min(1).max(120),
});

function attachmentName(disposition: string | undefined, fallback: string) {
  if (!disposition) return fallback;
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  if (encoded) {
    try { return decodeURIComponent(encoded); } catch {}
  }
  const quoted = /filename="([^"]+)"/i.exec(disposition)?.[1];
  return quoted || fallback;
}

async function proxyData(response: { status: number; body: ReadableStream<Uint8Array> | null }) {
  let payload: { data?: unknown; error?: { code?: string; message?: string } } = {};
  if (response.body) {
    try { payload = await new Response(response.body).json() as typeof payload; } catch {}
  }
  if (response.status < 200 || response.status >= 300) {
    throw Object.assign(new Error(payload.error?.message || `Controlled instance attachment request failed with HTTP ${response.status}.`), {
      statusCode: response.status,
      code: payload.error?.code || "AI_SESSION_ATTACHMENT_UPLOAD_FAILED",
    });
  }
  return payload.data;
}

function parseAttachmentProtocolResponse<T>(schema: z.ZodType<T>, value: unknown, phase: string) {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw Object.assign(new Error(`Controlled instance returned an invalid attachment ${phase} response: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "response"}: ${issue.message}`).join("; ")}`), {
    statusCode: 502,
    code: "AI_SESSION_ATTACHMENT_PROTOCOL_INVALID",
  });
}

function assertAttachmentUploadSize(kind: "image" | "file", size: number, maxFileAttachmentBytes: number) {
  if (kind === "file" && size >= maxFileAttachmentBytes) {
    throw Object.assign(new Error(`File attachment must be smaller than ${maxFileAttachmentBytes} bytes.`), {
      statusCode: 413,
      code: "AI_SESSION_ATTACHMENTS_TOO_LARGE",
    });
  }
}

async function attachmentChunkBuffer(body: Readable | Buffer | Uint8Array | undefined) {
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (!body) throw Object.assign(new Error("Attachment chunk body is required."), { statusCode: 400, code: "AI_SESSION_ATTACHMENT_CHUNK_REQUIRED" });
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const raw of body) {
    const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    size += chunk.length;
    if (size > AI_SESSION_ATTACHMENT_DRAFT_STREAM_BODY_LIMIT) {
      throw Object.assign(new Error("Attachment chunk is too large."), { statusCode: 413, code: "AI_SESSION_ATTACHMENT_CHUNK_TOO_LARGE" });
    }
    chunks.push(chunk);
  }
  if (size === 0) throw Object.assign(new Error("Attachment chunk body is required."), { statusCode: 400, code: "AI_SESSION_ATTACHMENT_CHUNK_REQUIRED" });
  return chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, size);
}

function requestCachedVisibleInstanceIds(service: ControlPlaneService, request: FastifyRequest) {
  return new Set(service.cachedControlledInstanceAccess()
    .filter((instance) => requestCanAccessInstance(request, instance))
    .map((instance) => instance.id));
}

export function registerSessionRoutes({
  auth,
  app,
  service,
  events,
  appSessionAggregator,
  aiSessionAggregator,
  aiSessionAttachments,
  aiSessionAttachmentCache,
}: RegisterSessionRoutesOptions) {
  registerNotificationCenter(app, service, events, async (request) => {
    const header = request.headers.authorization;
    if (!header?.startsWith("Bearer ")) return;
    return (await auth.sessions.resolve(header.slice(7), ["mobile"]))?.session;
  });
  app.get("/api/app-sessions", async (request) => {
    const query = z.object({
      refresh: z.string().optional(),
      instanceId: z.string().trim().min(1).optional(),
      streamId: z.string().trim().min(1).optional(),
      sinceRevision: z.string().optional(),
    }).parse(request.query || {});
    if (query.instanceId) await assertRequestInstanceVisible(service, request, query.instanceId);
    if (query.sinceRevision !== undefined) {
      const sinceRevision = Number(query.sinceRevision);
      if (!Number.isInteger(sinceRevision) || sinceRevision < 0) {
        const error = new Error("sinceRevision must be a non-negative integer.");
        Object.assign(error, { statusCode: 400, code: "APP_SESSION_DELTA_INVALID" });
        throw error;
      }
      if (!query.streamId) {
        const error = new Error("streamId is required with sinceRevision.");
        Object.assign(error, { statusCode: 400, code: "APP_SESSION_DELTA_INVALID" });
        throw error;
      }
      return { data: await appSessionAggregator.delta({ instanceId: query.instanceId, streamId: query.streamId, sinceRevision }) };
    }
    const view = await appSessionAggregator.list({
      refresh: query.refresh === "true" || query.refresh === "1",
      instanceId: query.instanceId,
    });
    const visibleInstanceIds = await requestVisibleInstanceIds(service, request);
    return { data: {
      ...view,
      instances: view.instances.filter((entry) => visibleInstanceIds.has(entry.instanceId) && (!query.instanceId || entry.instanceId === query.instanceId)),
    } };
  });

  app.post("/api/controlled-instances/:id/apps/sessions", async (request) => {
    const params = IdParamsSchema.parse(request.params);
    const parsed = AppLaunchRequestSchema.parse(request.body);
    const session = await service.launchAppSession(params.id, parsed.appId, {
      ...parsed.options,
      ...(parsed.cwdFolderId ? { cwdFolderId: parsed.cwdFolderId } : {}),
    });
    events.publish("instance.app-session.launched", { instanceId: params.id, sessionId: typeof session.id === "string" ? session.id : undefined, appId: parsed.appId });
    return { data: session };
  });
  app.get("/api/controlled-instances/:id/apps/:appId/profiles", async (request) => {
    const params = AppProfileParamsSchema.parse(request.params);
    return { data: await service.listAppProfiles(params.id, params.appId) };
  });
  app.post("/api/controlled-instances/:id/apps/:appId/profiles", async (request) => {
    const params = AppProfileParamsSchema.parse(request.params);
    const input = AppProfileCreateInputSchema.parse(request.body);
    return { data: await service.createAppProfile(params.id, params.appId, input.name) };
  });
  app.patch("/api/controlled-instances/:id/apps/:appId/profiles/:profileId", async (request) => {
    const params = AppProfileTargetParamsSchema.parse(request.params);
    const input = AppProfileRenameInputSchema.parse(request.body);
    return { data: await service.renameAppProfile(params.id, params.appId, params.profileId, input.name) };
  });
  app.post("/api/controlled-instances/:id/apps/:appId/profiles/:profileId/default", async (request) => {
    const params = AppProfileTargetParamsSchema.parse(request.params);
    return { data: await service.setDefaultAppProfile(params.id, params.appId, params.profileId) };
  });
  app.delete("/api/controlled-instances/:id/apps/:appId/profiles/:profileId", async (request) => {
    const params = AppProfileTargetParamsSchema.parse(request.params);
    await service.deleteAppProfile(params.id, params.appId, params.profileId);
    return { data: { removed: true } };
  });
  app.post("/api/controlled-instances/:id/apps/sessions/:sessionId/stop", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const session = await service.stopAppSession(params.id, params.sessionId);
    events.publish("instance.app-session.stopped", { instanceId: params.id, sessionId: params.sessionId });
    return { data: session };
  });
  app.post("/api/controlled-instances/:id/apps/sessions/:sessionId/restart", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const session = await service.restartAppSession(params.id, params.sessionId);
    events.publish("instance.app-session.restarted", {
      instanceId: params.id,
      sessionId: params.sessionId,
      appSessionId: typeof session.id === "string" ? session.id : undefined,
    });
    return { data: session };
  });
  app.patch("/api/controlled-instances/:id/apps/sessions/:sessionId", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const parsed = AppSessionRenameRequestSchema.parse(request.body);
    const session = await service.renameAppSession(params.id, params.sessionId, parsed.title);
    events.publish("instance.app-session.renamed", { instanceId: params.id, sessionId: params.sessionId, title: parsed.title });
    return { data: session };
  });
  app.get("/api/controlled-instances/:id/apps/sessions/:sessionId/logs", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const query = AppSessionLogsQuerySchema.parse(request.query || {});
    return { data: await service.appSessionLogs(params.id, params.sessionId, query.maxBytes) };
  });
  app.get<{ Querystring: { tail?: string } }>("/api/controlled-instances/:id/apps/sessions/:sessionId/terminal-snapshot", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const parsed = AiSessionTerminalSnapshotQuerySchema.safeParse(request.query || {});
    if (!parsed.success) {
      throw Object.assign(new Error("Terminal snapshot tail must be an integer between 1 and 2000."), {
        statusCode: 400,
        code: "APP_TERMINAL_SNAPSHOT_INVALID",
      });
    }
    return { data: await service.appSessionTerminalSnapshot(params.id, params.sessionId, parsed.data.tail) };
  });
  app.post("/api/controlled-instances/:id/apps/sessions/:sessionId/terminal-input", async (request) => {
    const { id: instanceId, sessionId } = InstanceSessionParamsSchema.parse(request.params);
    const input = AppTerminalInputSchema.safeParse(request.body);
    if (!input.success) throw Object.assign(new Error("Invalid terminal input."), { statusCode: 400, code: "APP_TERMINAL_INPUT_INVALID" });
    const actor = controlPlaneRequestActor(request);
    let accepted = false;
    try {
      const data = await service.appSessionTerminalInput(instanceId, sessionId, input.data);
      accepted = data.accepted;
      return { data };
    } finally {
      await auth.users.store.audit.put({
        id: createId("uaudit"), action: "app-session.terminal-input", targetType: "app-session", targetId: sessionId,
        ...(actor?.type === "user" || actor?.type === "chat-bridge" ? { actorUserId: actor.userId } : {}),
        details: {
          instanceId, actorType: actor?.type, result: accepted ? "accepted" : "unconfirmed",
          ...(actor?.type === "cloud-account" ? { accountId: actor.accountId, deviceSessionId: actor.deviceSessionId } : {}),
          ...(actor?.type === "chat-bridge" ? { bridgeId: actor.bridgeId } : {}),
        },
        createdAt: new Date().toISOString(),
      }).catch(() => request.log.error({ instanceId, sessionId }, "Terminal input audit failed"));
    }
  });
  app.get("/api/controlled-instances/:id/apps/sessions/:sessionId/screenshot", async (request, reply) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    return replyInstanceStream(reply, await service.appSessionScreenshot(params.id, params.sessionId));
  });
  app.post("/api/controlled-instances/:id/apps/sessions/:sessionId/access", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    EmptyRequestSchema.parse(request.body || {});
    const actor = controlPlaneRequestActor(request);
    const access = await service.createAppSessionAccessToken({
      instanceId: params.id,
      sessionId: params.sessionId,
      ...(actor?.type === "user" ? {
        authorization: {
          userId: actor.userId,
          authorizationRevision: actor.authorizationRevision,
        },
      } : {}),
    });
    return {
      data: {
        mode: access.mode,
        url: `/apps/access/${access.mode}?token=${encodeURIComponent(access.token)}`,
        token: access.token,
        expiresAt: access.expiresAt,
      },
    };
  });
  app.delete("/api/controlled-instances/:id/apps/sessions/:sessionId/access", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const input = AppSessionAccessRevokeRequestSchema.parse(request.body || {});
    service.revokeAppSessionAccessToken(input.token, { instanceId: params.id, sessionId: params.sessionId });
    return { data: { revoked: true } };
  });
  app.get("/api/controlled-instances/:id/app-sessions", async (request) => {
    const params = IdParamsSchema.parse(request.params);
    const view = await appSessionAggregator.list();
    const entry = view.instances.find((item) => item.instanceId === params.id);
    return { data: entry?.appSessions || { runningCount: 0, problemCount: 0, sessions: [], updatedAt: new Date().toISOString() } };
  });
  app.get<{ Querystring: { agents?: string; hierarchy?: string; builtinProviders?: string | string[] } }>("/api/controlled-instances/:id/ai-sessions/history", async (request) => {
    const params = IdParamsSchema.parse(request.params);
    const agents = request.query.agents?.split(",").map((agent) => agent.trim()).filter(Boolean);
    const history = await service.listAiSessionHistory(params.id, agents);
    const consumer: AiSessionHierarchyConsumer = {
      subagents: request.query.hierarchy === "subagents",
      builtinProviders: normalizeAiSessionBuiltinProviders(request.query.builtinProviders),
    };
    return { data: { ...history, items: history.items.map((item) => projectAiSessionHistoryItemForConsumer(item, consumer)) } };
  });
  app.get<{ Querystring: { hierarchy?: string; resourceMentions?: string; browserTargetMentions?: string; instanceMentions?: string; builtinProviders?: string | string[] } }>("/api/controlled-instances/:id/ai-sessions/history/:sessionId", async (request, reply) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    reply.header("Vary", `${AI_SESSION_MENTIONS_HEADER}, ${AI_SESSION_RESOURCE_MENTIONS_HEADER}, ${AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER}, ${AI_SESSION_INSTANCE_MENTIONS_HEADER}`);
    const detail = await service.getAiSessionHistoryDetail(
      params.id,
      params.sessionId,
      request.headers[AI_SESSION_MENTIONS_HEADER] === "1",
      request.headers[AI_SESSION_RESOURCE_MENTIONS_HEADER] === "1" || request.query.resourceMentions === "1",
      request.headers[AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER] === "1" || request.query.browserTargetMentions === "1",
      request.headers[AI_SESSION_INSTANCE_MENTIONS_HEADER] === "1" || request.query.instanceMentions === "1",
    );
    const consumer: AiSessionHierarchyConsumer = {
      subagents: request.query.hierarchy === "subagents",
      builtinProviders: normalizeAiSessionBuiltinProviders(request.query.builtinProviders),
    };
    return { data: { ...detail, item: projectAiSessionHistoryItemForConsumer(detail.item, consumer) } };
  });
  app.get<{ Querystring: { revision?: string; resourceMentions?: string; browserTargetMentions?: string; instanceMentions?: string } }>("/api/controlled-instances/:id/ai-sessions/:sessionId", async (request, reply) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const query = AiSessionProjectionQuerySchema.parse(request.query || {});
    reply.header("Vary", `${AI_SESSION_RESOURCE_MENTIONS_HEADER}, ${AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER}, ${AI_SESSION_INSTANCE_MENTIONS_HEADER}`);
    return { data: await service.getAiSessionDetail(
      params.id,
      params.sessionId,
      query.revision,
      request.headers[AI_SESSION_RESOURCE_MENTIONS_HEADER] === "1" || query.resourceMentions === "1",
      request.headers[AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER] === "1" || query.browserTargetMentions === "1",
      request.headers[AI_SESSION_INSTANCE_MENTIONS_HEADER] === "1" || query.instanceMentions === "1",
    ) };
  });
  app.get("/api/controlled-instances/:id/ai-sessions/:sessionId/turns", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const query = AiSessionProjectionQuerySchema.parse(request.query || {});
    return { data: await service.getAiSessionTurnIndex(params.id, params.sessionId, query.revision) };
  });
  app.get("/api/controlled-instances/:id/ai-sessions/:sessionId/active-message", async (request, reply) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    reply.header("Cache-Control", "no-store");
    return { data: await service.getAiSessionActiveMessage(params.id, params.sessionId) };
  });
  app.get<{ Querystring: { revision?: string; resourceMentions?: string; browserTargetMentions?: string; instanceMentions?: string } }>("/api/controlled-instances/:id/ai-sessions/:sessionId/turns/:turnId", async (request, reply) => {
    const params = InstanceSessionTurnParamsSchema.parse(request.params);
    const query = AiSessionProjectionQuerySchema.parse(request.query || {});
    reply.header("Vary", `${AI_SESSION_MENTIONS_HEADER}, ${AI_SESSION_RESOURCE_MENTIONS_HEADER}, ${AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER}, ${AI_SESSION_INSTANCE_MENTIONS_HEADER}`);
    return { data: await service.getAiSessionTurnBody(
      params.id,
      params.sessionId,
      params.turnId,
      query.revision,
      request.headers[AI_SESSION_MENTIONS_HEADER] === "1",
      request.headers[AI_SESSION_RESOURCE_MENTIONS_HEADER] === "1" || query.resourceMentions === "1",
      request.headers[AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER] === "1" || query.browserTargetMentions === "1",
      request.headers[AI_SESSION_INSTANCE_MENTIONS_HEADER] === "1" || query.instanceMentions === "1",
    ) };
  });
  app.post<{ Params: { id: string }; Querystring: Record<string, unknown> }>("/api/controlled-instances/:id/ai-session-attachments/draft-streams", async (request, reply) => {
    const params = IdParamsSchema.parse(request.params);
    const input = AiSessionAttachmentDraftUploadQuerySchema.parse(request.query);
    const instance = await service.requireControlledInstance(params.id, true);
    const maxFileAttachmentBytes = instance.config.aiSessionMaxFileAttachmentBytes ?? AI_SESSION_DEFAULT_MAX_FILE_ATTACHMENT_BYTES;
    assertAttachmentUploadSize(input.kind, input.size, maxFileAttachmentBytes);
    const attachmentId = `cia_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
    const target = "/api/ai-session-attachments/draft-streams";
    let created = false;
    try {
      const response = await proxyData(await service.proxyInstanceHttp(params.id, target, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(AiSessionAttachmentDraftStreamCreateInputSchema.parse({ attachmentId, ...input })),
      }));
      created = true;
      const started = parseAttachmentProtocolResponse(AiSessionAttachmentDraftStreamOffsetSchema, response, "start");
      if (started.attachmentId !== attachmentId || started.offset !== 0) {
        throw Object.assign(new Error("Controlled instance returned an invalid attachment upload offset."), { statusCode: 502, code: "AI_SESSION_ATTACHMENT_OFFSET_MISMATCH" });
      }
      return reply.code(201).send({ data: started });
    } catch (error) {
      if (created) void service.proxyInstanceHttp(params.id, `${target}/${encodeURIComponent(attachmentId)}`, { method: "DELETE" }).catch(() => undefined);
      throw error;
    }
  });
  app.put<{ Params: { id: string; attachmentId: string }; Querystring: Record<string, unknown>; Body: Readable | Buffer }>("/api/controlled-instances/:id/ai-session-attachments/draft-streams/:attachmentId", { bodyLimit: AI_SESSION_ATTACHMENT_DRAFT_STREAM_BODY_LIMIT }, async (request) => {
    const params = AttachmentDraftStreamParamsSchema.parse(request.params);
    const { offset } = AiSessionAttachmentDraftStreamOffsetQuerySchema.parse(request.query);
    const chunk = await attachmentChunkBuffer(request.body);
    const acknowledged = parseAttachmentProtocolResponse(AiSessionAttachmentDraftStreamOffsetSchema, await proxyData(await service.proxyInstanceHttp(params.id, `/api/ai-session-attachments/draft-streams/${encodeURIComponent(params.attachmentId)}?offset=${offset}`, {
      method: "PUT",
      headers: { "content-type": "application/octet-stream", "content-length": String(chunk.length) },
      body: chunk,
    })), "chunk");
    if (acknowledged.attachmentId !== params.attachmentId || acknowledged.offset !== offset + chunk.length) {
      throw Object.assign(new Error("Controlled instance returned an invalid attachment upload offset."), { statusCode: 502, code: "AI_SESSION_ATTACHMENT_OFFSET_MISMATCH" });
    }
    return { data: acknowledged };
  });
  app.post<{ Params: { id: string; attachmentId: string } }>("/api/controlled-instances/:id/ai-session-attachments/draft-streams/:attachmentId/complete", async (request) => {
    const params = AttachmentDraftStreamParamsSchema.parse(request.params);
    const draft = parseAttachmentProtocolResponse(AiSessionAttachmentDraftSchema, await proxyData(await service.proxyInstanceHttp(params.id, `/api/ai-session-attachments/draft-streams/${encodeURIComponent(params.attachmentId)}/complete`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    })), "completion");
    return { data: draft };
  });
  app.delete<{ Params: { id: string; attachmentId: string } }>("/api/controlled-instances/:id/ai-session-attachments/draft-streams/:attachmentId", async (request) => {
    const params = AttachmentDraftStreamParamsSchema.parse(request.params);
    await proxyData(await service.proxyInstanceHttp(params.id, `/api/ai-session-attachments/draft-streams/${encodeURIComponent(params.attachmentId)}`, { method: "DELETE" }));
    return { data: { removed: true } };
  });
  app.post<{ Params: { id: string }; Querystring: Record<string, unknown>; Body: Readable }>("/api/controlled-instances/:id/ai-session-attachments/drafts", { bodyLimit: AI_SESSION_ATTACHMENT_UPLOAD_BODY_LIMIT }, async (request, reply) => {
    const params = IdParamsSchema.parse(request.params);
    const input = AiSessionAttachmentDraftUploadQuerySchema.parse(request.query);
    const instance = await service.requireControlledInstance(params.id, true);
    const maxFileAttachmentBytes = instance.config.aiSessionMaxFileAttachmentBytes ?? AI_SESSION_DEFAULT_MAX_FILE_ATTACHMENT_BYTES;
    assertAttachmentUploadSize(input.kind, input.size, maxFileAttachmentBytes);
    const attachmentId = `cia_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
    const target = "/api/ai-session-attachments/draft-streams";
    const controller = new AbortController();
    const abort = () => controller.abort();
    request.raw.once("aborted", abort);
    reply.raw.once("close", abort);
    const cacheWriter = aiSessionAttachmentCache.beginBestEffortWrite({
      instanceId: params.id,
      scopeType: input.scopeType,
      scopeId: input.scopeId,
      attachmentId,
      kind: input.kind,
      name: input.name,
      mime: input.mime,
      size: input.size,
      cacheUntil: Date.now() + 24 * 60 * 60 * 1000,
    });
    let offset = 0;
    try {
      const started = parseAttachmentProtocolResponse(AiSessionAttachmentDraftStreamOffsetSchema, await proxyData(await service.proxyInstanceHttp(params.id, target, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(AiSessionAttachmentDraftStreamCreateInputSchema.parse({ attachmentId, ...input })),
        signal: controller.signal,
      })), "start");
      if (started.attachmentId !== attachmentId || started.offset !== 0) {
        throw Object.assign(new Error("Controlled instance returned an invalid attachment upload offset."), { statusCode: 502, code: "AI_SESSION_ATTACHMENT_OFFSET_MISMATCH" });
      }
      for await (const raw of request.body) {
        const received = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        for (let start = 0; start < received.length; start += AI_SESSION_ATTACHMENT_DRAFT_STREAM_CHUNK_BYTES) {
          const chunk = received.subarray(start, Math.min(start + AI_SESSION_ATTACHMENT_DRAFT_STREAM_CHUNK_BYTES, received.length));
          cacheWriter?.offer(chunk);
          const acknowledged = parseAttachmentProtocolResponse(AiSessionAttachmentDraftStreamOffsetSchema, await proxyData(await service.proxyInstanceHttp(params.id, `${target}/${encodeURIComponent(attachmentId)}?offset=${offset}`, {
            method: "PUT",
            headers: { "content-type": "application/octet-stream", "content-length": String(chunk.length) },
            body: chunk,
            signal: controller.signal,
          })), "chunk");
          const expectedOffset = offset + chunk.length;
          if (acknowledged.attachmentId !== attachmentId || acknowledged.offset !== expectedOffset) {
            throw Object.assign(new Error("Controlled instance returned an invalid attachment upload offset."), { statusCode: 502, code: "AI_SESSION_ATTACHMENT_OFFSET_MISMATCH" });
          }
          offset = acknowledged.offset;
        }
      }
      const draft = parseAttachmentProtocolResponse(AiSessionAttachmentDraftSchema, await proxyData(await service.proxyInstanceHttp(params.id, `${target}/${encodeURIComponent(attachmentId)}/complete`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
        signal: controller.signal,
      })), "completion");
      void cacheWriter?.finish();
      return reply.code(201).send({ data: draft });
    } catch (error) {
      cacheWriter?.abort();
      void service.proxyInstanceHttp(params.id, `${target}/${encodeURIComponent(attachmentId)}`, { method: "DELETE" }).catch(() => undefined);
      // Compatibility for v0.0.21: an older controlled instance has no draft
      // stream routes. Keep its bounded legacy upload-ref flow until N-1 ages out.
      if (offset === 0
        && error && typeof error === "object"
        && "statusCode" in error && error.statusCode === 404
        && (!("code" in error) || error.code !== "AI_SESSION_NOT_FOUND")) {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const raw of request.body) {
          const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
          size += chunk.length;
          if (size > input.size) throw Object.assign(new Error("Attachment content exceeded its declared size."), { statusCode: 400, code: "AI_SESSION_ATTACHMENT_SIZE_MISMATCH" });
          chunks.push(chunk);
        }
        if (size !== input.size) throw Object.assign(new Error("Attachment content did not match its declared size."), { statusCode: 400, code: "AI_SESSION_ATTACHMENT_SIZE_MISMATCH" });
        return reply.code(201).send({ data: aiSessionAttachments.upload({
          instanceId: params.id,
          sessionId: input.scopeId,
          kind: input.kind,
          name: input.name,
          mime: input.mime,
          data: Buffer.concat(chunks).toString("base64"),
        }) });
      }
      throw error;
    } finally {
      request.raw.off("aborted", abort);
      reply.raw.off("close", abort);
    }
  });
  app.get("/api/controlled-instances/:id/ai-sessions/:sessionId/messages/:messageId/attachments/:attachmentId/content", async (request, reply) => {
    const params = InstanceSessionAttachmentParamsSchema.parse(request.params);
    const cached = aiSessionAttachmentCache.get({
      instanceId: params.id,
      sessionId: params.sessionId,
      messageId: params.messageId,
      attachmentId: params.attachmentId,
    });
    if (cached) {
      reply.header("Content-Type", cached.mime);
      reply.header("Content-Length", String(cached.size));
      if (cached.etag) reply.header("ETag", cached.etag);
      reply.header("Cache-Control", "private, max-age=0, must-revalidate");
      reply.header("X-Content-Type-Options", "nosniff");
      reply.header("Accept-Ranges", "none");
      reply.header("Content-Disposition", cached.disposition || `${cached.kind === "image" ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(cached.name)}`);
      if (cached.etag && request.headers["if-none-match"] === cached.etag) return reply.code(304).send();
      return reply.send(fs.createReadStream(cached.path));
    }
    const controller = new AbortController();
    reply.raw.once("close", () => controller.abort());
    const response = await service.proxyInstanceHttp(
      params.id,
      `/api/ai-sessions/${encodeURIComponent(params.sessionId)}/messages/${encodeURIComponent(params.messageId)}/attachments/${encodeURIComponent(params.attachmentId)}/content`,
      { method: "GET", signal: controller.signal },
    );
    const cacheUntilHeader = response.headers["x-task-handoff-attachment-cache-until"];
    const attachmentSizeHeader = response.headers["x-task-handoff-attachment-size"];
    for (const [key, value] of Object.entries(response.headers)) {
      if (!["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "x-task-handoff-attachment-cache-until", "x-task-handoff-attachment-size"].includes(key.toLowerCase())) {
        reply.header(key, value);
      }
    }
    if (!response.body) return reply.code(response.status).send();
    const readable = Readable.fromWeb(response.body as never);
    const declaredSize = Number(attachmentSizeHeader || response.headers["content-length"]);
    if (response.status === 200 && Number.isInteger(declaredSize) && declaredSize > 0) reply.header("Content-Length", String(declaredSize));
    const cacheUntil = Number(cacheUntilHeader);
    const mime = response.headers["content-type"] || "application/octet-stream";
    const disposition = response.headers["content-disposition"];
    const cacheWriter = response.status === 200 && Number.isInteger(declaredSize) && declaredSize > 0 && Number.isFinite(cacheUntil)
      ? aiSessionAttachmentCache.beginBestEffortWrite({
        instanceId: params.id,
        scopeType: "session",
        scopeId: params.sessionId,
        attachmentId: params.attachmentId,
        sessionId: params.sessionId,
        messageId: params.messageId,
        kind: isAiSessionInlineImageMime(mime) ? "image" : "file",
        name: attachmentName(disposition, params.attachmentId),
        mime,
        size: declaredSize,
        ...(disposition ? { disposition } : {}),
        ...(response.headers.etag ? { etag: response.headers.etag } : {}),
        cacheUntil,
      })
      : undefined;
    const tee = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        cacheWriter?.offer(chunk);
        callback(null, chunk);
      },
      flush(callback) {
        void cacheWriter?.finish();
        callback();
      },
    });
    reply.raw.once("close", () => {
      readable.destroy();
      if (!readable.readableEnded) cacheWriter?.abort();
    });
    return reply.code(response.status).send(readable.pipe(tee));
  });
  app.get("/api/controlled-instances/:id/ai-sessions/:sessionId/timeline", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const query = AiSessionProjectionQuerySchema.parse(request.query);
    return { data: await service.getAiSessionTimeline(params.id, params.sessionId, query.revision) };
  });
  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/timeline/sync", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const input = AiSessionTimelineSyncInputSchema.parse(request.body || {});
    return { data: await service.syncAiSessionTimeline(params.id, params.sessionId, input.knownItems) };
  });
  app.get("/api/controlled-instances/:id/ai-sessions/:sessionId/turns/:turnId/timeline", async (request) => {
    const params = InstanceSessionTurnParamsSchema.parse(request.params);
    const query = AiSessionProjectionQuerySchema.parse(request.query);
    return { data: await service.getAiSessionTurnTimeline(params.id, params.sessionId, params.turnId, query.revision) };
  });
  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/turns/:turnId/timeline/sync", async (request) => {
    const params = InstanceSessionTurnParamsSchema.parse(request.params);
    const input = AiSessionTimelineSyncInputSchema.parse(request.body || {});
    return { data: await service.syncAiSessionTurnTimeline(params.id, params.sessionId, params.turnId, input.knownItems) };
  });
  app.get("/api/controlled-instances/:id/ai-sessions/:sessionId/turns/:turnId/tool-activity", async (request) => {
    const params = InstanceSessionTurnParamsSchema.parse(request.params);
    return { data: await service.getAiSessionToolActivityWindow(params.id, params.sessionId, params.turnId) };
  });
  app.get("/api/controlled-instances/:id/ai-sessions/:sessionId/turns/:turnId/tool-activity/:activityId/image", async (request, reply) => {
    const { id, sessionId, turnId, activityId } = AiSessionToolImageParamsSchema.parse(request.params);
    const controller = new AbortController();
    reply.raw.once("close", () => controller.abort());
    const response = await service.proxyInstanceHttp(id,
      `/api/ai-sessions/${encodeURIComponent(sessionId)}/turns/${encodeURIComponent(turnId)}/tool-activity/${encodeURIComponent(activityId)}/image`,
      { method: "GET", signal: controller.signal });
    return replyInstanceStream(reply, response);
  });
  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/resume", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const input = AiSessionResumeInputSchema.parse(request.body || {});
    const result = await service.resumeAiSession(params.id, params.sessionId, input);
    events.publish("instance.ai-session.resumed", {
      instanceId: params.id,
      sessionId: result.aiSessionId,
      providerSessionId: result.providerSessionId,
      appSessionId: result.appSessionId,
      disposition: result.disposition,
    });
    return { data: result };
  });
  app.get("/api/controlled-instances/:id/ai-sessions/workspace", async (request) => {
    const params = IdParamsSchema.parse(request.params);
    const query = AiSessionWorkspaceQuerySchema.parse(request.query || {});
    return { data: await service.inspectAiSessionWorkspace(params.id, query.cwdFolderId) };
  });
  app.post("/api/controlled-instances/:id/ai-sessions/workspace/checkout", async (request) => {
    const params = IdParamsSchema.parse(request.params);
    const input = AiSessionWorkspaceCheckoutInputSchema.parse(request.body || {});
    return { data: await service.checkoutAiSessionWorkspaceBranch(params.id, input.branch, input.cwdFolderId) };
  });
  app.post("/api/controlled-instances/:id/ai-sessions/workspace/mentions/files", async (request) => {
    const params = IdParamsSchema.parse(request.params);
    const input = AiSessionCreationMentionFileSearchInputSchema.parse(request.body || {});
    return { data: await service.searchAiSessionCreationMentionFiles(params.id, input) };
  });
  app.post("/api/controlled-instances/:id/ai-sessions", async (request, reply) => {
    const startedAt = performance.now();
    const params = IdParamsSchema.parse(request.params);
    const parsed = AiSessionCreateRefInputSchema.parse(request.body || {});
    if (parsed.references.some((reference) => reference.kind === "ai-session" || reference.kind === "instance")) {
      await service.assertAiSessionReferencesAvailable(
        params.id,
        "",
        parsed.references,
        requestCachedVisibleInstanceIds(service, request),
      );
    }
    const legacyRefs = parsed.attachments.filter((attachment) => attachment.source.type !== "upload-ref" || !attachment.id.startsWith("cia_"));
    const legacyAttachments = aiSessionAttachments.resolveRefs(legacyRefs, params.id, parsed.clientRequestId);
    const resolvedById = new Map(legacyAttachments.map((attachment) => [attachment.id, attachment]));
    const attachments = parsed.attachments.map((attachment) => attachment.source.type === "upload-ref" && attachment.id.startsWith("cia_")
      ? attachment
      : resolvedById.get(attachment.id)!).filter(Boolean);
    reply.header(TRACE_ID_HEADER, clientRequestTraceId(parsed.clientRequestId));
    const result = await service.createAiSession(params.id, { ...parsed, attachments }).catch((error: unknown) => {
      request.log.info({ traceId: clientRequestTraceId(parsed.clientRequestId), clientRequestId: parsed.clientRequestId, instanceId: params.id, outcome: "failed", durationMs: performance.now() - startedAt, ...errorDiagnostic(error) }, "ai-session.create.request");
      throw error;
    });
    const attachmentIds = new Set(parsed.attachments.filter((attachment) => attachment.source.type === "upload-ref" && attachment.id.startsWith("cia_")).map((attachment) => attachment.id));
    if (attachmentIds.size) {
      const retainedDays = (await service.requireControlledInstance(params.id, true)).config.aiSessionAttachmentRetentionDays ?? 30;
      void service.getAiSessionTurnIndex(params.id, result.aiSessionId).then(async (indexRead) => {
        if (indexRead.kind !== "updated") return;
        const latestTurn = indexRead.index.turns.at(-1);
        if (!latestTurn) return;
        const bodyRead = await service.getAiSessionTurnBody(params.id, result.aiSessionId, latestTurn.id);
        if (bodyRead.kind !== "updated") return;
        const messageId = bodyRead.body.turn.userMessages?.find((message) => (
          message.attachments.some((attachment) => attachmentIds.has(attachment.id))
        ))?.id;
        if (!messageId) return;
        for (const attachmentId of attachmentIds) aiSessionAttachmentCache.bind({
          instanceId: params.id,
          attachmentId,
          scopeId: parsed.clientRequestId,
          sessionId: result.aiSessionId,
          messageId,
          cacheUntil: Date.now() + retainedDays * 24 * 60 * 60 * 1000,
        });
      }).catch(() => undefined);
    }
    events.publish("instance.ai-session.created", { instanceId: params.id, sessionId: result.aiSessionId, providerSessionId: result.providerSessionId, clientRequestId: parsed.clientRequestId });
    const durationMs = performance.now() - startedAt;
    reply.header("server-timing", serverTimingDuration("control_plane_create", durationMs));
    request.log.info({ traceId: clientRequestTraceId(parsed.clientRequestId), clientRequestId: parsed.clientRequestId, instanceId: params.id, sessionId: result.aiSessionId, providerSessionId: result.providerSessionId, outcome: "completed", durationMs }, "ai-session.create.request");
    return { data: result };
  });
  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/open-app", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const parsed = AiSessionOpenAppInputSchema.parse(request.body || {});
    const result = await service.openAiSessionApp(params.id, params.sessionId, parsed.clientRequestId);
    events.publish("instance.ai-session.app-opened", { instanceId: params.id, sessionId: params.sessionId, appSessionId: result.appSessionId });
    return { data: result };
  });
  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/fork", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const parsed = AiSessionForkInputSchema.parse(request.body || {});
    const result = await service.forkAiSession(params.id, params.sessionId, parsed);
    events.publish("instance.ai-session.forked", { instanceId: params.id, sourceSessionId: params.sessionId, sessionId: result.aiSessionId, providerSessionId: result.providerSessionId, clientRequestId: parsed.clientRequestId });
    return { data: result };
  });
  app.get("/api/controlled-instances/:id/ai-sessions/:sessionId/side-chats", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    return { data: await service.listAiSessionSideChats(params.id, params.sessionId) };
  });
  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/side-chats", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const parsed = AiSessionSideChatCreateInputSchema.parse(request.body || {});
    const result = await service.createAiSessionSideChat(params.id, params.sessionId, parsed);
    events.publish("instance.ai-session.side-chat-created", {
      instanceId: params.id,
      parentSessionId: params.sessionId,
      sessionId: result.aiSessionId,
      providerSessionId: result.providerSessionId,
      clientRequestId: parsed.clientRequestId,
    });
    return { data: result };
  });
  app.delete("/api/controlled-instances/:id/ai-sessions/:sessionId/side-chats/:sideChatId", async (request) => {
    const params = InstanceSessionSideChatParamsSchema.parse(request.params);
    const result = await service.deleteAiSessionSideChat(params.id, params.sessionId, params.sideChatId);
    events.publish("instance.ai-session.side-chat-deleted", {
      instanceId: params.id,
      parentSessionId: params.sessionId,
      sessionId: result.aiSessionId,
    });
    return { data: result };
  });
  app.put("/api/controlled-instances/:id/ai-sessions/:sessionId/model-selection", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const parsed = AiSessionModelSelectionInputSchema.parse(request.body || {});
    return { data: await service.updateAiSessionModelSelection(params.id, params.sessionId, parsed.clientRequestId, parsed.modelSelection) };
  });
  app.put("/api/controlled-instances/:id/ai-sessions/:sessionId/reasoning-effort", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const parsed = AiSessionReasoningEffortInputSchema.parse(request.body || {});
    return { data: await service.updateAiSessionReasoningEffort(params.id, params.sessionId, parsed.clientRequestId, parsed.reasoningEffort) };
  });
  app.put("/api/controlled-instances/:id/ai-sessions/:sessionId/color-tags/:color", async (request) => {
    const params = InstanceSessionParamsSchema.extend({ color: AiSessionTagColorSchema }).parse(request.params);
    const input = AiSessionSetColorTagInputSchema.parse(request.body);
    return { data: await service.setAiSessionColorTag(params.id, params.sessionId, params.color, input, String(request.id)) };
  });
  app.put("/api/controlled-instances/:id/ai-sessions/:sessionId/pinned", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const input = AiSessionSetPinnedInputSchema.parse(request.body);
    return { data: await service.setAiSessionPinned(params.id, params.sessionId, input, String(request.id)) };
  });
  app.put("/api/controlled-instances/:id/ai-sessions/:sessionId/title", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const parsed = AiSessionRenameInputSchema.parse(request.body || {});
    const result = await service.renameAiSession(params.id, params.sessionId, parsed);
    request.log.info({
      clientRequestId: parsed.clientRequestId,
      instanceId: params.id,
      aiSessionId: result.aiSessionId,
      appSessionId: result.appSessionId,
      outcome: result.disposition,
    }, "ai-session.rename.request");
    events.publish("instance.ai-session.renamed", { instanceId: params.id, sessionId: result.aiSessionId, appSessionId: result.appSessionId });
    return { data: result };
  });
  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/close", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const parsed = AiSessionCloseInputSchema.parse(request.body || {});
    const result = await service.closeAiSession(params.id, params.sessionId, parsed.clientRequestId);
    events.publish("instance.ai-session.closed", { instanceId: params.id, sessionId: params.sessionId, providerSessionId: result.providerSessionId });
    return { data: result };
  });
  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/messages", async (request, reply) => {
    const startedAt = performance.now();
    const params = InstanceSessionParamsSchema.parse(request.params);
    const parsed = AiSessionMessageRefInputSchema.parse(request.body || {});
    if (parsed.references.some((reference) => reference.kind === "ai-session" || reference.kind === "instance")) {
      await service.assertAiSessionReferencesAvailable(
        params.id,
        params.sessionId,
        parsed.references,
        requestCachedVisibleInstanceIds(service, request),
      );
    }
    const traceId = normalizedTraceId(
      request.headers[TRACE_ID_HEADER],
      parsed.clientRequestId ? clientRequestTraceId(parsed.clientRequestId) : String(request.id),
    );
    let upstreamTiming: RequestTimingDiagnostics | undefined;
    const finishTiming = (outcome: "completed" | "failed") => {
      const controlPlaneMs = performance.now() - startedAt;
      const serverTiming = appendServerTiming(
        upstreamTiming?.serverTiming,
        serverTimingDuration("control_plane", controlPlaneMs),
      );
      reply.header(TRACE_ID_HEADER, traceId);
      reply.header("server-timing", serverTiming);
      request.log.info({
        traceId,
        instanceId: (request.params as { id?: string }).id,
        sessionId: (request.params as { sessionId?: string }).sessionId,
        outcome,
        controlPlaneMs,
        nodeTransportMs: upstreamTiming?.nodeTransportMs,
        serverTiming,
      }, "AI session message request timing");
    };
    const legacyRefs = parsed.attachments.filter((attachment) => attachment.source.type !== "upload-ref" || !attachment.id.startsWith("cia_"));
    const legacyAttachments = aiSessionAttachments.resolveRefs(legacyRefs, params.id, params.sessionId);
    const resolvedById = new Map(legacyAttachments.map((attachment) => [attachment.id, attachment]));
    const attachments = parsed.attachments.map((attachment) => attachment.source.type === "upload-ref" && attachment.id.startsWith("cia_")
      ? attachment
      : resolvedById.get(attachment.id)!).filter(Boolean);
    let result: Awaited<ReturnType<typeof service.sendAiSessionMessage>>;
    try {
      result = await service.sendAiSessionMessage(
        params.id,
        params.sessionId,
        parsed.message,
        parsed.mode,
        attachments,
        parsed.references,
        parsed.permissionMode,
        parsed.clientRequestId,
        { traceId, onTiming: (timing) => { upstreamTiming = timing; } },
        parsed.mentions,
      );
    } catch (error) {
      finishTiming("failed");
      throw error;
    }
    const attachmentIds = new Set(parsed.attachments.filter((attachment) => attachment.source.type === "upload-ref" && attachment.id.startsWith("cia_")).map((attachment) => attachment.id));
    const messageId = result.messageId;
    if (attachmentIds.size && messageId) {
      const retainedDays = (await service.requireControlledInstance(params.id, true)).config.aiSessionAttachmentRetentionDays ?? 30;
      const cacheUntil = Date.now() + retainedDays * 24 * 60 * 60 * 1000;
      for (const attachmentId of attachmentIds) aiSessionAttachmentCache.bind({
        instanceId: params.id,
        attachmentId,
        scopeId: params.sessionId,
        sessionId: params.sessionId,
        messageId,
        cacheUntil,
      });
    }
    events.publish("instance.ai-session.message-sent", { instanceId: params.id, sessionId: params.sessionId });
    finishTiming("completed");
    return { data: result };
  });
  app.get("/api/controlled-instances/:id/ai-sessions/:sessionId/mentions", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    return { data: await service.aiSessionMentionCatalog(params.id, params.sessionId) };
  });
  app.get<{ Querystring: { query?: string } }>("/api/controlled-instances/:id/ai-sessions/:sessionId/mentions/resources", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const { query } = AiSessionResourceMentionQuerySchema.parse(request.query || {});
    const visibleInstanceIds = requestCachedVisibleInstanceIds(service, request);
    return { data: await service.aiSessionResourceMentionCatalog(params.id, params.sessionId, query, visibleInstanceIds) };
  });
  app.get<{ Querystring: { query?: string } }>("/api/controlled-instances/:id/ai-sessions/:sessionId/mentions/browser-targets", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const { query } = AiSessionBrowserTargetMentionQuerySchema.parse(request.query || {});
    return { data: await service.aiSessionBrowserTargetMentionCatalog(params.id, params.sessionId, query) };
  });
  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/mentions/files", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const input = AiSessionMentionFileSearchInputSchema.parse(request.body || {});
    return { data: await service.searchAiSessionMentionFiles(params.id, params.sessionId, input.query) };
  });
  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/commands", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const input = AiSessionCommandInputSchema.parse(request.body || {});
    const result = await service.executeAiSessionCommand(params.id, params.sessionId, input);
    events.publish("instance.ai-session.command-executed", { instanceId: params.id, sessionId: params.sessionId, command: input.command });
    return { data: result };
  });
  app.get<{ Querystring: { resourceMentions?: string; browserTargetMentions?: string; instanceMentions?: string } }>("/api/controlled-instances/:id/ai-sessions/:sessionId/queue", async (request, reply) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    reply.header("Vary", `${AI_SESSION_MENTIONS_HEADER}, ${AI_SESSION_RESOURCE_MENTIONS_HEADER}, ${AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER}, ${AI_SESSION_INSTANCE_MENTIONS_HEADER}`);
    return { data: await service.aiSessionQueue(
      params.id,
      params.sessionId,
      request.headers[AI_SESSION_RESOURCE_MENTIONS_HEADER] === "1" || request.query.resourceMentions === "1",
      request.headers[AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER] === "1" || request.query.browserTargetMentions === "1",
      request.headers[AI_SESSION_INSTANCE_MENTIONS_HEADER] === "1" || request.query.instanceMentions === "1",
    ) };
  });
  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/queue/:queueId/steer", async (request) => {
    const params = InstanceSessionQueueParamsSchema.parse(request.params);
    const result = await service.steerAiSessionQueuedMessage(params.id, params.sessionId, params.queueId);
    events.publish("instance.ai-session.message-sent", { instanceId: params.id, sessionId: params.sessionId });
    return { data: result };
  });
  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/queue/:queueId/retry", async (request) => {
    const params = InstanceSessionQueueParamsSchema.parse(request.params);
    return { data: await service.retryAiSessionQueuedMessage(params.id, params.sessionId, params.queueId) };
  });
  app.delete("/api/controlled-instances/:id/ai-sessions/:sessionId/queue/:queueId", async (request) => {
    const params = InstanceSessionQueueParamsSchema.parse(request.params);
    return { data: await service.removeAiSessionQueuedMessage(params.id, params.sessionId, params.queueId) };
  });
  app.patch("/api/controlled-instances/:id/ai-sessions/:sessionId/queue/:queueId", async (request) => {
    const params = InstanceSessionQueueParamsSchema.parse(request.params);
    const input = AiSessionQueueEditInputSchema.parse(request.body || {});
    return { data: await service.editAiSessionQueuedMessage(params.id, params.sessionId, params.queueId, input) };
  });
  app.patch("/api/controlled-instances/:id/ai-sessions/:sessionId/queue/reorder", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const input = AiSessionQueueReorderInputSchema.parse(request.body || {});
    return { data: await service.reorderAiSessionQueuedMessages(params.id, params.sessionId, input) };
  });
  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/queue/pause", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const input = AiSessionQueuePauseInputSchema.parse(request.body || {});
    return { data: await service.setAiSessionQueuePaused(params.id, params.sessionId, input.paused) };
  });
  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/interrupt", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const result = await service.interruptAiSession(params.id, params.sessionId);
    events.publish("instance.ai-session.interrupted", { instanceId: params.id, sessionId: params.sessionId });
    return { data: result };
  });
  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/approval", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const parsed = AiSessionApprovalInputSchema.parse(request.body || {});
    const result = await service.resolveAiSessionApproval(params.id, params.sessionId, parsed.decision, parsed.approvalRequestId);
    events.publish("instance.ai-session.approval-resolved", { instanceId: params.id, sessionId: params.sessionId, decision: parsed.decision });
    return { data: result };
  });

  app.get("/api/ai-sessions", async (request, reply) => {
    const query = request.query as { refresh?: string; sinceRevision?: string; instanceId?: string; streamId?: string; hierarchy?: string; nextInputSuggestion?: string; resourceMentions?: string; browserTargetMentions?: string; instanceMentions?: string; sideChats?: string; builtinProviders?: string | string[] };
    const hierarchy = {
      subagents: query.hierarchy === "subagents",
      nextInputSuggestion: query.nextInputSuggestion === "1",
      resourceMentions: query.resourceMentions === "1",
      browserTargetMentions: query.browserTargetMentions === "1",
      instanceMentions: query.instanceMentions === "1",
      sideChats: query.sideChats === "1",
      builtinProviders: normalizeAiSessionBuiltinProviders(query.builtinProviders),
    };
    if (query.instanceId) await assertRequestInstanceVisible(service, request, query.instanceId);
    if (query.sinceRevision !== undefined) {
      const sinceRevision = Number(query.sinceRevision);
      if (!Number.isInteger(sinceRevision) || sinceRevision < 0) {
        return reply.code(400).send({ error: "invalid_since_revision" });
      }
      try {
        if (!query.streamId) return reply.code(400).send({ error: "stream_id_required" });
        const delta = await aiSessionAggregator.delta({ instanceId: query.instanceId, streamId: query.streamId, sinceRevision });
        return { data: projectAiSessionDeltaForConsumer(delta, hierarchy, {
          authoritySnapshotsByRevision: aiSessionAggregator.authoritySnapshotsByRevision(delta.instanceId),
        }) };
      } catch (error) {
        if ((error as Error).message === "AI_SESSION_DELTA_INSTANCE_ID_REQUIRED") {
          return reply.code(400).send({ error: "instance_id_required" });
        }
        throw error;
      }
    }
    const fullView = await aiSessionAggregator.list({
      refresh: query.refresh === "true" || query.refresh === "1",
      instanceId: query.instanceId,
    });
    const visibleInstanceIds = await requestVisibleInstanceIds(service, request);
    const view = {
      ...fullView,
      instances: fullView.instances.filter((entry) => visibleInstanceIds.has(entry.instanceId) && (!query.instanceId || entry.instanceId === query.instanceId)),
    };
    return { data: {
      ...view,
      instances: view.instances.map((entry) => ({ ...entry, aiSessions: projectAiSessionsSnapshotForConsumer(entry.aiSessions, hierarchy) })),
    } };
  });

  app.post("/api/ai-sessions/history/search", { bodyLimit: 4096 }, async (request, reply) => {
    const input = ControlPlaneAiSessionHistorySearchInputSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: { code: "AI_SESSION_HISTORY_SEARCH_INVALID", message: "Invalid history search query." } });
    const controller = new AbortController();
    const abort = () => controller.abort();
    reply.raw.once("close", abort);
    try {
      const visible = (await service.listControlledInstancesForAiSessionSearch()).filter((instance) => requestCanAccessInstance(request, instance));
      reply.header("Cache-Control", "private, no-store");
      return { data: await searchControlPlaneAiSessionHistory(visible,
        (instance, signal) => service.searchInstanceAiSessionHistory(instance, input.data.query, signal), controller.signal) };
    } finally {
      reply.raw.off("close", abort);
    }
  });

  app.post("/api/ai-sessions/sync", async (request) => {
    const query = request.query as { hierarchy?: string; nextInputSuggestion?: string; resourceMentions?: string; browserTargetMentions?: string; instanceMentions?: string; sideChats?: string; builtinProviders?: string | string[] };
    const hierarchy = {
      subagents: query.hierarchy === "subagents",
      nextInputSuggestion: query.nextInputSuggestion === "1",
      resourceMentions: query.resourceMentions === "1",
      browserTargetMentions: query.browserTargetMentions === "1",
      instanceMentions: query.instanceMentions === "1",
      sideChats: query.sideChats === "1",
      builtinProviders: normalizeAiSessionBuiltinProviders(query.builtinProviders),
    };
    const input = AiSessionsSyncRequestSchema.parse(request.body || {});
    const descriptors = await aiSessionAggregator.streamDescriptors();
    const visibleInstanceIds = await requestVisibleInstanceIds(service, request);
    const known = new Map(input.instances.map((entry) => [entry.instanceId, entry]));
    const instances: AiSessionsSyncResponse["instances"] = [];
    const descriptorInstanceIds = new Set<string>();
    const snapshotOf = async (instanceId: string) => {
      const view = await aiSessionAggregator.list({ instanceId });
      const entry = view.instances.find((candidate) => candidate.instanceId === instanceId);
      if (!entry) return undefined;
      return {
        instanceId: entry.instanceId,
        streamId: entry.streamId,
        aiSessions: projectAiSessionsSnapshotForConsumer(entry.aiSessions, hierarchy),
        revision: entry.revision,
        lastEventAt: entry.lastEventAt,
      };
    };
    for (const descriptor of descriptors) {
      if (!visibleInstanceIds.has(descriptor.instanceId)) continue;
      descriptorInstanceIds.add(descriptor.instanceId);
      const knownEntry = known.get(descriptor.instanceId);
      // A missing or incompatible/broken checkpoint always falls back to the full instance.
      if (!knownEntry || knownEntry.streamId !== descriptor.streamId || knownEntry.revision > descriptor.latestRevision) {
        const snapshot = await snapshotOf(descriptor.instanceId);
        if (snapshot) instances.push(snapshot);
        continue;
      }
      if (knownEntry.revision === descriptor.latestRevision) continue;
      const delta = await aiSessionAggregator.delta({ instanceId: descriptor.instanceId, streamId: descriptor.streamId, sinceRevision: knownEntry.revision });
      if (delta.syncRequired) {
        const snapshot = await snapshotOf(descriptor.instanceId);
        if (snapshot) instances.push(snapshot);
        continue;
      }
      instances.push({ instanceId: descriptor.instanceId, streamId: delta.streamId, delta: projectAiSessionDeltaForConsumer(delta, hierarchy, {
        authoritySnapshotsByRevision: aiSessionAggregator.authoritySnapshotsByRevision(descriptor.instanceId),
      }) });
    }
    return { data: {
      updatedAt: new Date().toISOString(),
      instances,
      removedInstanceIds: [...known.keys()].filter((instanceId) => !descriptorInstanceIds.has(instanceId)),
    } };
  });

  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/read", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    return { data: await service.readAiSession(params.id, params.sessionId) };
  });

  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/unread", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    return { data: await service.unreadAiSession(params.id, params.sessionId) };
  });

  app.get("/api/controlled-instances/:id/ai-sessions/:sessionId/transcript", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const query = AiSessionTranscriptQuerySchema.parse(request.query || {});
    return { data: await service.aiSessionTranscript(params.id, params.sessionId, query.tail) };
  });

  app.get("/api/controlled-instances/:id/ai-sessions/:sessionId/story-content", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const { instance, storyId } = await resolveAiSessionStory(service, aiSessionAggregator, params.id, params.sessionId);
    const content = await nodeJson(service, instance.nodeId, `/stories/${encodeURIComponent(storyId)}/content`);
    return { data: { storyId, documents: parseResponse(StoryContentListSchema, content).documents } };
  });

  app.get("/api/controlled-instances/:id/ai-sessions/:sessionId/story-content/preview", async (request, reply) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const query = StoryContentFileQuerySchema.parse(request.query || {});
    const { instance, storyId } = await resolveAiSessionStory(service, aiSessionAggregator, params.id, params.sessionId);
    const node = service.requireNode(instance.nodeId);
    const response = await service.resolveNodeAgentTransport(node).requestStream(
      node,
      `/stories/${encodeURIComponent(storyId)}/content/file?storyPath=${encodeURIComponent(query.storyPath)}`,
    );
    if (!response.ok) {
      const payload = await response.json().catch(() => ({ error: { code: "STORY_CONTENT_READ_FAILED", message: `Story content request failed with HTTP ${response.status}.` } }));
      return reply.code(response.status).send(payload);
    }
    const declaredSize = Number(response.headers.get("content-length") || 0);
    if (declaredSize > STORY_TEXT_PREVIEW_MAX_BYTES) {
      return reply.code(413).send({ error: { code: "STORY_PREVIEW_TOO_LARGE", message: "Story document exceeds the text preview limit." } });
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > STORY_TEXT_PREVIEW_MAX_BYTES) {
      return reply.code(413).send({ error: { code: "STORY_PREVIEW_TOO_LARGE", message: "Story document exceeds the text preview limit." } });
    }
    let content: string;
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return reply.code(415).send({ error: { code: "STORY_PREVIEW_NOT_TEXT", message: "Story document is not valid UTF-8 text." } });
    }
    return { data: StoryContentPreviewSchema.parse({ storyPath: query.storyPath, revision: response.headers.get("x-story-revision"), content, size: bytes.byteLength }) };
  });
}

/**
 * AI 会话的 Story 关联以 CP 聚合快照为权威；缓存未命中时刷新一次再判定 404，
 * 避免刚绑定的会话在快照收敛前被误报为未关联。
 */
async function resolveAiSessionStory(
  service: ControlPlaneService,
  aggregator: ControlPlaneAiSessionAggregator,
  instanceId: string,
  sessionId: string,
) {
  const findSession = async (refresh: boolean) => {
    const view = await aggregator.list({ refresh, instanceId });
    return view.instances
      .find((entry) => entry.instanceId === instanceId)
      ?.aiSessions.sessions.find((session) => session.id === sessionId);
  };
  const session = await findSession(false) ?? await findSession(true);
  if (!session) {
    throw Object.assign(new Error(`AI session ${sessionId} was not found on instance ${instanceId}.`), {
      statusCode: 404,
      code: "AI_SESSION_NOT_FOUND",
    });
  }
  if (!session.storyId) {
    throw Object.assign(new Error("AI session is not assigned to a Story."), {
      statusCode: 409,
      code: "STORY_CONTEXT_REQUIRED",
    });
  }
  const instance = await service.requireControlledInstance(instanceId, true);
  return { instance, storyId: session.storyId };
}
