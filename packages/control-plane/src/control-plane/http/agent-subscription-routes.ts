import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  AgentSubscriptionCatalogQuerySchema,
  AgentSubscriptionLoginStartInputSchema,
} from "@task-handoff/protocol/agent-subscription";
import { createId } from "@task-handoff/runtime-shared/persistence/store";
import type { ControlPlaneService } from "../application/service.ts";
import type { ControlPlaneAuth } from "../auth/service.ts";
import { instanceScopeAllows, type ControlPlaneActor } from "../auth/authorization.ts";
import { controlPlaneRequestActor } from "./request-actor.ts";

const AgentSubscriptionParamsSchema = z.object({
  id: z.string().trim().min(1).max(120),
  agent: z.string().trim().min(1).max(120),
}).passthrough();

const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

type ProxyJsonResult = {
  status: number;
  contentType: string;
  text: string;
};

async function readBoundedText(body: ReadableStream<Uint8Array> | null): Promise<string> {
  if (!body) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        throw Object.assign(new Error("Agent subscription response exceeded the proxy limit."), {
          statusCode: 502,
          code: "AGENT_SUBSCRIPTION_RESPONSE_TOO_LARGE",
        });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
}

async function proxyJson(
  service: ControlPlaneService,
  instanceId: string,
  path: string,
  method: string,
  payload?: unknown,
): Promise<ProxyJsonResult> {
  const response = await service.proxyInstanceHttp(instanceId, path, {
    method,
    ...(payload === undefined ? {} : {
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }),
  });
  return {
    status: response.status,
    contentType: response.headers["content-type"] || "application/json; charset=utf-8",
    text: await readBoundedText(response.body),
  };
}

async function assertRouteInstanceVisible(service: ControlPlaneService, request: FastifyRequest, instanceId: string) {
  const instance = await service.requireControlledInstance(instanceId);
  const actor = controlPlaneRequestActor(request);
  if ((actor?.type === "user" || actor?.type === "cloud-account")
    && !instanceScopeAllows(actor.nodeScope, actor.instanceScope, instance.id, instance.nodeId)) {
    throw Object.assign(new Error("The requested resource is not visible."), {
      statusCode: 404,
      code: "CONTROL_PLANE_RESOURCE_NOT_VISIBLE",
    });
  }
  return instance;
}

function canViewAccountDetails(actor: ControlPlaneActor | undefined) {
  if (!actor || actor.type === "system") return true;
  if (actor.type === "user" || actor.type === "cloud-account") {
    return actor.permissionIds.includes("instances:manage");
  }
  return false;
}

function projectSnapshotForActor(text: string, actor: ControlPlaneActor | undefined) {
  let parsed: { data?: Record<string, unknown> };
  try {
    parsed = JSON.parse(text) as { data?: Record<string, unknown> };
  } catch {
    throw Object.assign(new Error("The instance returned an invalid agent subscription snapshot."), {
      statusCode: 502,
      code: "AGENT_SUBSCRIPTION_INVALID_RESPONSE",
    });
  }
  if (parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data) && !canViewAccountDetails(actor)) {
    delete parsed.data.account;
  }
  return parsed;
}

function auditActorDetails(actor: ControlPlaneActor | undefined) {
  if (!actor) return { actorType: "unknown" };
  if (actor.type === "user") return { actorUserId: actor.userId, actorType: "user" };
  if (actor.type === "cloud-account") {
    return {
      actorType: "cloud-account",
      accountId: actor.accountId,
      ownerAccountId: actor.ownerAccountId,
      deviceSessionId: actor.deviceSessionId,
      bindingId: actor.bindingId,
      ...(actor.shareGrantId ? { shareGrantId: actor.shareGrantId } : {}),
    };
  }
  if (actor.type === "chat-bridge") {
    return {
      actorType: "chat-bridge",
      bridgeId: actor.bridgeId,
      channel: actor.channel,
      ...(actor.chatSessionId ? { chatSessionId: actor.chatSessionId } : {}),
      ...(actor.userId ? { actorUserId: actor.userId } : {}),
    };
  }
  return { actorType: "system", reason: actor.reason };
}

async function recordSubscriptionAudit(
  auth: ControlPlaneAuth,
  request: FastifyRequest,
  input: {
    action: string;
    instanceId: string;
    agent: string;
    actor: ControlPlaneActor | undefined;
    result: string;
    statusCode?: number;
  },
) {
  const actorFields = auditActorDetails(input.actor);
  const { actorUserId, ...details } = actorFields;
  try {
    await auth.users.store.audit.put({
      id: createId("uaudit"),
      action: input.action,
      targetType: "instance",
      targetId: input.instanceId,
      ...(actorUserId ? { actorUserId } : {}),
      details: {
        instanceId: input.instanceId,
        agent: input.agent,
        result: input.result,
        ...(input.statusCode === undefined ? {} : { statusCode: input.statusCode }),
        ...details,
      },
      createdAt: new Date().toISOString(),
    });
  } catch (error) {
    request.log.error({ error, instanceId: input.instanceId, agent: input.agent }, "Agent subscription audit failed");
  }
}

function replyProxyJson(reply: FastifyReply, proxied: ProxyJsonResult) {
  reply.header("cache-control", "no-store");
  return reply.code(proxied.status).type(proxied.contentType).send(proxied.text);
}

const EMPTY_INPUT = z.object({}).passthrough();

export function registerAgentSubscriptionRoutes(options: {
  app: FastifyInstance;
  service: ControlPlaneService;
  auth: ControlPlaneAuth;
}) {
  const { app, service, auth } = options;

  const routeParams = (request: FastifyRequest) => AgentSubscriptionParamsSchema.parse(request.params);
  const basePath = (agent: string) => `/api/agent-subscriptions/${encodeURIComponent(agent)}`;

  app.get("/api/controlled-instances/:id/agent-subscriptions/:agent", async (request, reply) => {
    const params = routeParams(request);
    await assertRouteInstanceVisible(service, request, params.id);
    const proxied = await proxyJson(service, params.id, basePath(params.agent), "GET");
    if (proxied.status !== 200) return replyProxyJson(reply, proxied);
    const projected = projectSnapshotForActor(proxied.text, controlPlaneRequestActor(request));
    reply.header("cache-control", "no-store");
    return reply.code(proxied.status).type(proxied.contentType).send(projected);
  });

  app.get("/api/controlled-instances/:id/agent-subscriptions/:agent/models", async (request, reply) => {
    const params = routeParams(request);
    await assertRouteInstanceVisible(service, request, params.id);
    const query = AgentSubscriptionCatalogQuerySchema.parse(request.query ?? {});
    const search = new URLSearchParams();
    if (query.streamId) search.set("streamId", query.streamId);
    if (query.modelsRevision !== undefined) search.set("modelsRevision", String(query.modelsRevision));
    if (query.cursor) search.set("cursor", query.cursor);
    const suffix = search.size ? `?${search.toString()}` : "";
    const proxied = await proxyJson(service, params.id, `${basePath(params.agent)}/models${suffix}`, "GET");
    return replyProxyJson(reply, proxied);
  });

  app.get("/api/controlled-instances/:id/agent-subscriptions/:agent/usage", async (request, reply) => {
    const params = routeParams(request);
    await assertRouteInstanceVisible(service, request, params.id);
    const proxied = await proxyJson(service, params.id, `${basePath(params.agent)}/usage`, "GET");
    return replyProxyJson(reply, proxied);
  });

  app.post("/api/controlled-instances/:id/agent-subscriptions/:agent/login", async (request, reply) => {
    const params = routeParams(request);
    await assertRouteInstanceVisible(service, request, params.id);
    const input = AgentSubscriptionLoginStartInputSchema.parse(request.body ?? {});
    const actor = controlPlaneRequestActor(request);
    let result = "unconfirmed";
    let statusCode: number | undefined;
    try {
      const proxied = await proxyJson(service, params.id, `${basePath(params.agent)}/login`, "POST", input);
      statusCode = proxied.status;
      result = proxied.status >= 200 && proxied.status < 300 ? "accepted" : "failed";
      return replyProxyJson(reply, proxied);
    } finally {
      await recordSubscriptionAudit(auth, request, {
        action: "agent-subscription.login-start",
        instanceId: params.id,
        agent: params.agent,
        actor,
        result,
        statusCode,
      });
    }
  });

  app.post("/api/controlled-instances/:id/agent-subscriptions/:agent/login/cancel", async (request, reply) => {
    const params = routeParams(request);
    await assertRouteInstanceVisible(service, request, params.id);
    EMPTY_INPUT.parse(request.body ?? {});
    const actor = controlPlaneRequestActor(request);
    let result = "unconfirmed";
    let statusCode: number | undefined;
    try {
      const proxied = await proxyJson(service, params.id, `${basePath(params.agent)}/login/cancel`, "POST");
      statusCode = proxied.status;
      result = proxied.status >= 200 && proxied.status < 300 ? "accepted" : "failed";
      return replyProxyJson(reply, proxied);
    } finally {
      await recordSubscriptionAudit(auth, request, {
        action: "agent-subscription.login-cancel",
        instanceId: params.id,
        agent: params.agent,
        actor,
        result,
        statusCode,
      });
    }
  });

  app.post("/api/controlled-instances/:id/agent-subscriptions/:agent/logout", async (request, reply) => {
    const params = routeParams(request);
    await assertRouteInstanceVisible(service, request, params.id);
    EMPTY_INPUT.parse(request.body ?? {});
    const actor = controlPlaneRequestActor(request);
    let result = "unconfirmed";
    let statusCode: number | undefined;
    try {
      const proxied = await proxyJson(service, params.id, `${basePath(params.agent)}/logout`, "POST");
      statusCode = proxied.status;
      result = proxied.status >= 200 && proxied.status < 300 ? "accepted" : "failed";
      return replyProxyJson(reply, proxied);
    } finally {
      await recordSubscriptionAudit(auth, request, {
        action: "agent-subscription.logout",
        instanceId: params.id,
        agent: params.agent,
        actor,
        result,
        statusCode,
      });
    }
  });
}
