import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
  AgentSubscriptionCatalogDiffQuerySchema,
  AgentSubscriptionCatalogDiffSchema,
  AgentSubscriptionCatalogQuerySchema,
  AgentSubscriptionLoginCancelResultSchema,
  AgentSubscriptionLoginStartInputSchema,
  AgentSubscriptionLoginStartResultSchema,
  AgentSubscriptionLogoutResultSchema,
  AgentSubscriptionReloadInputSchema,
  AgentSubscriptionReloadResultSchema,
} from "@task-handoff/protocol/agent-subscription";
import type { AgentSubscriptionService } from "./agent-subscription-service.ts";

const AgentParamSchema = z.object({
  agent: z.string().trim().min(1).max(120),
}).passthrough();

function sendAgentSubscriptionError(reply: FastifyReply, error: unknown) {
  if (error && typeof error === "object" && "issues" in error) {
    return reply.code(400).send({
      error: {
        code: "AGENT_SUBSCRIPTION_REQUEST_INVALID",
        message: error instanceof Error ? error.message : "Invalid agent subscription request.",
      },
    });
  }
  const record = error && typeof error === "object" ? error as Record<string, unknown> : {};
  const statusCode = typeof record.statusCode === "number" ? record.statusCode : 500;
  return reply.code(statusCode).send({
    error: {
      code: typeof record.code === "string" ? record.code : "AGENT_SUBSCRIPTION_FAILED",
      message: error instanceof Error ? error.message : "Agent subscription request failed.",
    },
  });
}

export function registerAgentSubscriptionRoutes(options: {
  app: FastifyInstance;
  service: AgentSubscriptionService;
}) {
  const { app, service } = options;
  const agentOf = (params: unknown) => AgentParamSchema.parse(params).agent;

  app.get<{ Params: { agent: string } }>("/api/agent-subscriptions/:agent", async (request, reply) => {
    try {
      return { data: await service.snapshot(agentOf(request.params)) };
    } catch (error: unknown) {
      return sendAgentSubscriptionError(reply, error);
    }
  });

  app.post<{ Params: { agent: string }; Body: unknown }>("/api/agent-subscriptions/:agent/login", async (request, reply) => {
    try {
      const input = AgentSubscriptionLoginStartInputSchema.parse(request.body ?? {});
      const interaction = await service.startLogin(agentOf(request.params), input);
      return { data: AgentSubscriptionLoginStartResultSchema.parse({ interaction }) };
    } catch (error: unknown) {
      return sendAgentSubscriptionError(reply, error);
    }
  });

  app.post<{ Params: { agent: string } }>("/api/agent-subscriptions/:agent/login/cancel", async (request, reply) => {
    try {
      return { data: AgentSubscriptionLoginCancelResultSchema.parse(await service.cancelLogin(agentOf(request.params))) };
    } catch (error: unknown) {
      return sendAgentSubscriptionError(reply, error);
    }
  });

  app.post<{ Params: { agent: string }; Body: unknown }>("/api/agent-subscriptions/:agent/reload", async (request, reply) => {
    try {
      const input = AgentSubscriptionReloadInputSchema.parse(request.body ?? {});
      return { data: AgentSubscriptionReloadResultSchema.parse(await service.reload(agentOf(request.params), input)) };
    } catch (error: unknown) {
      return sendAgentSubscriptionError(reply, error);
    }
  });

  app.post<{ Params: { agent: string } }>("/api/agent-subscriptions/:agent/logout", async (request, reply) => {
    try {
      return { data: AgentSubscriptionLogoutResultSchema.parse(await service.logout(agentOf(request.params))) };
    } catch (error: unknown) {
      return sendAgentSubscriptionError(reply, error);
    }
  });

  app.get<{ Params: { agent: string }; Querystring: unknown }>("/api/agent-subscriptions/:agent/models/diff", async (request, reply) => {
    try {
      const query = AgentSubscriptionCatalogDiffQuerySchema.parse(request.query ?? {});
      return { data: AgentSubscriptionCatalogDiffSchema.parse(await service.modelsDiff(agentOf(request.params), query)) };
    } catch (error: unknown) {
      return sendAgentSubscriptionError(reply, error);
    }
  });

  app.get<{ Params: { agent: string }; Querystring: unknown }>("/api/agent-subscriptions/:agent/models", async (request, reply) => {
    try {
      const query = AgentSubscriptionCatalogQuerySchema.parse(request.query ?? {});
      return { data: await service.models(agentOf(request.params), query) };
    } catch (error: unknown) {
      return sendAgentSubscriptionError(reply, error);
    }
  });

  app.get<{ Params: { agent: string } }>("/api/agent-subscriptions/:agent/usage", async (request, reply) => {
    try {
      return { data: await service.usage(agentOf(request.params)) };
    } catch (error: unknown) {
      return sendAgentSubscriptionError(reply, error);
    }
  });
}
